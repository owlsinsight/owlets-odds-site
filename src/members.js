// Members: sign-ups and payments. Both are off until their settings are given (README,
// "Members").
//
//   Sign-ups  visitors log in with Discord or Google (your own app keys, from each one's
//             developer page). Members-only pages (the player props) then need a login.
//   Payments  a monthly membership paid on Stripe Checkout, into your own Stripe account.
//             Members-only pages then need a membership that is paid up.
//
// The site keeps no files and no database (it runs read-only and every deploy starts fresh),
// so nothing here is stored on the server:
//   - the login is a cookie signed with MEMBERS_SECRET, which no one can forge without it;
//   - who has paid is asked of Stripe: each membership carries the member's login in its
//     metadata (owlets_login, such as "discord:80351110224678912"), and the answer is kept in
//     memory for a few minutes.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_COOKIE = 'members';
const STATE_COOKIE = 'members_state';
const SESSION_DAYS = 30;
const STATE_MINUTES = 10;
// How long an answer from Stripe is kept, by what it said.
const PAID_KEEP_MS = 5 * 60_000;
const UNPAID_KEEP_MS = 60_000;
const FAILED_KEEP_MS = 15_000;
const STATUS_MOST = 5000; // logins whose answer is kept at once
const CALL_TIMEOUT_MS = 10_000;
// A membership in one of these states counts as paid. past_due: Stripe is still retrying the
// card, so the member keeps access until Stripe gives up (it then cancels or marks it unpaid).
const PAID_STATES = new Set(['active', 'trialing', 'past_due']);

export const PROVIDERS = {
  discord: {
    label: 'Discord',
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    me: 'https://discord.com/api/users/@me',
    scope: 'identify email',
    extra: { prompt: 'none' }, // no second consent screen for someone who agreed before
    user: (u) => ({ id: /^\d{1,25}$/.test(String(u?.id)) ? String(u.id) : null, name: u?.global_name || u?.username, email: u?.verified ? u?.email : null }),
  },
  google: {
    label: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    me: 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid email profile',
    extra: { prompt: 'select_account' },
    user: (u) => ({ id: /^[0-9A-Za-z_-]{1,64}$/.test(String(u?.sub)) ? String(u.sub) : null, name: u?.name || u?.email, email: u?.email_verified ? u?.email : null }),
  },
};

const clean = (value, max) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max);

// The members settings, from the environment. A setting that is missing or wrong turns its
// part off and says why once in the log; it never stops the site.
export function loadMembers(env, log) {
  const given = (name) => clean(env[name], 4000) !== '';
  const providers = {};
  for (const [key, p] of Object.entries(PROVIDERS)) {
    const NAME = key.toUpperCase();
    const id = clean(env[`${NAME}_CLIENT_ID`], 300);
    const secret = clean(env[`${NAME}_CLIENT_SECRET`], 300);
    if (id && secret) providers[key] = { id, secret };
    else if (id || secret) log(`[settings] ${p.label} log in needs both ${NAME}_CLIENT_ID and ${NAME}_CLIENT_SECRET. ${p.label} log in is off.`);
  }
  const wanted = Object.keys(providers).length > 0;
  const secret = clean(env.MEMBERS_SECRET, 4000);
  let signups = false;
  if (wanted && secret.length >= 32) signups = true;
  else if (wanted) log('[settings] MEMBERS_SECRET is missing or shorter than 32 characters. Sign-ups are off.');
  else if (secret) log('[settings] MEMBERS_SECRET is set but no log in is: give DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET, or the GOOGLE_ pair. Sign-ups are off.');

  let payments = null;
  if (given('MEMBERS_STRIPE_KEY') || given('MEMBERS_PRICE')) {
    const key = clean(env.MEMBERS_STRIPE_KEY, 300);
    const price = priceCents(env.MEMBERS_PRICE);
    if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]{10,250}$/.test(key)) log('[settings] MEMBERS_STRIPE_KEY is missing or is not a Stripe secret key (sk_live_..., sk_test_..., or a restricted rk_ key). Payments are off.');
    else if (price === null) log('[settings] MEMBERS_PRICE is missing or is not a monthly price in US dollars from 1 to 999.99, such as 9.99. Payments are off.');
    else if (!signups) log('[settings] Payments need sign-ups, which are off. Payments are off.');
    else payments = { key, cents: price, test: key.includes('_test_') };
  }
  return { signups, payments, providers: signups ? providers : {}, secret: signups ? secret : null };
}

// "9.99" or "$9.99" -> 999; null for anything else.
function priceCents(value) {
  const text = clean(value, 20).replace(/^\$/, '');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return cents >= 100 && cents <= 99_999 ? cents : null;
}

export const money = (cents) => `$${(cents / 100).toFixed(2)}`;

// --- signed cookies

const b64 = (data) => Buffer.from(data).toString('base64url');

export function signValue(secret, value) {
  const body = b64(JSON.stringify(value));
  return `${body}.${b64(createHmac('sha256', secret).update(body).digest())}`;
}

// The value, if the signature is ours, it is for `purpose` and it has not run out; else null.
export function readSigned(secret, token, purpose, now) {
  if (typeof token !== 'string' || token.length > 3000) return null;
  const dot = token.indexOf('.');
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  const mac = Buffer.from(token.slice(dot + 1), 'base64url');
  const want = createHmac('sha256', secret).update(body).digest();
  if (mac.length !== want.length || !timingSafeEqual(mac, want)) return null;
  let value;
  try {
    value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || value.p !== purpose || typeof value.exp !== 'number' || value.exp <= now) return null;
  return value;
}

export function readCookie(req, name) {
  const header = String(req.headers.cookie ?? '');
  if (header.length > 8192) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

const setCookie = (name, value, seconds, secure) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? '; Secure' : ''}`;

// Where to go after logging in: a path on this site only.
export function localPath(value) {
  const text = String(value ?? '');
  return /^\/(?![/\\])[A-Za-z0-9/._?=&%-]{0,300}$/.test(text) ? text : '/';
}

// --- the members part of the site

// members: loadMembers()'s answer. fetchImpl: the tests pass a pretend internet.
// siteUrl: SITE_URL. The log in pages move there first, so the return from Discord or Google
// lands where the login started, at the address registered with them.
export function createMembers({ members, siteName, siteUrl = null, now = Date.now, log = console.error, fetchImpl = fetch }) {
  const on = members.signups;
  const payments = members.payments;
  const status = new Map(); // login -> { paid, customer, at, failed } or { pending }
  const home = siteUrl ? new URL(siteUrl).host : null;
  let price = null; // { cents, id } or { cents, pending }: the site's one Stripe price

  // Who is asking, from the cookie alone (no call to anyone): null when logged out.
  function login(req) {
    if (!on) return null;
    const value = readSigned(members.secret, readCookie(req, SESSION_COOKIE), 'session', now());
    if (!value || typeof value.sub !== 'string' || !/^(discord|google):[0-9A-Za-z_-]{1,64}$/.test(value.sub)) return null;
    // The customer, only if it was saved under the same kind of key (test or live) as now.
    const mode = payments ? (payments.test ? 't' : 'l') : null;
    const customer = typeof value.c === 'string' && CUSTOMER_RE.test(value.c) && value.m === mode ? value.c : null;
    return { sub: value.sub, name: clean(value.name, 60) || 'Member', email: typeof value.email === 'string' ? value.email : null, provider: value.sub.split(':')[0], customer, exp: value.exp };
  }

  // The viewer of a page: `kind` is part of the page cache's key, so two visitors who see
  // different things never share a drawn page.
  //   off     sign-ups are off: everyone sees everything
  //   out     logged out
  //   in      logged in, members-only pages not open to them (payments on, not paid)
  //   member  logged in, and members-only pages are open to them
  // `deep` false skips the call to Stripe (pages with nothing members-only): a logged-in
  // visitor is then "in", which only changes the header.
  async function viewer(req, deep) {
    if (!on) return { kind: 'off', allowed: true, login: null };
    const who = login(req);
    if (!who) return { kind: 'out', allowed: false, login: null };
    if (!payments) return { kind: 'member', allowed: true, login: who };
    if (!deep) return { kind: 'in', allowed: false, login: who };
    const paid = await paidStatus(who);
    return { kind: paid.paid ? 'member' : 'in', allowed: paid.paid, login: who, failed: paid.failed };
  }

  async function paidStatus(who) {
    const sub = who.sub;
    const t = now();
    const hit = status.get(sub);
    if (hit?.pending) return hit.pending;
    if (hit && t - hit.at < (hit.failed ? FAILED_KEEP_MS : hit.paid ? PAID_KEEP_MS : UNPAID_KEEP_MS)) return hit;
    const pending = lookUp(sub, hit?.customer ?? who.customer ?? null).then(
      (found) => settle(sub, pending, { ...found, failed: false }),
      (error) => {
        log(`[members] could not ask Stripe about a membership: ${error.message}`);
        // A member Stripe said had paid keeps access while Stripe cannot be reached.
        return settle(sub, pending, { paid: hit?.paid ?? false, customer: hit?.customer ?? null, failed: true });
      },
    );
    status.set(sub, { pending });
    return pending;
  }

  // A lookup's answer, unless something newer was kept meanwhile (the return from Checkout).
  function settle(sub, pending, value) {
    const current = status.get(sub);
    if (current && !current.pending) return current;
    if (current?.pending && current.pending !== pending) return current.pending;
    return remember(sub, value);
  }

  function remember(sub, value) {
    const entry = { ...value, at: now() };
    status.delete(sub);
    if (status.size >= STATUS_MOST) for (const old of [...status.keys()].slice(0, STATUS_MOST / 10)) status.delete(old);
    status.set(sub, entry);
    return entry;
  }

  // The member's memberships. Once Checkout has named the member's Stripe customer, by that
  // customer: a list Stripe answers at once. Before, by the login in their metadata: Stripe's
  // search, which can take a minute (in an incident, longer) to find a new membership.
  async function lookUp(sub, customer) {
    let list;
    if (customer) {
      try {
        const found = await stripe('GET', `/v1/subscriptions?customer=${encodeURIComponent(customer)}&status=all&limit=100`);
        list = (Array.isArray(found?.data) ? found.data : []).filter((s) => s?.metadata?.owlets_login === sub);
      } catch (error) {
        // A customer this Stripe account does not know (deleted, or another account): ask by login instead.
        if (error.status !== 400 && error.status !== 404) throw error;
        return lookUp(sub, null);
      }
    } else {
      const query = `metadata['owlets_login']:'${sub}'`;
      const found = await stripe('GET', `/v1/subscriptions/search?query=${encodeURIComponent(query)}&limit=20`);
      list = Array.isArray(found?.data) ? found.data : [];
    }
    const live = list.find((s) => PAID_STATES.has(s?.status));
    // A customer Stripe just listed, or the one of a paid membership: never a lapsed one's from
    // the search, which may since have been deleted (Checkout would refuse it).
    return { paid: Boolean(live), customer: customerId(live?.customer) ?? customer };
  }

  // The site's monthly price at Stripe, made once and found again by its lookup key, so the
  // owner's Stripe account holds one product and one price for it, not one per Join.
  async function priceId() {
    if (price?.cents === payments.cents) return price.id ?? price.pending;
    const key = `owlets_members_usd_${payments.cents}_month`;
    const pending = (async () => {
      const found = await stripe('GET', `/v1/prices?lookup_keys[]=${encodeURIComponent(key)}&active=true&limit=1`);
      let id = found?.data?.[0]?.id;
      if (typeof id !== 'string') {
        const made = await stripe('POST', '/v1/prices', {
          currency: 'usd',
          unit_amount: String(payments.cents),
          'recurring[interval]': 'month',
          'product_data[name]': `${siteName} membership`,
          lookup_key: key,
          transfer_lookup_key: 'true',
        });
        id = made?.id;
      }
      if (typeof id !== 'string' || !/^price_[A-Za-z0-9]{1,250}$/.test(id)) throw new Error('no price');
      price = { cents: payments.cents, id };
      return id;
    })();
    price = { cents: payments.cents, pending };
    return pending.catch((error) => {
      price = null;
      throw error;
    });
  }

  async function stripe(method, path, form = null) {
    const response = await fetchImpl(`https://api.stripe.com${path}`, {
      method,
      headers: { Authorization: `Bearer ${payments.key}`, 'Stripe-Version': STRIPE_VERSION, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(`Stripe answered ${response.status}: ${clean(body?.error?.message, 200)}`), { status: response.status });
    return body;
  }

  async function provider(url, form, token) {
    const response = await fetchImpl(url, {
      method: form ? 'POST' : 'GET',
      headers: { Accept: 'application/json', ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
    return body;
  }

  // The routes, by path. Each answers { status, location?, cookies?, page?, note? } and the
  // site turns that into the response; null: not a members path.
  //   GET  /login                       the log in buttons
  //   GET  /auth/<provider>             off to Discord or Google
  //   GET  /auth/<provider>/callback    back from them: logged in
  //   GET  /account                     who you are, your membership, Join or Manage, Log out
  //   POST /members/join                off to Stripe Checkout
  //   GET  /members/welcome             back from Checkout
  //   POST /members/manage              off to Stripe's page to change or cancel
  //   POST /logout
  function handles(pathname) {
    return on && (pathname === '/login' || pathname === '/account' || pathname === '/logout' || pathname.startsWith('/auth/') || pathname.startsWith('/members/'));
  }

  async function answer(req, url, origin, secure) {
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const post = req.method === 'POST';
    const who = login(req);
    const next = localPath(url.searchParams.get('next'));
    const toLogin = (back) => ({ status: 303, location: `/login?next=${encodeURIComponent(back)}` });
    // Logging in starts at SITE_URL, where the return address registered with Discord or
    // Google is, and where the login cookie then lives.
    const visitor = home ? visitorHost(req) : null;
    if (visitor && visitor !== home && !post && (path === '/login' || path === '/account' || /^\/auth\/[a-z]+$/.test(path))) return { status: 302, location: `${siteUrl}${url.pathname}${url.search}` };

    if (path === '/login' && !post) {
      if (who) return { status: 303, location: next };
      const error = url.searchParams.get('error');
      return { status: 200, page: 'login', next, note: error === 'cancelled' ? 'Log in was cancelled.' : error ? 'Log in did not work. Please try again.' : null };
    }

    const auth = /^\/auth\/(discord|google)(\/callback)?$/.exec(path);
    if (auth && !post && members.providers[auth[1]]) {
      const key = auth[1];
      const p = PROVIDERS[key];
      const redirectUri = `${origin}/auth/${key}/callback`;
      if (!auth[2]) {
        const state = b64(randomBytes(18));
        const value = signValue(members.secret, { p: 'state', s: state, pv: key, n: next, exp: now() + STATE_MINUTES * 60_000 });
        const query = new URLSearchParams({ client_id: members.providers[key].id, redirect_uri: redirectUri, response_type: 'code', scope: p.scope, state, ...p.extra });
        return { status: 302, location: `${p.authorize}?${query}`, cookies: [setCookie(STATE_COOKIE, value, STATE_MINUTES * 60, secure)] };
      }
      const saved = readSigned(members.secret, readCookie(req, STATE_COOKIE), 'state', now());
      const clear = setCookie(STATE_COOKIE, '', 0, secure);
      const back = localPath(saved?.n);
      if (!saved || saved.pv !== key || saved.s !== url.searchParams.get('state')) return { status: 303, location: `/login?error=state&next=${encodeURIComponent(back)}`, cookies: [clear] };
      if (url.searchParams.get('error') || !url.searchParams.get('code')) return { status: 303, location: `/login?error=cancelled&next=${encodeURIComponent(back)}`, cookies: [clear] };
      try {
        const token = await provider(p.token, { client_id: members.providers[key].id, client_secret: members.providers[key].secret, grant_type: 'authorization_code', code: clean(url.searchParams.get('code'), 2000), redirect_uri: redirectUri });
        if (typeof token?.access_token !== 'string') throw new Error('no access token');
        const user = p.user(await provider(p.me, null, token.access_token));
        if (!user.id) throw new Error('no user id');
        const email = typeof user.email === 'string' && user.email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(user.email) ? user.email : null;
        const value = signValue(members.secret, { p: 'session', sub: `${key}:${user.id}`, name: clean(user.name, 60), email, exp: now() + SESSION_DAYS * 86_400_000 });
        return { status: 303, location: back, cookies: [clear, setCookie(SESSION_COOKIE, value, SESSION_DAYS * 86_400, secure)] };
      } catch (error) {
        log(`[members] ${p.label} log in failed: ${error.message}`);
        return { status: 303, location: `/login?error=failed&next=${encodeURIComponent(back)}`, cookies: [clear] };
      }
    }

    if (path === '/logout' && post) return { status: 303, location: '/', cookies: [setCookie(SESSION_COOKIE, '', 0, secure)] };

    if (path === '/account' && !post) {
      if (!who) return toLogin('/account');
      const paid = payments ? await paidStatus(who) : null;
      const joined = url.searchParams.get('joined') === '1';
      const problem = url.searchParams.get('problem');
      return { status: 200, page: 'account', login: who, paid, joined, note: problem === 'checkout' ? 'Payment could not be started just now. Please try again in a minute.' : problem === 'manage' ? 'Managing your membership is not available right now. Please contact this site.' : null };
    }

    if (path === '/members/join' && post && payments) {
      if (!who) return toLogin('/account');
      const paid = await paidStatus(who);
      if (paid.paid) return { status: 303, location: '/account' };
      // Never a second membership for someone Stripe could not be asked about just now.
      if (paid.failed) return { status: 303, location: '/account' };
      try {
        const form = {
          mode: 'subscription',
          'line_items[0][quantity]': '1',
          'line_items[0][price]': await priceId(),
          // By card (Apple Pay and Google Pay included): paid at once, so the props open at once.
          'payment_method_types[0]': 'card',
          client_reference_id: who.sub.replace(':', '_'),
          'metadata[owlets_login]': who.sub,
          'subscription_data[metadata][owlets_login]': who.sub,
          success_url: `${origin}/members/welcome?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/account`,
        };
        if (paid.customer) form.customer = paid.customer;
        else if (who.email) form.customer_email = who.email;
        const session = await stripe('POST', '/v1/checkout/sessions', form);
        if (typeof session?.url !== 'string' || !session.url.startsWith('https://checkout.stripe.com/')) throw new Error('no Checkout address');
        return { status: 303, location: session.url };
      } catch (error) {
        log(`[members] could not start a payment: ${error.message}`);
        price = null; // an archived price is looked up again on the next Join
        return { status: 303, location: '/account?problem=checkout' };
      }
    }

    if (path === '/members/welcome' && !post && payments) {
      if (!who) return toLogin('/account');
      const id = String(url.searchParams.get('session_id') ?? '');
      if (!/^cs_(test|live)_[A-Za-z0-9]{10,250}$/.test(id)) return { status: 303, location: '/account' };
      try {
        const session = await stripe('GET', `/v1/checkout/sessions/${id}?expand[]=subscription`);
        const sub = session?.subscription;
        // Only a finished Checkout that was started by this login counts. Stripe's search can
        // take a minute to find a new membership, so the answer is kept here meanwhile.
        const customer = customerId(session?.customer);
        if (session?.metadata?.owlets_login === who.sub && session.status === 'complete' && PAID_STATES.has(sub?.status)) {
          remember(who.sub, { paid: true, customer, failed: false });
          // The login keeps the customer, so later checks are by customer (see lookUp).
          const cookies = customer && CUSTOMER_RE.test(customer) ? [setCookie(SESSION_COOKIE, signValue(members.secret, { p: 'session', sub: who.sub, name: who.name, email: who.email, c: customer, m: payments.test ? 't' : 'l', exp: who.exp }), Math.max(0, Math.floor((who.exp - now()) / 1000)), secure)] : undefined;
          return { status: 303, location: '/account?joined=1', cookies };
        }
      } catch (error) {
        log(`[members] could not read a finished payment: ${error.message}`);
      }
      return { status: 303, location: '/account' };
    }

    if (path === '/members/manage' && post && payments) {
      if (!who) return toLogin('/account');
      const paid = await paidStatus(who);
      if (!paid.customer) return { status: 303, location: '/account' };
      try {
        const portal = await stripe('POST', '/v1/billing_portal/sessions', { customer: paid.customer, return_url: `${origin}/account` });
        if (typeof portal?.url !== 'string' || !portal.url.startsWith('https://billing.stripe.com/')) throw new Error('no portal address');
        // Whatever they change there, ask Stripe afresh when they come back.
        status.delete(who.sub);
        return { status: 303, location: portal.url };
      } catch (error) {
        log(`[members] could not open the membership page: ${error.message}`);
        return { status: 303, location: '/account?problem=manage' };
      }
    }

    return null;
  }

  return {
    on,
    payments,
    providers: Object.keys(members.providers),
    // The extra form targets the Content-Security-Policy must allow: a form that posts here is
    // sent on to Stripe, and browsers check that redirect against form-action.
    formTargets: payments ? ['https://checkout.stripe.com', 'https://billing.stripe.com'] : [],
    login,
    viewer,
    handles,
    answer,
  };
}

const CUSTOMER_RE = /^cus_[A-Za-z0-9]{1,250}$/;

// Every call names its Stripe API version, so each owner's account answers the same, whatever its own default: an
// account made after 2026-09-30 defaults to a version that refuses Checkout's payment_method_types (found in the
// Owlets sandbox, 2026-12-22).
const STRIPE_VERSION = '2025-03-31.basil';

// The address the visitor typed: the Host, or, from a proxy on this machine, X-Forwarded-Host.
// A proxy that sends its own address (nginx's default, or an upstream's name) names no visitor's host: then null,
// and nobody is moved, so no address can send a visitor round in a loop.
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i;
function visitorHost(req) {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress ?? '');
  const forwarded = local ? String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim() : '';
  // As a browser names it: no default port. A name with no dot (an nginx upstream's) is a
  // proxy's own, never a visitor's.
  const host = (forwarded || String(req.headers.host ?? '')).toLowerCase().replace(/:(443|80)$/, '');
  return host && !LOCAL_HOST.test(host) && host.includes('.') ? host : null;
}
const customerId = (value) => (typeof value === 'string' ? value : typeof value?.id === 'string' ? value.id : null);

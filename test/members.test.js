// Members: sign-ups (Discord or Google) and payments (Stripe Checkout), against a pretend
// Discord, Google and Stripe. The real site, read over HTTP, as in site.test.js.

import { test } from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { startSite } from './helpers.js';
import { loadMembers, signValue, readSigned, localPath } from '../src/members.js';

const SECRET = 'x'.repeat(40);
const SIGNUPS = { MEMBERS_SECRET: SECRET, DISCORD_CLIENT_ID: 'disc-id', DISCORD_CLIENT_SECRET: 'disc-secret', GOOGLE_CLIENT_ID: 'goog-id', GOOGLE_CLIENT_SECRET: 'goog-secret' };
const PAYMENTS = { ...SIGNUPS, MEMBERS_STRIPE_KEY: 'sk_test_abcdefghijklmnop', MEMBERS_PRICE: '9.99' };
const SAME = { 'sec-fetch-site': 'same-origin' };

// A pretend internet: each call is recorded; `answers` maps "METHOD host/path" (no query) to
// a function of the call that returns [status, body].
function internet(answers = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const call = { method: init.method ?? 'GET', url: u, path: u.host + u.pathname, headers: init.headers ?? {}, form: init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null };
    calls.push(call);
    const reply = answers[`${call.method} ${call.path}`];
    if (!reply) return new Response(JSON.stringify({ error: { message: 'no such thing' } }), { status: 404 });
    const [status, body] = reply(call);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

const DISCORD = {
  'POST discord.com/api/oauth2/token': () => [200, { access_token: 'tok-1', token_type: 'Bearer' }],
  'GET discord.com/api/users/@me': () => [200, { id: '80351110224678912', username: 'nelly', global_name: 'Nelly', email: 'nelly@example.com', verified: true }],
};

const cookieOf = (response, name) => {
  const line = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  return line ? line.split(';')[0] : null;
};
// A login cookie as the site would set it.
const loggedIn = (site, sub = 'discord:80351110224678912', name = 'Nelly') =>
  `members=${signValue(SECRET, { p: 'session', sub, name, email: 'nelly@example.com', exp: site.clock.t + 86_400_000 })}`;

test('members are off unless their settings are given: no members pages, no POST, props open to all', async () => {
  const site = await startSite();
  try {
    assert.equal((await site.get('/login')).status, 404);
    assert.equal((await site.get('/account')).status, 404);
    assert.equal((await site.get('/logout', SAME, { method: 'POST' })).status, 405);
    const props = await site.page('/nba/props');
    assert.match(props, /<h1>NBA player props<\/h1>/);
    assert.match(props, /Tobias Harris/);
    assert.ok(!props.includes('class="account"'));
    assert.match((await site.get('/')).headers.get('content-security-policy'), /form-action 'self'; /);
  } finally {
    await site.stop();
  }
});

test('settings: a missing piece turns its part off and the log says why', () => {
  const logs = [];
  const log = (line) => logs.push(line);
  assert.equal(loadMembers({ DISCORD_CLIENT_ID: 'a', DISCORD_CLIENT_SECRET: 'b', MEMBERS_SECRET: 'short' }, log).signups, false);
  assert.match(logs.at(-1), /MEMBERS_SECRET is missing or shorter than 32 characters/);
  assert.equal(loadMembers({ GOOGLE_CLIENT_ID: 'a', MEMBERS_SECRET: SECRET }, log).signups, false);
  assert.ok(logs.some((l) => /Google log in needs both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/.test(l)));
  assert.equal(loadMembers({ MEMBERS_STRIPE_KEY: 'sk_test_abcdefghijklmnop', MEMBERS_PRICE: '5' }, log).payments, null);
  assert.match(logs.at(-1), /Payments need sign-ups/);
  assert.equal(loadMembers({ ...SIGNUPS, MEMBERS_STRIPE_KEY: 'pk_test_abcdefghijklmnop', MEMBERS_PRICE: '5' }, log).payments, null);
  assert.match(logs.at(-1), /not a Stripe secret key/);
  assert.equal(loadMembers({ ...SIGNUPS, MEMBERS_STRIPE_KEY: 'sk_test_abcdefghijklmnop', MEMBERS_PRICE: '0.50' }, log).payments, null);
  assert.match(logs.at(-1), /MEMBERS_PRICE/);
  const on = loadMembers({ ...PAYMENTS, MEMBERS_PRICE: '$12.5' }, log);
  assert.deepEqual([on.signups, on.payments.cents, on.payments.test, Object.keys(on.providers)], [true, 1250, true, ['discord', 'google']]);
});

test('signed values: a changed letter, another purpose or an old one is refused; next stays on this site', () => {
  const token = signValue(SECRET, { p: 'session', sub: 'discord:1', exp: 2000 });
  assert.equal(readSigned(SECRET, token, 'session', 1000).sub, 'discord:1');
  assert.equal(readSigned(SECRET, token, 'state', 1000), null);
  assert.equal(readSigned(SECRET, token, 'session', 2000), null);
  assert.equal(readSigned('y'.repeat(40), token, 'session', 1000), null);
  const [body, mac] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ p: 'session', sub: 'discord:2', exp: 2000 })).toString('base64url');
  assert.equal(readSigned(SECRET, `${forged}.${mac}`, 'session', 1000), null);
  assert.equal(readSigned(SECRET, `${body}.${mac.slice(0, -2)}`, 'session', 1000), null);
  assert.equal(localPath('/nba/props?game=x'), '/nba/props?game=x');
  for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', 'nba', '/a b']) assert.equal(localPath(bad), '/');
});

test('sign-ups: the props are for members, and logging in with Discord opens them', async () => {
  const net = internet(DISCORD);
  const site = await startSite({ env: SIGNUPS, fetchImpl: net.fetchImpl });
  try {
    // logged out: the board is open, the props ask for a login, and the header says Log in
    const board = await site.page('/nba');
    assert.match(board, /<a class="account" href="\/login\?next=%2Fnba">Log in<\/a>/);
    const gate = await site.get('/nba/props');
    assert.equal(gate.status, 200);
    const gateHtml = await gate.text();
    assert.match(gateHtml, /The player props are for members\./);
    assert.match(gateHtml, /<meta name="robots" content="noindex">/);
    assert.match(gateHtml, /href="\/login\?next=%2Fnba%2Fprops">Log in to see them/);
    assert.ok(!gateHtml.includes('Tobias Harris'));
    assert.equal((await site.get('/nba/props?fragment=1')).status, 404);

    // the log in page offers both
    const login = await site.page('/login?next=%2Fnba%2Fprops');
    assert.match(login, /href="\/auth\/discord\?next=%2Fnba%2Fprops">Log in with Discord/);
    assert.match(login, /href="\/auth\/google\?next=%2Fnba%2Fprops">Log in with Google/);

    // off to Discord, with a state kept in a short-lived cookie
    const out = await site.get('/auth/discord?next=%2Fnba%2Fprops');
    assert.equal(out.status, 302);
    const to = new URL(out.headers.get('location'));
    assert.equal(to.origin + to.pathname, 'https://discord.com/oauth2/authorize');
    assert.equal(to.searchParams.get('client_id'), 'disc-id');
    assert.equal(to.searchParams.get('redirect_uri'), `${site.base}/auth/discord/callback`);
    assert.equal(to.searchParams.get('scope'), 'identify email');
    const state = to.searchParams.get('state');
    const stateCookie = cookieOf(out, 'members_state');
    assert.match(out.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax; Max-Age=600$/);

    // back with another state: refused
    const wrong = await site.get(`/auth/discord/callback?code=abc&state=nope`, { cookie: stateCookie });
    assert.equal(wrong.status, 303);
    assert.equal(wrong.headers.get('location'), '/login?error=state&next=%2Fnba%2Fprops');
    assert.equal(net.calls.length, 0);

    // cancelled on Discord's page
    const cancelled = await site.get(`/auth/discord/callback?error=access_denied&state=${state}`, { cookie: stateCookie });
    assert.equal(cancelled.headers.get('location'), '/login?error=cancelled&next=%2Fnba%2Fprops');
    assert.match(await site.page('/login?error=cancelled'), /Log in was cancelled\./);

    // back with the right state: logged in, and on to the page asked for
    const back = await site.get(`/auth/discord/callback?code=abc&state=${state}`, { cookie: stateCookie });
    assert.equal(back.status, 303);
    assert.equal(back.headers.get('location'), '/nba/props');
    const token = net.calls.find((c) => c.path === 'discord.com/api/oauth2/token');
    assert.deepEqual(token.form, { client_id: 'disc-id', client_secret: 'disc-secret', grant_type: 'authorization_code', code: 'abc', redirect_uri: `${site.base}/auth/discord/callback` });
    assert.equal(net.calls.find((c) => c.path === 'discord.com/api/users/@me').headers.Authorization, 'Bearer tok-1');
    const session = cookieOf(back, 'members');
    assert.ok(session);
    assert.equal(cookieOf(back, 'members_state'), 'members_state=');

    // a member sees the props, and the header says Account
    const props = await site.page('/nba/props');
    assert.match(props, /class="account" href="\/login/); // a logged-out visitor in the same second still gets the gate
    const memberProps = await (await site.get('/nba/props', { cookie: session })).text();
    assert.match(memberProps, /Tobias Harris/);
    assert.match(memberProps, /<a class="account" href="\/account">Account<\/a>/);
    assert.equal((await site.get('/nba/props?fragment=1', { cookie: session })).status, 200);
    // ...and the logged-out visitor right after still does not
    assert.ok(!(await site.page('/nba/props')).includes('Tobias Harris'));

    const account = await (await site.get('/account', { cookie: session })).text();
    assert.match(account, /Logged in as <strong>Nelly<\/strong> with Discord\./);
    assert.match(account, /You are a member\./);

    // a cookie with one letter changed is no login
    const forged = session.slice(0, -3) + (session.endsWith('A') ? 'BBB' : 'AAA');
    assert.ok(!(await (await site.get('/nba/props', { cookie: forged })).text()).includes('Tobias Harris'));

    // log out: a form on this site only
    assert.equal((await site.get('/logout', { cookie: session, 'sec-fetch-site': 'cross-site' }, { method: 'POST' })).status, 403);
    const bye = await site.get('/logout', { cookie: session, ...SAME }, { method: 'POST' });
    assert.equal(bye.status, 303);
    assert.equal(bye.headers.get('location'), '/');
    assert.equal(cookieOf(bye, 'members'), 'members=');
    // and nothing else takes a POST
    assert.equal((await site.get('/nba', SAME, { method: 'POST' })).status, 405);
  } finally {
    await site.stop();
  }
});

test('sign-ups: a failed log in says so and logs why, without the secret', async () => {
  const net = internet({ 'POST oauth2.googleapis.com/token': () => [400, { error: 'invalid_grant' }] });
  const site = await startSite({ env: SIGNUPS, fetchImpl: net.fetchImpl });
  try {
    const out = await site.get('/auth/google');
    const to = new URL(out.headers.get('location'));
    assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(to.searchParams.get('scope'), 'openid email profile');
    const back = await site.get(`/auth/google/callback?code=abc&state=${to.searchParams.get('state')}`, { cookie: cookieOf(out, 'members_state') });
    assert.equal(back.headers.get('location'), '/login?error=failed&next=%2F');
    assert.equal(cookieOf(back, 'members'), null);
    assert.ok(site.logs.some((l) => /Google log in failed: oauth2\.googleapis\.com answered 400/.test(l)));
    assert.ok(!site.logs.join('\n').includes('goog-secret'));
  } finally {
    await site.stop();
  }
});

test('payments: a logged-in visitor who has not paid is asked to join, pays on Checkout, then sees the props', async () => {
  let searched = 0;
  let paid = false;
  let byCustomer = 'active';
  const net = internet({
    'GET api.stripe.com/v1/subscriptions/search': () => {
      searched += 1;
      return [200, { data: paid ? [{ id: 'sub_1', status: 'active', customer: 'cus_1' }] : [] }];
    },
    'GET api.stripe.com/v1/subscriptions': () => [200, { data: [{ id: 'sub_9', status: 'active', customer: 'cus_1', metadata: { owlets_login: 'discord:999' } }, { id: 'sub_1', status: byCustomer, customer: 'cus_1', metadata: { owlets_login: 'discord:80351110224678912' } }] }],
    'GET api.stripe.com/v1/prices': () => [200, { data: [] }],
    'POST api.stripe.com/v1/prices': () => [200, { id: 'price_abc123' }],
    'POST api.stripe.com/v1/checkout/sessions': () => [200, { id: 'cs_test_abcdefghijkl', url: 'https://checkout.stripe.com/c/pay/cs_test_abcdefghijkl' }],
    'GET api.stripe.com/v1/checkout/sessions/cs_test_abcdefghijkl': () => [200, { id: 'cs_test_abcdefghijkl', status: 'complete', customer: 'cus_1', metadata: { owlets_login: 'discord:80351110224678912' }, subscription: { id: 'sub_1', status: 'active' } }],
    'POST api.stripe.com/v1/billing_portal/sessions': () => [200, { url: 'https://billing.stripe.com/p/session/abc' }],
  });
  const site = await startSite({ env: PAYMENTS, fetchImpl: net.fetchImpl });
  try {
    const cookie = loggedIn(site);
    assert.match((await site.get('/')).headers.get('content-security-policy'), /form-action 'self' https:\/\/checkout\.stripe\.com https:\/\/billing\.stripe\.com;/);

    // not paid: the props ask to join
    const gate = await (await site.get('/nba/props', { cookie })).text();
    assert.match(gate, /Members pay \$9\.99 a month and see the player props\./);
    assert.match(gate, /<form method="post" action="\/members\/join"><button class="button" type="submit">Join for \$9\.99 a month<\/button><\/form>/);
    const search = net.calls.find((c) => c.path === 'api.stripe.com/v1/subscriptions/search');
    assert.equal(search.url.searchParams.get('query'), "metadata['owlets_login']:'discord:80351110224678912'");
    assert.equal(search.headers.Authorization, 'Bearer sk_test_abcdefghijklmnop');
    const account = await (await site.get('/account', { cookie })).text();
    assert.match(account, /A membership is \$9\.99 a month\./);
    assert.match(account, /This site takes test payments only/);

    // join: from another site, refused; from this one, off to Checkout
    assert.equal((await site.get('/members/join', { cookie, 'sec-fetch-site': 'cross-site' }, { method: 'POST' })).status, 403);
    const join = await site.get('/members/join', { cookie, ...SAME }, { method: 'POST' });
    assert.equal(join.status, 303);
    assert.equal(join.headers.get('location'), 'https://checkout.stripe.com/c/pay/cs_test_abcdefghijkl');
    // the site's price: looked up by its key, made once when there is none
    assert.equal(net.calls.find((c) => c.method === 'GET' && c.path === 'api.stripe.com/v1/prices').url.searchParams.get('lookup_keys[]'), 'owlets_members_usd_999_month');
    assert.deepEqual(net.calls.find((c) => c.method === 'POST' && c.path === 'api.stripe.com/v1/prices').form, {
      currency: 'usd',
      unit_amount: '999',
      'recurring[interval]': 'month',
      'product_data[name]': 'Odds board membership',
      lookup_key: 'owlets_members_usd_999_month',
      transfer_lookup_key: 'true',
    });
    const checkout = net.calls.find((c) => c.path === 'api.stripe.com/v1/checkout/sessions');
    assert.deepEqual(checkout.form, {
      mode: 'subscription',
      'line_items[0][quantity]': '1',
      'line_items[0][price]': 'price_abc123',
      'payment_method_types[0]': 'card',
      client_reference_id: 'discord_80351110224678912',
      'metadata[owlets_login]': 'discord:80351110224678912',
      'subscription_data[metadata][owlets_login]': 'discord:80351110224678912',
      success_url: `${site.base}/members/welcome?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${site.base}/account`,
      customer_email: 'nelly@example.com',
    });

    // back from Checkout: Stripe's search has not caught up yet, the finished Checkout counts
    const welcome = await site.get('/members/welcome?session_id=cs_test_abcdefghijkl', { cookie });
    assert.equal(welcome.headers.get('location'), '/account?joined=1');
    // the login now keeps the Stripe customer, with the same expiry
    const kept = cookieOf(welcome, 'members');
    const value = readSigned(SECRET, kept.slice('members='.length), 'session', site.clock.t);
    assert.deepEqual([value.sub, value.c, value.m, value.exp], ['discord:80351110224678912', 'cus_1', 't', site.clock.t + 86_400_000]);
    const before = searched;
    const props = await (await site.get('/nba/props', { cookie })).text();
    assert.match(props, /Tobias Harris/);
    assert.equal(searched, before, 'the finished Checkout is remembered: no search');
    assert.match(await (await site.get('/account?joined=1', { cookie })).text(), /Thanks, your membership is active\./);

    // a second Join elsewhere uses the same price: none is made again
    const third = loggedIn(site, 'google:333', 'Third');
    await site.get('/members/join', { cookie: third, ...SAME }, { method: 'POST' });
    assert.equal(net.calls.filter((c) => c.path === 'api.stripe.com/v1/prices').length, 2);
    assert.equal(net.calls.filter((c) => c.path === 'api.stripe.com/v1/checkout/sessions').at(-1).form['line_items[0][price]'], 'price_abc123');

    // someone else's finished Checkout does not count for this login
    const other = loggedIn(site, 'google:111', 'Other');
    assert.equal((await site.get('/members/welcome?session_id=cs_test_abcdefghijkl', { cookie: other })).headers.get('location'), '/account');
    assert.ok(!(await (await site.get('/nba/props', { cookie: other })).text()).includes('Tobias Harris'));

    // manage: off to Stripe's own page
    const manage = await site.get('/members/manage', { cookie, ...SAME }, { method: 'POST' });
    assert.equal(manage.headers.get('location'), 'https://billing.stripe.com/p/session/abc');
    assert.deepEqual(net.calls.find((c) => c.path === 'api.stripe.com/v1/billing_portal/sessions').form, { customer: 'cus_1', return_url: `${site.base}/account` });

    // on a later day Stripe's search answers for the member
    paid = true;
    site.clock.t += 10 * 60_000;
    assert.match(await (await site.get('/nba/props', { cookie })).text(), /Tobias Harris/);
    // with the customer in the login, Stripe's list of that customer's memberships answers, not
    // the search, and only this login's membership counts
    site.clock.t += 10 * 60_000;
    paid = false;
    const searches = searched;
    assert.match(await (await site.get('/nba/props', { cookie: kept })).text(), /Tobias Harris/);
    assert.equal(searched, searches);
    const list = net.calls.filter((c) => c.path === 'api.stripe.com/v1/subscriptions').at(-1);
    assert.deepEqual([list.url.searchParams.get('customer'), list.url.searchParams.get('status')], ['cus_1', 'all']);
    byCustomer = 'canceled';
    site.clock.t += 10 * 60_000;
    assert.match(await (await site.get('/nba/props', { cookie: kept })).text(), /Join for \$9\.99 a month/);
    // a paying member is not shown a price they may no longer pay
    byCustomer = 'active';
    site.clock.t += 10 * 60_000;
    const page = await (await site.get('/account', { cookie: kept })).text();
    assert.match(page, /Your membership is active\./);
    assert.ok(!page.includes('$9.99'));
  } finally {
    await site.stop();
  }
});

test('payments: when Stripe cannot be reached, a member who had paid keeps access and others are told', async () => {
  let down = false;
  const net = internet({
    'GET api.stripe.com/v1/subscriptions/search': (call) => (down ? [500, { error: { message: 'boom' } }] : [200, { data: call.url.searchParams.get('query').includes('discord:1') ? [{ status: 'active', customer: 'cus_1' }] : [{ status: 'canceled', customer: 'cus_2' }] }]),
    'GET api.stripe.com/v1/subscriptions': (call) => (down ? [500, { error: { message: 'boom' } }] : [200, { data: [{ status: call.url.searchParams.get('customer') === 'cus_1' ? 'active' : 'canceled', customer: call.url.searchParams.get('customer'), metadata: { owlets_login: call.url.searchParams.get('customer') === 'cus_1' ? 'discord:1' : 'discord:2' } }] }]),
  });
  const site = await startSite({ env: PAYMENTS, fetchImpl: net.fetchImpl });
  try {
    const member = loggedIn(site, 'discord:1');
    const lapsed = loggedIn(site, 'discord:2');
    assert.match(await (await site.get('/nba/props', { cookie: member })).text(), /Tobias Harris/);
    const gate = await (await site.get('/nba/props', { cookie: lapsed })).text();
    assert.ok(!gate.includes('Tobias Harris'));
    down = true;
    site.clock.t += 10 * 60_000;
    assert.match(await (await site.get('/nba/props', { cookie: member })).text(), /Tobias Harris/);
    const told = await (await site.get('/nba/props', { cookie: lapsed })).text();
    assert.match(told, /We could not check your membership just now/);
    assert.ok(site.logs.some((l) => /could not ask Stripe about a membership: Stripe answered 500: boom/.test(l)));
    // and is offered no Join: no second membership for someone Stripe could not be asked about
    assert.ok(!told.includes('action="/members/join"'));
    assert.ok(!(await (await site.get('/account', { cookie: lapsed })).text()).includes('action="/members/join"'));
    let join = await site.get('/members/join', { cookie: lapsed, ...SAME }, { method: 'POST' });
    assert.equal(join.headers.get('location'), '/account');
    assert.ok(!net.calls.some((c) => c.path === 'api.stripe.com/v1/checkout/sessions'));
    // a failed Checkout start goes back to the account page with a note
    down = false;
    site.clock.t += 10 * 60_000;
    join = await site.get('/members/join', { cookie: lapsed, ...SAME }, { method: 'POST' });
    assert.equal(join.headers.get('location'), '/account?problem=checkout');
  } finally {
    await site.stop();
  }
});

test('members pages are never kept by a cache, and robots are kept out of them', async () => {
  const site = await startSite({ env: SIGNUPS, fetchImpl: internet().fetchImpl });
  try {
    const login = await site.get('/login');
    assert.equal(login.headers.get('cache-control'), 'no-store');
    assert.equal(login.headers.get('x-robots-tag'), 'noindex');
    assert.equal((await site.get('/account')).headers.get('location'), '/login?next=%2Faccount');
    const robots = await site.page('/robots.txt');
    assert.match(robots, /Disallow: \/login\nDisallow: \/account\nDisallow: \/auth\/\nDisallow: \/members\//);
    const health = await (await site.get('/healthz')).json();
    assert.deepEqual(health.members, { signups: 'on', payments: 'off', logins: ['discord', 'google'] });
    // payments are off: their routes are not there
    assert.equal((await site.get('/members/join', { cookie: loggedIn(site), ...SAME }, { method: 'POST' })).status, 404);
  } finally {
    await site.stop();
  }
});

test('game pages: their player props are for members too', async () => {
  const site = await startSite({ env: SIGNUPS, fetchImpl: internet().fetchImpl });
  try {
    const out = await site.page('/nba/game/san-antonio-spurs-at-cleveland-cavaliers-20261216');
    assert.match(out, /The player props are for members\. <a href="\/nba\/props\?game=san-antonio-spurs-at-cleveland-cavaliers-20261216">/);
    assert.ok(!out.includes('Tobias Harris'));
    assert.match(out, /<h2>Odds<\/h2>/);
    const fragment = await site.page('/nba/game/san-antonio-spurs-at-cleveland-cavaliers-20261216?fragment=1');
    assert.ok(!fragment.includes('Tobias Harris'));
    const member = await (await site.get('/nba/game/san-antonio-spurs-at-cleveland-cavaliers-20261216', { cookie: loggedIn(site) })).text();
    assert.match(member, /Tobias Harris/);
  } finally {
    await site.stop();
  }
});

test('SITE_URL: logging in starts there; a HEAD never spends a login code', async () => {
  const net = internet(DISCORD);
  const site = await startSite({ env: { ...SIGNUPS, SITE_URL: 'https://odds.example.com' }, fetchImpl: net.fetchImpl });
  try {
    // A visitor on another of the site's addresses (Caddy passes the Host on; a proxy here may
    // send it as X-Forwarded-Host) is moved to SITE_URL first.
    for (const path of ['/login?next=%2Fnba%2Fprops', '/auth/discord?next=%2Fnba', '/account']) {
      const response = await site.get(path, { 'x-forwarded-host': 'www.example.com' });
      assert.equal(response.status, 302, path);
      assert.equal(response.headers.get('location'), `https://odds.example.com${path}`);
    }
    // At SITE_URL's own host, or behind a proxy that sends only its own address, nobody is moved:
    // no address can send a visitor round in a loop.
    assert.equal((await site.get('/login', { 'x-forwarded-host': 'odds.example.com' })).status, 200);
    assert.equal((await site.get('/login', { 'x-forwarded-host': 'ODDS.example.com' })).status, 200);
    assert.equal((await site.get('/login')).status, 200);
    assert.equal((await site.get('/login', { 'x-forwarded-host': 'odds.example.com:443' })).status, 200);
    // fetch sends its own Host: node's http sends the one given, as nginx would
    const asProxy = (host) =>
      new Promise((resolve, reject) => {
        const request = http.request(`${site.base}/login`, { headers: { host } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        request.on('error', reject);
        request.end();
      });
    assert.equal(await asProxy('app'), 200, 'an nginx upstream name');
    assert.equal(await asProxy('www.example.com'), 302, 'a visitor on another address');
    const head = await site.get('/auth/discord/callback?code=abc&state=x', {}, { method: 'HEAD' });
    assert.equal(head.status, 405);
    assert.equal(net.calls.length, 0);
  } finally {
    await site.stop();
  }
});

test('payments: a saved customer this Stripe account does not know, or one from test mode, never locks a member out', async () => {
  const net = internet({
    'GET api.stripe.com/v1/subscriptions': () => [404, { error: { message: 'No such customer' } }],
    'GET api.stripe.com/v1/subscriptions/search': () => [200, { data: [{ status: 'active', customer: 'cus_live' }] }],
  });
  const site = await startSite({ env: PAYMENTS, fetchImpl: net.fetchImpl });
  try {
    const login = (c, m) => `members=${signValue(SECRET, { p: 'session', sub: 'discord:7', name: 'N', email: null, c, m, exp: site.clock.t + 86_400_000 })}`;
    // unknown to Stripe: asked by login instead, and the member gets in
    assert.match(await (await site.get('/nba/props', { cookie: login('cus_gone', 't') })).text(), /Tobias Harris/);
    assert.ok(net.calls.some((c) => c.path === 'api.stripe.com/v1/subscriptions/search'));
    // saved under a live key while this site has a test key: not used at all
    const before = net.calls.filter((c) => c.path === 'api.stripe.com/v1/subscriptions').length;
    site.clock.t += 10 * 60_000;
    const other = `members=${signValue(SECRET, { p: 'session', sub: 'discord:8', name: 'N', email: null, c: 'cus_x', m: 'l', exp: site.clock.t + 86_400_000 })}`;
    assert.match(await (await site.get('/nba/props', { cookie: other })).text(), /Tobias Harris/);
    assert.equal(net.calls.filter((c) => c.path === 'api.stripe.com/v1/subscriptions').length, before);
  } finally {
    await site.stop();
  }
});

test('payments: every Stripe call names the API version the site is written for', async () => {
  const seen = [];
  const net = internet({
    'GET api.stripe.com/v1/subscriptions/search': () => [200, { data: [] }],
    'GET api.stripe.com/v1/prices': () => [200, { data: [{ id: 'price_abc123' }] }],
    'POST api.stripe.com/v1/checkout/sessions': () => [200, { id: 'cs_test_abcdefghijkl', url: 'https://checkout.stripe.com/c/pay/cs_test_abcdefghijkl' }],
  });
  const fetchImpl = (url, init = {}) => {
    if (String(url).startsWith('https://api.stripe.com/')) seen.push(new Headers(init.headers).get('stripe-version'));
    return net.fetchImpl(url, init);
  };
  const site = await startSite({ env: PAYMENTS, fetchImpl });
  try {
    const cookie = `members=${signValue(SECRET, { p: 'session', sub: 'discord:9', name: 'N', email: null, exp: site.clock.t + 86_400_000 })}`;
    await (await site.get('/nba/props', { cookie })).text();
    const join = await site.get('/members/join', { cookie, ...SAME }, { method: 'POST' });
    assert.equal(join.headers.get('location'), 'https://checkout.stripe.com/c/pay/cs_test_abcdefghijkl');
    assert.ok(seen.length >= 3, `${seen.length} calls`); // the paid check, the price, Checkout
    assert.deepEqual([...new Set(seen)], ['2025-03-31.basil']);
  } finally {
    await site.stop();
  }
});

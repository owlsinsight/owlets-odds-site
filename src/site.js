// The web side: which address shows which page, the headers, the request limit, the files in public/.
//
// To add a page: write a function in src/pages/ that returns layout(site, {...}), then add
// one line to route() below. Every page is drawn from site.cache (what the poller last
// fetched); nothing here ever asks the data source for anything.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SPORTS } from './config.js';
import { makeClock } from './format.js';
import { accentCss } from './theme.js';
import { LOOKS, lookFile } from './looks.js';
import { createLimiter } from './ratelimit.js';
import { esc } from './html.js';
import { searchKey } from './normalize.js';
import { freshness } from './pages/parts.js';
import { notFound } from './pages/layout.js';
import { boardPage, boardFragment } from './pages/board.js';
import { gamePage, gameFragment, findGame } from './pages/game.js';
import { propsPage, propsFragment } from './pages/props.js';
import { loginPage, accountPage, membersOnlyPage } from './pages/members.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const PAGE_CACHE_MS = 1000; // a drawn page is reused for this long, so a burst of visitors costs one render
const PAGE_CACHE_MOST = 500; // pages kept at once (older ones are dropped whenever a page is drawn)

// No inline script or style anywhere: everything comes from this site's own files. With
// payments on, a form here may be sent on to Stripe (src/members.js formTargets).
const csp = (formTargets = []) =>
  `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action ${["'self'", ...formTargets].join(' ')}; base-uri 'none'; frame-ancestors 'none'`;
const SECURITY_HEADERS = {
  'Content-Security-Policy': csp(),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};
// Sent only when the server's own proxy says the visitor came over https: never on plain http,
// where a visitor's browser would then refuse the site. No includeSubDomains, no preload: the
// site answers for its own name only.
const HSTS = { 'Strict-Transport-Security': 'max-age=31536000' };
const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

// Sign-ups and payments off: what createSite uses when it is given no members part.
const NO_MEMBERS = { on: false, payments: null, providers: [], formTargets: [], handles: () => false, viewer: async () => ({ kind: 'off', allowed: true, login: null }) };

export function createSite({ config, cache, paused = () => null, members = NO_MEMBERS, now = Date.now, log = console.error }) {
  const files = loadPublic(config);
  const security = { ...SECURITY_HEADERS, 'Content-Security-Policy': csp(members.formTargets) };
  const site = {
    config,
    cache,
    members,
    now,
    clock: makeClock(config.timeZone),
    asset: (name) => `${name}?v=${files.get(name)?.version ?? '0'}`, // a new address whenever the file changes
  };
  const wait = createLimiter({ perMinute: config.ratePerMinute, now });
  const drawn = new Map(); // address -> { at, body, gzip }
  site.pagesKept = () => drawn.size; // for the tests
  let missing = null;

  // Which page an address shows. Returns the HTML, or null for "no such page". `site` here is
  // this site as one viewer sees it (site.viewer, src/members.js), for the header and the
  // members-only pages.
  function route(pathname, query, site) {
    // Your own pages go here, for example:  if (pathname === '/about') return aboutPage(site);
    const fragment = query.get('fragment') === '1';
    const parts = pathname.split('/').filter(Boolean);
    const sport = parts.length ? parts[0] : config.sports[0];
    if (!config.sports.includes(sport)) return null;
    const home = parts.length === 0; // the address / alone: with a LOOK it opens with the photo and the name
    if (parts.length <= 1) return fragment ? boardFragment(site, sport, home) : boardPage(site, sport, home);
    if (parts.length === 2 && parts[1] === 'props' && config.props) {
      // Members only while sign-ups are on (src/members.js).
      if (members.on && !site.viewer?.allowed) return fragment ? null : membersOnlyPage(site, sport, pathname);
      const filters = { game: query.get('game') ?? '', category: query.get('category') ?? '', q: query.get('q') ?? '' };
      return fragment ? propsFragment(site, sport, filters) : propsPage(site, sport, filters);
    }
    if (parts.length === 3 && parts[1] === 'game' && slug(parts[2])) {
      const found = findGame(site, sport, parts[2]);
      if (!found) return null;
      return fragment ? gameFragment(site, sport, parts[2], found) : gamePage(site, sport, parts[2], found);
    }
    return null;
  }

  function handle(req, res) {
    respond(req, res).catch((error) => {
      log(`[site] ${req.method} ${String(req.url).slice(0, 200)}: ${error.stack ?? error}`);
      if (!res.headersSent) send(req, res, 500, 'text/plain; charset=utf-8', Buffer.from('Something went wrong on this site. Please try again in a moment.\n'), { 'Cache-Control': 'no-store' });
      else res.end();
    });
  }

  async function respond(req, res) {
    // POST only for the members forms (Join, Manage, Log out), checked once the address is read.
    const post = req.method === 'POST' && members.on;
    if (req.method !== 'GET' && req.method !== 'HEAD' && !post) return send(req, res, 405, 'text/plain; charset=utf-8', Buffer.from('This site only answers GET requests.\n'), { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
    if (String(req.url).length > 2000) return send(req, res, 414, 'text/plain; charset=utf-8', Buffer.from('That address is too long.\n'), { 'Cache-Control': 'no-store' });
    let url;
    try {
      url = new URL(req.url, 'http://site.invalid');
    } catch {
      return send(req, res, 400, 'text/plain; charset=utf-8', Buffer.from('That address cannot be read.\n'), { 'Cache-Control': 'no-store' });
    }
    // Trailing slashes off, in linear time (a regex here was quadratic on a path of slashes).
    let end = url.pathname.length;
    while (end > 1 && url.pathname.charCodeAt(end - 1) === 47) end -= 1;
    const pathname = url.pathname.slice(0, end);
    if (post && !members.handles(pathname)) return send(req, res, 405, 'text/plain; charset=utf-8', Buffer.from('This site only answers GET requests.\n'), { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
    if (post) {
      // A form from this site only. The login cookie is SameSite=Lax, so another site's form
      // never carries it; this refuses such a form outright.
      if (!sameOrigin(req)) return send(req, res, 403, 'text/plain; charset=utf-8', Buffer.from('That form did not come from this site.\n'), { 'Cache-Control': 'no-store' });
      if (Number(req.headers['content-length'] ?? 0) > 4096) return send(req, res, 413, 'text/plain; charset=utf-8', Buffer.from('Too much was sent.\n'), { 'Cache-Control': 'no-store', Connection: 'close' });
      req.resume(); // the forms carry nothing the site reads
    }

    const file = files.get(pathname);
    if (file) {
      const lasting = url.searchParams.get('v') === file.version;
      return send(req, res, 200, file.type, file.body, { 'Cache-Control': lasting ? 'public, max-age=31536000, immutable' : 'public, max-age=300' }, file.gzip);
    }
    if (pathname === '/healthz') return send(req, res, 200, 'application/json; charset=utf-8', Buffer.from(JSON.stringify(health()) + '\n'), { 'Cache-Control': 'no-store' });

    const seconds = wait(clientAddress(req));
    if (seconds) {
      return send(req, res, 429, 'text/plain; charset=utf-8', Buffer.from(`Too many requests from your address. Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.\n`), { 'Retry-After': String(seconds), 'Cache-Control': 'no-store' });
    }
    // Without SITE_URL these two name the address the request came to, so no cache may keep them.
    const lasting = { 'Cache-Control': config.siteUrl ? 'public, max-age=3600' : 'no-store' };
    const hidden = members.on ? 'Disallow: /login\nDisallow: /account\nDisallow: /auth/\nDisallow: /members/\n' : '';
    if (pathname === '/robots.txt') return send(req, res, 200, 'text/plain; charset=utf-8', Buffer.from(`User-agent: *\nAllow: /\nDisallow: /*fragment=\n${hidden}\nSitemap: ${origin(req)}/sitemap.xml\n`), lasting);
    if (pathname === '/sitemap.xml') return send(req, res, 200, 'application/xml; charset=utf-8', Buffer.from(sitemap(origin(req))), lasting);

    // The members pages are drawn for each visitor and never kept (src/members.js).
    if (members.handles(pathname)) {
      // A link checker's HEAD must not spend a login code or ask Stripe about a payment.
      if (req.method === 'HEAD') return send(req, res, 405, 'text/plain; charset=utf-8', Buffer.from(''), { Allow: 'GET, POST', 'Cache-Control': 'no-store' });
      const done = await members.answer(req, url, origin(req), viaHttps(req));
      if (done) return sendMembers(req, res, done);
    }
    if (post) return send(req, res, 404, 'text/plain; charset=utf-8', Buffer.from('Not found.\n'), { 'Cache-Control': 'no-store' });

    // Who is looking, while sign-ups are on: logged out, logged in, or a member. Only a
    // members-only page asks Stripe (deep); the others need the cookie alone.
    const deep = config.props && /^\/[a-z]+\/(props|game\/[^/]+)$/.test(pathname);
    const viewer = members.on ? await members.viewer(req, deep) : null;
    const view = viewer ? Object.assign(Object.create(site), { viewer }) : site;

    // Only the filters the pages read, as the pages read them, become part of the cache key, so
    // odd query strings cannot fill it: a game address, a category key, the player search folded
    // and cut to its 40 characters.
    const query = new URLSearchParams();
    const filters = { game: slug(url.searchParams.get('game')), category: word(url.searchParams.get('category')), q: searchKey(String(url.searchParams.get('q') ?? '').slice(0, 40)) };
    for (const [name, value] of Object.entries(filters)) if (value) query.set(name, value);
    if (url.searchParams.get('fragment') === '1') query.set('fragment', '1');
    const key = `${pathname}?${query}${viewer ? `#${viewer.kind}${viewer.failed ? '!' : ''}` : ''}`;
    const t = now();
    let page = drawn.get(key);
    if (!page || t - page.at >= PAGE_CACHE_MS) {
      const result = route(pathname, query, view);
      if (result === null) {
        if (query.get('fragment')) return send(req, res, 404, 'text/plain; charset=utf-8', Buffer.from('Not found.\n'), { 'Cache-Control': 'no-store' });
        if (viewer) return send(req, res, 404, 'text/html; charset=utf-8', Buffer.from(String(notFound(view))), { 'Cache-Control': 'no-store' });
        missing ??= pack(notFound(site));
        return send(req, res, 404, 'text/html; charset=utf-8', missing.body, { 'Cache-Control': 'no-store' }, missing.gzip);
      }
      page = { at: t, ...pack(result) };
      // A page past its second is of no more use: such pages go whenever a page is drawn, so
      // the cache holds only what was drawn in the last second, and never more than 500 pages.
      for (const [old, kept] of drawn) if (t - kept.at >= PAGE_CACHE_MS) drawn.delete(old);
      if (drawn.size >= PAGE_CACHE_MOST) drawn.clear();
      drawn.set(key, page);
    }
    const extra = { 'Cache-Control': 'no-store' };
    if (query.get('fragment')) extra['X-Robots-Tag'] = 'noindex';
    return send(req, res, 200, 'text/html; charset=utf-8', page.body, extra, page.gzip);
  }

  // A members route's answer (src/members.js) as a response: a redirect, or a page.
  async function sendMembers(req, res, done) {
    const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
    if (done.cookies) headers['Set-Cookie'] = done.cookies;
    if (done.location) return send(req, res, done.status, 'text/plain; charset=utf-8', Buffer.from(''), { ...headers, Location: done.location });
    const view = Object.assign(Object.create(site), { viewer: await members.viewer(req, false) });
    const page = done.page === 'login' ? loginPage(view, done) : accountPage(view, done);
    return send(req, res, done.status, 'text/html; charset=utf-8', Buffer.from(String(page)), headers);
  }

  function send(req, res, status, type, body, headers = {}, gzip = null) {
    const zipped = gzip && acceptsGzip(req.headers['accept-encoding']);
    const out = zipped ? gzip : body;
    res.writeHead(status, {
      ...security,
      ...(viaHttps(req) ? HSTS : {}),
      'Content-Type': type,
      'Content-Length': out.length,
      ...(gzip ? { Vary: 'Accept-Encoding' } : {}),
      ...(zipped ? { 'Content-Encoding': 'gzip' } : {}),
      ...headers,
    });
    res.end(req.method === 'HEAD' ? undefined : out);
  }

  // The visitor's address, for the request limit. Behind the server's own proxy (Caddy on an
  // Owlets server) the connection comes from 127.0.0.1 and the proxy puts the address it saw
  // last in X-Forwarded-For; anything earlier in that header was written by the visitor.
  function clientAddress(req) {
    const peer = req.socket.remoteAddress ?? '';
    if (!LOOPBACK.includes(peer)) return visitor(peer);
    const named = config.clientIpHeader ? String(req.headers[config.clientIpHeader] ?? '').trim() : '';
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map((part) => part.trim()).filter(Boolean);
    return visitor((named || forwarded.at(-1) || peer).slice(0, 64));
  }

  // Where the site lives, for robots.txt and the sitemap: SITE_URL, or the address the request came to.
  function origin(req) {
    if (config.siteUrl) return config.siteUrl;
    const host = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i.test(req.headers.host ?? '') ? req.headers.host : `localhost:${config.port}`;
    const secure = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';
    return `${secure ? 'https' : 'http'}://${host}`;
  }

  function sitemap(base) {
    const paths = ['/', ...config.sports.flatMap((sport) => [`/${sport}`, ...(config.props ? [`/${sport}/props`] : [])])];
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `<url><loc>${esc(base + p)}</loc></url>`).join('\n')}\n</urlset>\n`;
  }

  // /healthz: how old each sport's data is. The only JSON this site serves, and it holds no prices.
  function health() {
    const t = now();
    const report = (entry, on = true) => ({
      state: !on ? 'off' : entry.refused ? 'not in data plan' : freshness(entry, t).state,
      ageSeconds: entry.at ? Math.round((t - entry.at) / 1000) : null,
      everySeconds: Number.isFinite(entry.every) ? Math.round(entry.every / 1000) : null,
      games: entry.data?.games.length ?? 0,
      error: entry.error?.code ?? null,
    });
    return {
      ok: true,
      paused: paused(),
      // Only while sign-ups are on, so a site without them reports exactly what it did before.
      ...(members.on ? { members: { signups: 'on', payments: members.payments ? (members.payments.test ? 'test' : 'on') : 'off', logins: members.providers } } : {}),
      sports: Object.fromEntries(config.sports.map((sport) => [sport, { name: SPORTS[sport].label, odds: report(cache[sport].odds), props: report(cache[sport].props, config.props) }])),
    };
  }

  return { handle, site };
}

// The request came through the server's own proxy (from this machine), which says it arrived
// over https: that proxy sends the one scheme, so anything but exactly "https" is not it.
const viaHttps = (req) => LOOPBACK.includes(req.socket?.remoteAddress ?? '') && req.headers['x-forwarded-proto'] === 'https';

// A form posted from this site's own pages: the browser's Sec-Fetch-Site says so, or, from a
// browser that does not send it, the Origin names this site's own host.
function sameOrigin(req) {
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite !== undefined) return fetchSite === 'same-origin';
  const from = req.headers.origin;
  if (from === undefined) return true; // an old browser: the SameSite cookie still stands
  try {
    return new URL(from).host === req.headers.host;
  } catch {
    return false;
  }
}

// Accept-Encoding names gzip with a weight above 0 ("gzip;q=0" means "not gzip").
function acceptsGzip(header) {
  for (const part of String(header ?? '').slice(0, 1000).split(',')) {
    const [name, ...params] = part.split(';').map((item) => item.trim().toLowerCase());
    if (name !== 'gzip') continue;
    const weight = params.find((item) => item.startsWith('q='));
    return weight === undefined || Number(weight.slice(2)) > 0;
  }
  return false;
}

// The key the request limit counts by: an IPv4 address, or the /64 network of an IPv6 one
// (one home or one server gets a whole /64, so its single addresses are not separate visitors).
export function visitor(address) {
  const v4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (v4) return v4[1];
  if (!address.includes(':')) return address;
  const [head, tail = ''] = address.toLowerCase().split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = address.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

const slug = (value) => (typeof value === 'string' && /^[a-z0-9-]{1,120}$/.test(value) ? value : '');
const word = (value) => (typeof value === 'string' && /^[a-z0-9_]{1,40}$/.test(value) ? value : '');

function pack(page) {
  const body = Buffer.from(String(page));
  return { body, gzip: zlib.gzipSync(body, { level: 5 }) };
}

// Everything in public/ is read once at start and served from memory: public/site.css is /site.css.
function loadPublic(config) {
  const files = new Map();
  const add = (name, body) => {
    const type = TYPES[path.extname(name)];
    if (!type) return;
    const text = !name.endsWith('.woff2') && !name.endsWith('.jpg'); // these are packed already
    files.set(name, { body, type, gzip: text ? zlib.gzipSync(body) : null, version: createHash('sha1').update(body).digest('hex').slice(0, 10) });
  };
  for (const entry of fs.readdirSync(PUBLIC_DIR, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (path.basename(entry.parentPath) === 'looks' && !lookFile(entry.name, config.look)) continue; // another look's, or no look
    add('/' + path.relative(PUBLIC_DIR, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'), fs.readFileSync(path.join(entry.parentPath, entry.name)));
  }
  if (config.accent) add('/accent.css', Buffer.from(accentCss(config.accent, config.theme, LOOKS[config.look])));
  return files;
}

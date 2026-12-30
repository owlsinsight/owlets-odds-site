// Settings. Every one is an environment variable, every one is optional, and a bad value
// never stops the site: it falls back to the default and says so once in the log.
// The README lists them all with examples.

import net from 'node:net';
import { loadMembers } from './members.js';
import { LOOKS, fitName } from './looks.js';

// The sports the feed serves. `joiner` and `homeFirst` only change how a game is written:
// "Nuggets at Trail Blazers" for US sports, "Arsenal vs Chelsea" (home side first) for soccer.
export const SPORTS = {
  nba: { label: 'NBA', joiner: 'at' },
  ncaab: { label: 'NCAAB', joiner: 'at' },
  nfl: { label: 'NFL', joiner: 'at' },
  nhl: { label: 'NHL', joiner: 'at' },
  ncaaf: { label: 'NCAAF', joiner: 'at' },
  mlb: { label: 'MLB', joiner: 'at' },
  soccer: { label: 'Soccer', joiner: 'vs', homeFirst: true },
  tennis: { label: 'Tennis', joiner: 'vs' },
};

const DEFAULTS = {
  port: 3000,
  host: '127.0.0.1',
  siteName: 'Odds board',
  sports: ['nba', 'nfl', 'nhl', 'mlb'],
  oddsFormat: 'american',
  timeZone: 'America/New_York',
  theme: 'auto',
  dataServer: 'http://127.0.0.1:7777', // the Owls data service, on the server itself
  oddsSeconds: 30,
  propsSeconds: 90,
  ratePerMinute: 40,
};

const clean = (value, max) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max);

const list = (value) =>
  clean(value, 2000)
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

export function loadConfig(env = process.env, log = console.warn) {
  const given = (name) => clean(env[name], 4000) !== '';
  const bad = (name, why, fallback) => log(`[settings] ${name}=${JSON.stringify(clean(env[name], 80))} ${why}. Using ${fallback}.`);

  function integer(name, min, max, fallback) {
    if (!given(name)) return fallback;
    const n = Number(clean(env[name], 20));
    if (Number.isInteger(n) && n >= min && n <= max) return n;
    bad(name, `is not a whole number from ${min} to ${max}`, fallback);
    return fallback;
  }

  function choice(name, allowed, fallback) {
    if (!given(name)) return fallback;
    const value = clean(env[name], 40).toLowerCase();
    if (allowed.includes(value)) return value;
    bad(name, `is not one of ${allowed.join(', ')}`, fallback);
    return fallback;
  }

  // SPORTS: which sports the site shows and asks the data source for.
  let sports = DEFAULTS.sports;
  if (given('SPORTS')) {
    const asked = [...new Set(list(env.SPORTS))];
    const known = asked.filter((s) => Object.hasOwn(SPORTS, s));
    if (known.length < asked.length) {
      const unknown = asked.filter((s) => !Object.hasOwn(SPORTS, s)).join(', ');
      bad('SPORTS', `names sports this site does not know (${unknown}); the choices are ${Object.keys(SPORTS).join(', ')}`, known.length ? known.join(',') : DEFAULTS.sports.join(','));
    }
    if (known.length) sports = known;
  }

  // BOOKS: which sportsbooks to show, in this order. Empty = every book in the feed.
  let books = [];
  if (given('BOOKS')) {
    const asked = [...new Set(list(env.BOOKS))];
    books = asked.filter((b) => /^[a-z0-9_]{1,30}$/.test(b));
    if (books.length < asked.length) bad('BOOKS', 'has entries that are not book keys (letters, digits and _ only)', books.length ? books.join(',') : 'every book');
  }

  // TIMEZONE: an IANA name such as America/Chicago.
  let timeZone = DEFAULTS.timeZone;
  if (given('TIMEZONE')) {
    try {
      timeZone = new Intl.DateTimeFormat('en-US', { timeZone: clean(env.TIMEZONE, 60) }).resolvedOptions().timeZone;
    } catch {
      bad('TIMEZONE', 'is not a time zone name such as America/Chicago', DEFAULTS.timeZone);
    }
  }

  // LOOK: one of the finished designs (src/looks.js), or none: the plain site.
  let look = null;
  if (given('LOOK')) {
    const key = clean(env.LOOK, 40).toLowerCase();
    if (Object.hasOwn(LOOKS, key)) look = key;
    else bad('LOOK', `is not one of ${Object.keys(LOOKS).join(', ')}`, 'the plain look');
  }
  if (look && given('THEME')) log(`[settings] THEME is not used with a LOOK: ${LOOKS[look].label} has one theme of its own.`);

  // ACCENT: one hex colour, #rgb or #rrggbb.
  let accent = null;
  if (given('ACCENT')) {
    const hex = clean(env.ACCENT, 20).toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(hex)) accent = hex;
    else if (/^#[0-9a-f]{3}$/.test(hex)) accent = '#' + [...hex.slice(1)].map((c) => c + c).join('');
    else bad('ACCENT', 'is not a hex colour such as #0b6e4f', 'the default colour');
  }

  // Text settings longer than allowed are cut, and the log says so.
  function textSetting(name, max) {
    const value = clean(env[name], 4000);
    if (value.length > max) log(`[settings] ${name} is ${value.length} characters long. Using the first ${max}.`);
    return value.slice(0, max);
  }

  // BOOK_LINKS: {"draftkings":"https://..."}. Only https links are kept. A map with no
  // prototype, so a book a feed calls "constructor" or "__proto__" finds no link by accident.
  const bookLinks = Object.create(null);
  if (given('BOOK_LINKS')) {
    let parsed = null;
    try {
      parsed = JSON.parse(String(env.BOOK_LINKS));
    } catch {
      /* reported below */
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      log('[settings] BOOK_LINKS is not a JSON object such as {"draftkings":"https://example.com/dk"}. Using no links.');
    } else {
      for (const [key, value] of Object.entries(parsed)) {
        const book = String(key).trim().toLowerCase();
        const link = httpsUrl(value);
        if (/^[a-z0-9_]{1,30}$/.test(book) && link) bookLinks[book] = link;
        else log(`[settings] BOOK_LINKS: left out ${JSON.stringify(clean(key, 40))}: a link needs a book key and an https:// address.`);
      }
    }
  }

  // SITE_URL: where the site lives, for the sitemap and canonical links.
  let siteUrl = null;
  if (given('SITE_URL')) {
    siteUrl = webOrigin(env.SITE_URL);
    if (!siteUrl) bad('SITE_URL', 'is not an address such as https://example.com', 'the address each request arrives on');
  }

  // Where the data comes from: the Owls data service on this machine, which an Owlets server
  // runs when it has the Owls data add-on. This program holds no key and sends none.
  // OWLS_INSIGHT_BASE_URL exists for local development and the tests (a pretend data service on
  // another port), so only an address on this machine is accepted.
  const source = { baseUrl: DEFAULTS.dataServer, label: 'the Owls data service on this machine' };
  if (given('OWLS_INSIGHT_BASE_URL')) {
    const origin = localOrigin(env.OWLS_INSIGHT_BASE_URL);
    if (origin) source.baseUrl = origin;
    else bad('OWLS_INSIGHT_BASE_URL', 'is not an http address on this machine, such as http://127.0.0.1:7777', DEFAULTS.dataServer);
  }

  // CLIENT_IP_HEADER: only for a site behind a second proxy (see the README).
  let clientIpHeader = null;
  if (given('CLIENT_IP_HEADER')) {
    const name = clean(env.CLIENT_IP_HEADER, 60).toLowerCase();
    if (/^[a-z0-9-]{1,40}$/.test(name)) clientIpHeader = name;
    else bad('CLIENT_IP_HEADER', 'is not a header name', 'X-Forwarded-For');
  }

  // HOST: an IP address of this machine to listen on. A name is not accepted, so a typing
  // mistake cannot stop the site; an address the machine does not have still can (README).
  let host = DEFAULTS.host;
  if (given('HOST')) {
    const value = clean(env.HOST, 100);
    if (net.isIP(value)) host = value;
    else bad('HOST', 'is not an IP address such as 127.0.0.1', DEFAULTS.host);
  }

  const siteName = textSetting('SITE_NAME', 60) || DEFAULTS.siteName;
  return {
    port: integer('PORT', 1, 65535, DEFAULTS.port),
    host,
    siteName,
    sports,
    books,
    oddsFormat: choice('ODDS_FORMAT', ['american', 'decimal'], DEFAULTS.oddsFormat),
    timeZone,
    look,
    bigName: look ? fitName(siteName, LOOKS[look].wrapAt) : null, // worked out once: it is on every home page
    theme: look ? LOOKS[look].tone : choice('THEME', ['auto', 'light', 'dark'], DEFAULTS.theme),
    accent,
    bookLinks,
    footerNote: textSetting('FOOTER_NOTE', 300),
    siteUrl,
    oddsSeconds: integer('ODDS_SECONDS', 10, 3600, DEFAULTS.oddsSeconds),
    propsSeconds: integer('PROPS_SECONDS', 30, 3600, DEFAULTS.propsSeconds),
    props: choice('PLAYER_PROPS', ['on', 'off'], 'on') === 'on',
    ratePerMinute: integer('RATE_LIMIT_PER_MINUTE', 5, 6000, DEFAULTS.ratePerMinute),
    clientIpHeader,
    source,
    // Sign-ups and payments (src/members.js): off unless their settings are given.
    members: loadMembers(env, log),
  };
}

// An https:// address with no user name or password in it, or null.
function httpsUrl(value) {
  try {
    const url = new URL(String(value).trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// "https://example.com" from any http(s) address, or null.
function webOrigin(value) {
  try {
    const url = new URL(String(value).trim());
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

// An http address on this machine, or null. "localhost" becomes 127.0.0.1, so no name lookup
// is ever made for it.
function localOrigin(value) {
  try {
    const url = new URL(String(value).trim());
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
    return url.protocol === 'http:' && local && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

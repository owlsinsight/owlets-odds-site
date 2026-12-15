import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

// Loads settings and collects what was logged.
function load(env) {
  const logs = [];
  return { config: loadConfig(env, (line) => logs.push(line)), logs };
}

test('with nothing set, every default applies and nothing is logged', () => {
  const { config, logs } = load({});
  assert.deepEqual(logs, []);
  assert.equal(config.port, 3000);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.siteName, 'Odds board');
  assert.deepEqual(config.sports, ['nba', 'nfl', 'nhl', 'mlb']);
  assert.deepEqual(config.books, []);
  assert.equal(config.oddsFormat, 'american');
  assert.equal(config.timeZone, 'America/New_York');
  assert.equal(config.theme, 'auto');
  assert.equal(config.accent, null);
  assert.deepEqual({ ...config.bookLinks }, {});
  assert.equal(config.footerNote, '');
  assert.equal(config.siteUrl, null);
  assert.equal(config.oddsSeconds, 30);
  assert.equal(config.propsSeconds, 90);
  assert.equal(config.props, true);
  assert.deepEqual(config.source, { baseUrl: 'http://127.0.0.1:7777', label: 'the Owls data service on this machine' });
});

test('good values are taken', () => {
  const { config, logs } = load({
    PORT: '8080',
    SITE_NAME: '  Sharp Side  ',
    SPORTS: 'NBA, soccer,nba',
    BOOKS: 'DraftKings, fanduel',
    ODDS_FORMAT: 'Decimal',
    TIMEZONE: 'America/Chicago',
    THEME: 'dark',
    ACCENT: '#F60',
    BOOK_LINKS: '{"DraftKings":"https://example.com/dk?ref=1","fanduel":"https://example.com/fd"}',
    FOOTER_NOTE: 'Gamble responsibly.',
    SITE_URL: 'https://odds.example.com/some/page',
  });
  assert.deepEqual(logs, []);
  assert.equal(config.port, 8080);
  assert.equal(config.siteName, 'Sharp Side');
  assert.deepEqual(config.sports, ['nba', 'soccer']);
  assert.deepEqual(config.books, ['draftkings', 'fanduel']);
  assert.equal(config.oddsFormat, 'decimal');
  assert.equal(config.timeZone, 'America/Chicago');
  assert.equal(config.theme, 'dark');
  assert.equal(config.accent, '#ff6600');
  assert.deepEqual({ ...config.bookLinks }, { draftkings: 'https://example.com/dk?ref=1', fanduel: 'https://example.com/fd' });
  assert.equal(config.footerNote, 'Gamble responsibly.');
  assert.equal(config.siteUrl, 'https://odds.example.com');
  for (const host of ['0.0.0.0', '::', '192.168.1.20']) assert.equal(load({ HOST: host }).config.host, host);
  assert.equal(load({ PLAYER_PROPS: 'off' }).config.props, false);
});

test('each bad value falls back to its default with one log line that names it', () => {
  const cases = [
    [{ PORT: 'eighty' }, (c) => c.port === 3000, /PORT/],
    [{ PORT: '70000' }, (c) => c.port === 3000, /PORT/],
    [{ SPORTS: 'cricket,darts' }, (c) => c.sports.join() === 'nba,nfl,nhl,mlb', /SPORTS.*cricket, darts/],
    [{ SPORTS: 'nba,cricket' }, (c) => c.sports.join() === 'nba', /SPORTS.*cricket/],
    [{ BOOKS: 'fanduel,<script>' }, (c) => c.books.join() === 'fanduel', /BOOKS/],
    [{ ODDS_FORMAT: 'fractional' }, (c) => c.oddsFormat === 'american', /ODDS_FORMAT/],
    [{ TIMEZONE: 'Mars/Olympus' }, (c) => c.timeZone === 'America/New_York', /TIMEZONE/],
    [{ THEME: 'neon' }, (c) => c.theme === 'auto', /THEME/],
    [{ ACCENT: 'red' }, (c) => c.accent === null, /ACCENT/],
    [{ ACCENT: '#12345g' }, (c) => c.accent === null, /ACCENT/],
    [{ ACCENT: '#fff;}body{display:none' }, (c) => c.accent === null, /ACCENT/],
    [{ BOOK_LINKS: 'not json' }, (c) => Object.keys(c.bookLinks).length === 0, /BOOK_LINKS/],
    [{ BOOK_LINKS: '["https://example.com"]' }, (c) => Object.keys(c.bookLinks).length === 0, /BOOK_LINKS/],
    [{ SITE_URL: 'odds.example.com' }, (c) => c.siteUrl === null, /SITE_URL/],
    [{ SITE_URL: 'javascript:alert(1)' }, (c) => c.siteUrl === null, /SITE_URL/],
    [{ ODDS_SECONDS: '1' }, (c) => c.oddsSeconds === 30, /ODDS_SECONDS/],
    [{ PROPS_SECONDS: 'fast' }, (c) => c.propsSeconds === 90, /PROPS_SECONDS/],
    [{ RATE_LIMIT_PER_MINUTE: '0' }, (c) => c.ratePerMinute === 40, /RATE_LIMIT_PER_MINUTE/],
    [{ OWLS_INSIGHT_BASE_URL: 'ftp://example.com' }, (c) => c.source.baseUrl === 'http://127.0.0.1:7777', /OWLS_INSIGHT_BASE_URL/],
    [{ CLIENT_IP_HEADER: 'bad header' }, (c) => c.clientIpHeader === null, /CLIENT_IP_HEADER/],
    // a name, or anything not an IP address, would stop the site at start: never taken
    [{ HOST: 'not a host' }, (c) => c.host === '127.0.0.1', /HOST="not a host" is not an IP address/],
    [{ HOST: 'example.com' }, (c) => c.host === '127.0.0.1', /HOST/],
    [{ PLAYER_PROPS: 'maybe' }, (c) => c.props === true, /PLAYER_PROPS/],
  ];
  for (const [env, check, mention] of cases) {
    const { config, logs } = load(env);
    assert.ok(check(config), `fallback for ${JSON.stringify(env)}`);
    assert.equal(logs.length, 1, `one log line for ${JSON.stringify(env)}: ${JSON.stringify(logs)}`);
    assert.match(logs[0], mention);
    assert.match(logs[0], /^\[settings\] /);
  }
});

test('book links: only https addresses with a book key are kept', () => {
  const { config, logs } = load({
    BOOK_LINKS: JSON.stringify({
      draftkings: 'https://example.com/dk',
      fanduel: 'javascript:alert(1)',
      caesars: 'http://example.com/plain-http',
      betmgm: 'https://user:secret@example.com/',
      'bad key!': 'https://example.com/x',
      novig: 'data:text/html,<script>alert(1)</script>',
      pinnacle: 42,
    }),
  });
  assert.deepEqual({ ...config.bookLinks }, { draftkings: 'https://example.com/dk' });
  assert.equal(logs.length, 6);
});

test('settings are cut to size and stripped of control characters, and the log says what was cut', () => {
  const { config, logs } = load({ SITE_NAME: 'A\u0000B\nC' + 'x'.repeat(200), FOOTER_NOTE: 'y'.repeat(1000) });
  assert.equal(config.siteName.length, 60);
  assert.ok(config.siteName.startsWith('A B C'));
  assert.equal(config.footerNote.length, 300);
  assert.deepEqual(logs, ['[settings] SITE_NAME is 205 characters long. Using the first 60.', '[settings] FOOTER_NOTE is 1000 characters long. Using the first 300.']);
});

test('book links: a book called "__proto__" or "constructor" is a book like any other', () => {
  const { config, logs } = load({ BOOK_LINKS: '{"__proto__":"https://example.com/p","constructor":"https://example.com/c"}' });
  assert.deepEqual(logs, []);
  assert.equal(Object.getPrototypeOf(config.bookLinks), null);
  assert.deepEqual(Object.entries(config.bookLinks), [['__proto__', 'https://example.com/p'], ['constructor', 'https://example.com/c']]);
  assert.equal(load({}).config.bookLinks.constructor, undefined, 'no link that was never set');
});

test('data source: there is no key setting; a key in the environment changes nothing', () => {
  const key = 'k'.repeat(40);
  const { config, logs } = load({ OWLS_API_KEY: key, OWLS_INSIGHT_API_KEY: key });
  assert.deepEqual(config.source, { baseUrl: 'http://127.0.0.1:7777', label: 'the Owls data service on this machine' });
  assert.ok(!JSON.stringify(config).includes(key), 'the value is not kept anywhere');
  assert.deepEqual(logs, []);
});

test('data source: the address can be moved only to another port on this machine (development and tests)', () => {
  // what an Owlets server sets, and what a pretend data service on a laptop looks like
  for (const local of ['http://127.0.0.1:7777', 'http://127.0.0.1:9999', 'http://[::1]:7777']) {
    const { config, logs } = load({ OWLS_INSIGHT_BASE_URL: local });
    assert.equal(config.source.baseUrl, local);
    assert.deepEqual(logs, []);
  }
  // "localhost" is written as the address it means, so no name lookup is ever made for it
  assert.equal(load({ OWLS_INSIGHT_BASE_URL: 'http://localhost:8123' }).config.source.baseUrl, 'http://127.0.0.1:8123');
  // anywhere else is refused: the site reads the data service on its own server and nothing else
  const elsewhere = ['https://api.owlsinsight.com', 'http://api.owlsinsight.com', 'http://example.com:7777', 'http://10.0.0.5:7777', 'https://127.0.0.1:7777', 'http://user:secret@127.0.0.1:7777', 'http://127.0.0.1.example.com:7777', 'not an address'];
  for (const address of elsewhere) {
    const { config, logs } = load({ OWLS_INSIGHT_BASE_URL: address });
    assert.equal(config.source.baseUrl, 'http://127.0.0.1:7777', address);
    assert.equal(logs.length, 1, address);
    assert.match(logs[0], /^\[settings\] OWLS_INSIGHT_BASE_URL=.* is not an http address on this machine, such as http:\/\/127\.0\.0\.1:7777\. Using http:\/\/127\.0\.0\.1:7777\.$/);
  }
});

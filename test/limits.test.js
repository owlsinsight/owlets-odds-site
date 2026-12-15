// What keeps the site small and quiet under odd or hostile requests: the page cache, the
// request limit's idea of a visitor, the error page, the server's time limits, and the few
// answers that name the address the request came to.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startSite, text } from './helpers.js';
import { visitor } from '../src/site.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

// Calls the site's request handler directly, as if from `peer`, and returns { status, headers, body }.
function call(site, path, { peer = '127.0.0.1', headers = {}, method = 'GET' } = {}) {
  const handle = site.app.server.listeners('request')[0];
  return new Promise((resolve) => {
    const out = { status: 0, headers: {}, body: '' };
    const req = { method, url: path, headers: { host: 'odds.example', ...headers }, socket: { remoteAddress: peer } };
    const res = {
      headersSent: false,
      writeHead(status, head) {
        Object.assign(out, { status, headers: head });
        this.headersSent = true;
      },
      end(body) {
        out.body = body ? String(body) : '';
        resolve(out);
      },
    };
    handle(req, res);
  });
}

test('page cache: a page is drawn at most once a second, whatever the visitors send', async () => {
  const site = await startSite();
  try {
    const first = await site.page('/nba');
    site.app.poller.cache.nba.odds.data = { ...site.app.poller.cache.nba.odds.data, games: [] }; // the next draw would differ
    assert.equal(await site.page('/nba'), first, 'the same second: the drawn page');
    // parameters the page does not read are not part of the cache key
    assert.equal(await site.page('/nba?utm_source=x&a=1'), first);
    assert.equal(await site.page('/nba/'), first);
    site.clock.t += 1000;
    assert.notEqual(await site.page('/nba'), first, 'a second later it is drawn again');
    // the filters the page does read are each their own page
    const a = await site.page('/nba/props?q=harris');
    const b = await site.page('/nba/props?q=mitchell');
    assert.notEqual(a, b);
  } finally {
    await site.stop();
  }
});

test('page cache: at most 500 pages, and none older than a second once another page is drawn', async () => {
  const site = await startSite();
  try {
    for (let i = 0; i < 600; i++) await call(site, `/nba/props?q=player${i}`);
    assert.ok(site.app.site.pagesKept() <= 500, `${site.app.site.pagesKept()} pages kept`);
    assert.ok(site.app.site.pagesKept() >= 99);
    site.clock.t += 1000;
    await call(site, '/nba/props?q=someone');
    assert.equal(site.app.site.pagesKept(), 1);
  } finally {
    await site.stop();
  }
});

test('a page that fails to draw: a plain 500 sentence, the details only in the owner\'s log', async () => {
  const site = await startSite();
  try {
    site.app.poller.cache.nba.odds.data = {
      get games() {
        throw new Error('secret detail from inside');
      },
    };
    const response = await site.get('/nba');
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('x-frame-options'), 'DENY', 'the security headers on a 500 too');
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
    const body = await response.text();
    assert.equal(body, 'Something went wrong on this site. Please try again in a moment.\n');
    assert.ok(!body.includes('secret') && !body.includes(' at '));
    assert.match(site.logs.join('\n'), /\[site\] GET \/nba: Error: secret detail from inside\n\s+at /);
  } finally {
    await site.stop();
  }
});

test('addresses that cannot be read get a quiet 400, with nothing in the log', async () => {
  const site = await startSite();
  try {
    for (const path of ['//', '///', 'http://[']) {
      const before = site.logs.length;
      const answer = await call(site, path);
      assert.equal(answer.status, 400, path);
      assert.equal(answer.body, 'That address cannot be read.\n');
      assert.equal(answer.headers['X-Frame-Options'], 'DENY');
      assert.equal(site.logs.length, before, `${path}: no log line`);
    }
  } finally {
    await site.stop();
  }
});

test('the server closes slow and idle connections', async () => {
  const site = await startSite();
  try {
    assert.equal(site.app.server.headersTimeout, 10_000);
    assert.equal(site.app.server.requestTimeout, 15_000);
    assert.equal(site.app.server.keepAliveTimeout, 30_000);
  } finally {
    await site.stop();
  }
});

test('request limit: X-Forwarded-For is believed only from the proxy on this machine', async () => {
  const site = await startSite({ env: { RATE_LIMIT_PER_MINUTE: '5' } });
  try {
    // from outside: a made-up X-Forwarded-For on each request changes nothing
    const outside = [];
    for (let i = 0; i < 7; i++) outside.push((await call(site, '/nba', { peer: '203.0.113.9', headers: { 'x-forwarded-for': `198.51.100.${i}` } })).status);
    assert.deepEqual(outside, [200, 200, 200, 200, 200, 429, 429]);
    // through the local proxy: the address it saw last is the visitor
    const proxied = [];
    for (let i = 0; i < 7; i++) proxied.push((await call(site, '/nba', { peer: '127.0.0.1', headers: { 'x-forwarded-for': `6.6.6.6, 198.51.100.${i}` } })).status);
    assert.deepEqual(proxied, [200, 200, 200, 200, 200, 200, 200]);
    // and the first hop, which the visitor writes, is not
    const spoofed = [];
    for (let i = 0; i < 7; i++) spoofed.push((await call(site, '/nba', { peer: '::ffff:127.0.0.1', headers: { 'x-forwarded-for': `10.0.0.${i}, 192.0.2.77` } })).status);
    assert.deepEqual(spoofed, [200, 200, 200, 200, 200, 429, 429]);
  } finally {
    await site.stop();
  }
});

test('request limit: the addresses of one IPv6 network (/64) count as one visitor', async () => {
  assert.equal(visitor('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(visitor('2001:db8:1:2:ffff:ffff:ffff:ffff'), '2001:db8:1:2::/64');
  assert.equal(visitor('2001:0db8:0000:0002::9'), '2001:db8:0:2::/64');
  assert.equal(visitor('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(visitor('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.equal(visitor('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(visitor('203.0.113.5'), '203.0.113.5');
  assert.notEqual(visitor('2001:db8:1:2::1'), visitor('2001:db8:1:3::1'));
  const site = await startSite({ env: { RATE_LIMIT_PER_MINUTE: '5' } });
  try {
    const statuses = [];
    for (let i = 1; i <= 7; i++) statuses.push((await call(site, '/nba', { peer: `2001:db8:1:2::${i}` })).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
    assert.equal((await call(site, '/nba', { peer: '2001:db8:1:3::1' })).status, 200, 'the next network is another visitor');
  } finally {
    await site.stop();
  }
});

test('/healthz says how each feed is doing, and nothing about where the data comes from', async () => {
  const site = await startSite();
  try {
    const body = await (await site.get('/healthz')).text();
    assert.ok(!body.includes(site.source.url) && !body.includes('127.0.0.1') && !body.includes('source'), body);
    const health = JSON.parse(body);
    assert.deepEqual(Object.keys(health), ['ok', 'paused', 'sports']);
    assert.deepEqual(Object.keys(health.sports.nba.odds), ['state', 'ageSeconds', 'everySeconds', 'games', 'error']);
    assert.deepEqual(health.sports.nba.odds, { state: 'fresh', ageSeconds: 3, everySeconds: 30, games: 3, error: null });
  } finally {
    await site.stop();
  }
});

test('without SITE_URL, robots.txt and the sitemap name the address asked for, so no cache may keep them', async () => {
  const site = await startSite();
  try {
    for (const path of ['/robots.txt', '/sitemap.xml']) {
      const answer = await call(site, path, { headers: { host: 'evil.example' } });
      assert.equal(answer.headers['Cache-Control'], 'no-store', path);
      assert.match(answer.body, /http:\/\/evil\.example\//);
    }
  } finally {
    await site.stop();
  }
  const named = await startSite({ env: { SITE_URL: 'https://odds.example.com' } });
  try {
    for (const path of ['/robots.txt', '/sitemap.xml']) {
      const answer = await call(named, path, { headers: { host: 'evil.example' } });
      assert.equal(answer.headers['Cache-Control'], 'public, max-age=3600', path);
      assert.ok(!answer.body.includes('evil'));
    }
  } finally {
    await named.stop();
  }
});

test('HOST that is not an IP address: the site starts on the default instead of failing', async () => {
  const site = await startSite({ env: { HOST: 'not a host' } });
  try {
    assert.equal(site.app.config.host, '127.0.0.1');
    assert.match(site.logs.join('\n'), /\[settings\] HOST="not a host" is not an IP address such as 127\.0\.0\.1\. Using 127\.0\.0\.1\./);
    assert.ok(net.isIP(site.app.config.host));
    assert.match(text(await site.page('/nba')), /Updated/);
  } finally {
    await site.stop();
  }
});

test('a server error after the site is up is logged, and the site keeps running', async () => {
  const logs = [];
  const config = loadConfig({ SPORTS: 'nba', OWLS_INSIGHT_BASE_URL: 'http://127.0.0.1:47899' }, () => {});
  config.port = 0;
  const app = createApp({ config, log: (line) => logs.push(line) });
  await app.listen();
  try {
    assert.doesNotThrow(() => app.server.emit('error', new Error('EMFILE: too many open files')));
    assert.ok(logs.includes('[site] EMFILE: too many open files'));
    assert.ok(app.server.listening);
  } finally {
    app.server.closeAllConnections();
    await app.close();
  }
});

test('every refusal carries the security headers, and none may be kept by a cache: 405, 414', async () => {
  const site = await startSite();
  try {
    const refusals = [await call(site, '/nba', { method: 'POST' }), await call(site, '/nba?x=' + 'a'.repeat(2100))];
    assert.deepEqual(refusals.map((r) => r.status), [405, 414]);
    for (const answer of refusals) {
      assert.equal(answer.headers['X-Frame-Options'], 'DENY', answer.status);
      assert.equal(answer.headers['X-Content-Type-Options'], 'nosniff', answer.status);
      assert.match(answer.headers['Content-Security-Policy'], /frame-ancestors 'none'/);
      assert.equal(answer.headers['Cache-Control'], 'no-store', answer.status);
    }
  } finally {
    await site.stop();
  }
});

test('request limit: through the local proxy, the addresses of one IPv6 network still count as one visitor', async () => {
  const site = await startSite({ env: { RATE_LIMIT_PER_MINUTE: '5' } });
  try {
    const statuses = [];
    for (let i = 1; i <= 7; i++) statuses.push((await call(site, '/nba', { peer: '127.0.0.1', headers: { 'x-forwarded-for': `2001:db8:1:2::${i}` } })).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
  } finally {
    await site.stop();
  }
});

test('request limit: CLIENT_IP_HEADER is believed only from the proxy on this machine', async () => {
  const site = await startSite({ env: { RATE_LIMIT_PER_MINUTE: '5', CLIENT_IP_HEADER: 'cf-connecting-ip' } });
  try {
    const outside = [];
    for (let i = 0; i < 7; i++) outside.push((await call(site, '/nba', { peer: '203.0.113.9', headers: { 'cf-connecting-ip': `198.51.100.${i}` } })).status);
    assert.deepEqual(outside, [200, 200, 200, 200, 200, 429, 429]);
    const proxied = [];
    for (let i = 0; i < 7; i++) proxied.push((await call(site, '/nba', { peer: '127.0.0.1', headers: { 'cf-connecting-ip': `198.51.100.${i}`, 'x-forwarded-for': '192.0.2.1' } })).status);
    assert.deepEqual(proxied, [200, 200, 200, 200, 200, 200, 200]);
  } finally {
    await site.stop();
  }
});

test('robots.txt and the sitemap take the Host header only when it is a plain host name', async () => {
  const site = await startSite();
  try {
    for (const host of ['evil.example/"><x>', 'a b', 'evil.example:80:80', 'x'.repeat(300)]) {
      for (const path of ['/robots.txt', '/sitemap.xml']) {
        const answer = await call(site, path, { headers: { host } });
        assert.match(answer.body, /http:\/\/localhost:\d+\//, `${host} ${path}`);
        assert.ok(!answer.body.includes('evil') && !answer.body.includes('xxxx'));
      }
    }
  } finally {
    await site.stop();
  }
});

test('the sitemap is valid XML whatever SITE_URL holds', async () => {
  const site = await startSite({ env: { SITE_URL: "https://a&b'c.example" } });
  try {
    const answer = await call(site, '/sitemap.xml');
    assert.match(answer.body, /<loc>https:\/\/a&amp;b&#39;c\.example\/<\/loc>/);
    assert.ok(!/&(?!amp;|#39;)/.test(answer.body));
  } finally {
    await site.stop();
  }
});

test('HSTS only when the server\'s own proxy says the visitor came over https', async () => {
  const site = await startSite();
  try {
    const hsts = async (peer, headers) => (await call(site, '/nba', { peer, headers })).headers['Strict-Transport-Security'];
    assert.equal(await hsts('127.0.0.1', { 'x-forwarded-proto': 'https' }), 'max-age=31536000');
    assert.equal(await hsts('::1', { 'x-forwarded-proto': 'https' }), 'max-age=31536000');
    assert.equal(await hsts('127.0.0.1', {}), undefined, 'plain http through the proxy');
    assert.equal(await hsts('127.0.0.1', { 'x-forwarded-proto': 'http' }), undefined);
    // the server's proxy sends the one scheme: a list, or anything else that only contains "https", is not it
    for (const value of ['http, https', 'https, http', 'httpsx', ' https']) assert.equal(await hsts('127.0.0.1', { 'x-forwarded-proto': value }), undefined, value);
    assert.equal(await hsts('203.0.113.9', { 'x-forwarded-proto': 'https' }), undefined, 'a visitor cannot ask for it');
  } finally {
    await site.stop();
  }
});

test('gzip only when the browser accepts it: "gzip;q=0" means not', async () => {
  const site = await startSite();
  try {
    const encoding = async (accept) => (await call(site, '/nba', { headers: { 'accept-encoding': accept } })).headers['Content-Encoding'];
    assert.equal(await encoding('gzip'), 'gzip');
    assert.equal(await encoding('br, gzip;q=0.5'), 'gzip');
    assert.equal(await encoding('gzip;q=0'), undefined);
    assert.equal(await encoding('gzip; q=0.000, identity'), undefined);
    assert.equal(await encoding('identity'), undefined);
    assert.equal(await encoding('x-gzipped'), undefined);
  } finally {
    await site.stop();
  }
});

test('page cache: the player search is kept as the page reads it, folded and cut to 40 characters', async () => {
  const site = await startSite();
  try {
    const first = await site.page('/nba/props?q=Harris');
    for (const q of ['HARRIS', 'harris!!', ' Harris ', 'Hárris'.normalize('NFD')]) assert.equal(await site.page(`/nba/props?q=${encodeURIComponent(q)}`), first, q);
    const long = 'a'.repeat(40);
    await site.page(`/nba/props?q=${long}b`);
    await site.page(`/nba/props?q=${long}c`);
    await site.page('/nba/props?game=Not%20a%20slug');
    await site.page('/nba/props?category=..%2F..');
    assert.equal(site.app.site.pagesKept(), 3, 'harris, the 40 a\'s, and the page with no filter');
  } finally {
    await site.stop();
  }
});

test('an address of 2,000 slashes is cheap: the trailing slashes go in linear time', async () => {
  const site = await startSite();
  try {
    const path = '/a' + '/'.repeat(1990) + 'x';
    assert.equal((await call(site, path)).status, 404);
    const start = process.hrtime.bigint();
    for (let i = 0; i < 300; i++) await call(site, path);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 150, `300 requests took ${ms.toFixed(0)} ms`);
    assert.equal((await call(site, '/nba' + '/'.repeat(1990))).status, 200, 'a real page with trailing slashes still answers');
  } finally {
    await site.stop();
  }
});

// Shared by the tests: a pretend data source on a local port, and a site started against it.

import http from 'node:http';
import fs from 'node:fs';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

// The fixtures are real answers recorded on 2026-12-15 at about 04:57 UTC, cut down to a few
// games, books and players. Tests run with the clock set just after that.
export const RECORDED_AT = Date.parse('2026-12-15T04:57:30Z');
export const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

export const REFUSAL = { status: 403, body: { error: 'Upgrade required', message: 'Player props require a Rookie or MVP subscription.', upgradeUrl: 'https://owlsinsight.com/pricing', currentTier: 'bench', requiredTier: 'rookie' } };
export const NO_DATA = { status: 503, body: { error: 'no_owls_data', message: 'No Owls data on this server. The data add-on is chosen when you order a server at owlets.app.' } };

// What the pretend source answers by default: the recorded NBA and NHL boards, an empty MLB.
export const recorded = () => ({
  '/api/v1/nba/odds': { body: fixture('nba-odds') },
  '/api/v1/nba/props': { body: fixture('nba-props') },
  '/api/v1/nhl/odds': { body: { success: true, data: {}, meta: { sport: 'nhl', timestamp: '2026-12-15T04:57:00.000Z' } } },
  '/api/v1/nhl/props': { body: fixture('nhl-props') },
  '/api/v1/mlb/odds': { body: fixture('mlb-odds') },
  '/api/v1/mlb/props': { body: fixture('mlb-props') },
  '/api/v1/soccer/odds': { body: fixture('soccer-odds') },
  '/api/v1/soccer/props': { body: { success: true, data: [], meta: { sport: 'soccer', timestamp: '2026-12-15T04:57:07.000Z' } } },
});

// The recordings as `npm run demo` serves them `elapsed` ms after it started: the feed's own
// times (when each price was confirmed, when the answer was made) move on with the demo's clock,
// so the sample prices stay current; the games' start times do not move.
const MOVED = new Set(['timestamp', 'last_update', 'lastUpdate', 'last_odds_change']);
export function demoRoutes(elapsed) {
  const move = (value) => {
    if (Array.isArray(value)) return value.map(move);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, MOVED.has(key) && typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v) + elapsed).toISOString() : move(v)]));
  };
  return Object.fromEntries(Object.entries(recorded()).map(([path, answer]) => [path, { ...answer, body: move(answer.body) }]));
}

// Listens on 127.0.0.1, on a free port from 47800 to 47899 (the range kept for pretend data
// sources, so one left running is easy to find). Resolves with the port.
export async function listenLocal(server) {
  const first = Math.floor(Math.random() * 100);
  for (let i = 0; i < 100; i++) {
    const port = 47800 + ((first + i) % 100);
    const error = await new Promise((resolve) => {
      server.once('error', resolve);
      server.listen(port, '127.0.0.1', () => (server.off('error', resolve), resolve(null)));
    });
    if (!error) return port;
    if (error.code !== 'EADDRINUSE') throw error;
  }
  throw new Error('no free port from 47800 to 47899');
}

// routes: { '/api/v1/nba/odds': { status, body, headers } }. `calls` records every request it got.
export async function fakeSource(routes = recorded()) {
  const source = { routes, calls: [], url: '', close: null };
  const server = http.createServer((req, res) => {
    source.calls.push({ path: req.url, headers: req.headers });
    const answer = source.routes[req.url] ?? { status: 404, body: { success: false, error: 'Not found' } };
    // No Date header unless the route gives one: node's own would read this machine's clock, not the
    // test's clock (the site reads the Date as the data source's clock, see sentAt).
    res.sendDate = false;
    res.writeHead(answer.status ?? 200, { 'content-type': 'application/json', ...(answer.headers ?? {}) });
    res.end(typeof answer.body === 'string' || Buffer.isBuffer(answer.body) ? answer.body : JSON.stringify(answer.body));
  });
  source.url = `http://127.0.0.1:${await listenLocal(server)}`;
  source.close = () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)));
  return source;
}

// Starts the site against a pretend source, with a clock the test controls.
//   env     the builder's settings
//   routes  what the source answers (default: the recordings)
//   load    false = do not fetch anything yet (the site has "just started")
// Returns { get(path, headers), page(path) -> html, clock, poll(), source, app, logs, stop() }.
export async function startSite({ env = {}, routes, load = true, source = null, fetchImpl } = {}) {
  const logs = [];
  const log = (line) => logs.push(line);
  const src = source ?? (await fakeSource(routes));
  const config = loadConfig({ SPORTS: 'nba,nhl,mlb', RATE_LIMIT_PER_MINUTE: '6000', OWLS_INSIGHT_BASE_URL: src.url, ...env }, log);
  config.port = 0;
  const clock = { t: RECORDED_AT };
  // gate: Infinity lets every due request run at once on the stopped clock; the poller's own
  // tests check how requests are spaced.
  const app = createApp({ config, now: () => clock.t, log, gate: Infinity, fetchImpl });
  // Runs every request that is due at the current time, one after the other, as the timer would.
  const poll = async () => {
    while (await app.poller.tick());
  };
  if (load) await poll();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const get = (path, headers = {}, options = {}) => fetch(base + path, { headers, redirect: 'manual', ...options });
  const page = async (path) => {
    const response = await get(path);
    return response.text();
  };
  const stop = async () => {
    app.server.closeAllConnections();
    await app.close();
    if (!source) await src.close();
  };
  return { get, page, clock, poll, source: src, app, logs, base, stop };
}

// The visible text of a piece of HTML, with single spaces.
export const text = (html) =>
  html
    .replace(/<span class="sr">.*?<\/span>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/ ([,.])/g, '$1')
    .trim();

// The text of one game's block on the odds board.
export function gameBlock(html, slug) {
  const start = html.indexOf(`id="g-${slug}"`);
  if (start < 0) return null;
  return text(html.slice(html.lastIndexOf('<tbody', start), html.indexOf('</tbody>', start)));
}

// One row of a comparison table, found by its row heading (a book or a line).
export function tableRows(html) {
  return [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map((m) => m[1]);
}

// A deep copy of a fixture, to change before serving it.
export const copy = (value) => JSON.parse(JSON.stringify(value));

// The same answers as if fetched `ms` later: every time in them moved on by `ms`.
export function later(routes, ms) {
  const move = (value) => (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value) ? new Date(Date.parse(value) + ms).toISOString() : value);
  return Object.fromEntries(Object.entries(routes).map(([path, answer]) => [path, { ...answer, body: JSON.parse(JSON.stringify(answer.body), (key, value) => move(value)) }]));
}

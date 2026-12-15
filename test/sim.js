// Simulations on a pretend clock: the real poller against a pretend data source that counts
// and enforces a data plan's request allowance the way the Owls API does
// (nba-odds-app lib/middleware/rate-limit-express.ts and lib/redis/hot-path.ts):
//   - every answer carries X-RateLimit-Remaining-Month / -Reset-Month / -Remaining-Minute,
//     refusals included; "unlimited" on a plan without a monthly limit;
//   - the minute is checked first: over it, 429 with Retry-After and limit "per-minute", and
//     the month is not charged;
//   - then the month: the request that reaches the limit is answered, the next is refused
//     with 429, limit "per-month", no Retry-After, and is not charged;
//   - player props on a plan without them: 403 with requiredTier, no headers, nothing charged;
//   - a sport in `empty` (out of season) answers its odds with no games, charged, and (as the
//     API does today, routes/odds.ts) WITHOUT the headers unless `emptyHeaders`; its props
//     answer has no games and carries the headers;
//   - `collide(t, path)`: another request on the key in flight: 429 CONCURRENCY_LIMIT, charged,
//     no headers; `fail(t, path)`: a 500, charged (the API charges before it fails), no headers.

import { createPoller } from '../src/poller.js';
import { loadConfig } from '../src/config.js';
import { freshness } from '../src/pages/parts.js';

export const PLANS = {
  bench: { name: 'Bench', month: 10_000, minute: 20, props: false },
  rookie: { name: 'Rookie', month: 75_000, minute: 120, props: true },
  mvp: { name: 'MVP', month: 300_000, minute: 400, props: true },
  hof: { name: 'Hall of Fame', month: Infinity, minute: 1000, props: true },
};
export const DAY = 86_400_000;
export const MONTH = 30 * DAY;
export const T0 = Date.parse('2027-01-01T00:00:00Z');
const TICK = 250;

// One small game, current at time t: the poller's work does not depend on the size of the board.
function body(path, t) {
  const at = new Date(t).toISOString();
  const start = new Date(t + 6 * 3600_000).toISOString();
  if (path.endsWith('/odds')) {
    const event = { eventId: 'x:Away@Home-1', home_team: 'Home', away_team: 'Away', commence_time: start, bookmakers: [{ key: 'novig', title: 'Novig', last_update: at, markets: [{ key: 'h2h', outcomes: [{ name: 'Home', price: -110 }, { name: 'Away', price: 100 }] }] }] };
    return { success: true, data: { novig: [event] }, meta: { timestamp: at, freshness: { ageSeconds: 0, stale: false } } };
  }
  const prop = { playerName: 'A Player', category: 'points', line: 20.5, overPrice: -110, underPrice: -110, lastUpdate: at, marketStructure: 'over_under' };
  return { success: true, data: [{ gameId: 'x:Away@Home-1', homeTeam: 'Home', awayTeam: 'Away', commenceTime: start, books: [{ key: 'novig', title: 'Novig', props: [prop] }] }], meta: { timestamp: at } };
}

// The pretend source. `left`/`resetAt`: where the month stands at the start. `other(t)`: how
// many requests another program on the same key has sent by time t. `delay(t)`: answer time (ms).
// `months`: what each month that ended had used. `dated`: every answer carries an HTTP Date by
// the source's clock, as the API's do (the site reads it as the source's clock, see sentAt).
export function planSource({ plan, clock, left = plan.month, resetAt = T0 + MONTH, other = () => 0, delay = () => 0, empty = [], emptyHeaders = false, collide = () => false, fail = () => false, dated = false }) {
  const source = { used: plan.month - left, spent: 0, refusedMonth: 0, refusedMinute: 0, calls: [], pending: [], resetAt, otherSent: 0, otherRefused: 0, otherRefusedBefore: [], months: [] };
  let minute = { start: -Infinity, count: 0 };
  let otherSeen = 0;

  function answer(path) {
    const t = clock.t;
    while (t >= source.resetAt) {
      source.months.push(source.used);
      source.resetAt += MONTH;
      source.used = 0;
    }
    const others = other(t) - otherSeen; // the other program's requests since the last answer
    otherSeen += others;
    const room = plan.month - source.used;
    const took = Math.max(0, Math.min(others, room));
    source.used += took;
    source.otherSent += others;
    // The other program's requests the allowance had no room for were refused (seen here, at the
    // next answer to the site): how many, and how long before the reset.
    if (others > took) {
      source.otherRefused += others - took;
      source.otherRefusedBefore.push(source.resetAt - t);
    }
    if (path.endsWith('/props') && !plan.props) return { status: 403, json: { error: 'Upgrade required', requiredTier: 'rookie' }, retryAfter: null, headers: {} };
    if (t - minute.start >= 60_000) minute = { start: t, count: 0 };
    minute.count += 1;
    const headers = (remaining) => ({
      'x-ratelimit-remaining-month': plan.month === Infinity ? 'unlimited' : String(remaining),
      'x-ratelimit-reset-month': plan.month === Infinity ? 'unlimited' : new Date(source.resetAt).toISOString(),
      'x-ratelimit-remaining-minute': String(Math.max(0, plan.minute - minute.count)),
    });
    if (minute.count > plan.minute) {
      source.refusedMinute += 1;
      const wait = Math.max(1, Math.ceil((minute.start + 60_000 - t) / 1000));
      return { status: 429, json: { error: 'Rate limit exceeded', limit: 'per-minute' }, retryAfter: wait, headers: headers(plan.month - source.used) };
    }
    if (source.used + 1 > plan.month) {
      source.refusedMonth += 1;
      return { status: 429, json: { error: 'Rate limit exceeded', limit: 'per-month', resetAt: new Date(source.resetAt).toISOString() }, retryAfter: null, headers: headers(0) };
    }
    source.used += 1;
    source.spent += 1;
    if (collide(t, path)) return { status: 429, json: { error: 'Concurrent request limit exceeded', code: 'CONCURRENCY_LIMIT', retryAfterSeconds: 1, limit: 1, current: 1 }, retryAfter: 1, headers: {} };
    if (fail(t, path)) return { status: 500, json: { error: 'Internal server error' }, retryAfter: null, headers: {} };
    const sport = path.split('/')[3];
    if (empty.includes(sport)) {
      const odds = path.endsWith('/odds');
      const json = { success: true, data: odds ? {} : [], meta: { sport, timestamp: new Date(t).toISOString() } };
      return { status: 200, json, retryAfter: null, headers: odds && !emptyHeaders ? {} : headers(plan.month - source.used) };
    }
    return { status: 200, json: body(path, t), retryAfter: null, headers: headers(plan.month - source.used) };
  }

  const sent = (path) => {
    const a = answer(path);
    return dated ? { ...a, headers: { ...a.headers, date: new Date(clock.t).toUTCString() } } : a;
  };
  source.get = (path) => {
    const at = clock.t;
    const wait = delay(at);
    source.calls.push({ path, at });
    if (!wait) return Promise.resolve({ reason: null, ...sent(path) });
    return new Promise((resolve) => source.pending.push({ at: at + wait, resolve: () => resolve({ reason: null, ...sent(path) }) }));
  };
  return source;
}

// Runs the real poller from `from` to `to` on the pretend clock, jumping from one request (or
// answer) to the next on the 250 ms grid of the poller's timer. Before each step it checks
// every board: `falseNotices` counts boards that would say "not updating" while the source
// answers every request. `skew`: how far the server's clock is ahead of the source's (ms).
// `maxStep`: the longest jump. nextAt() is worked out at the pace of the moment, and the pace
// a nearly spent allowance allows rises as its reset nears, so a long jump can pass the moment
// the timer would have sent the last request or two of a month.
export async function run({ env, source, clock, from, to, poller = null, log = () => {}, skew = 0, maxStep = Infinity }) {
  clock.t = from;
  const config = loadConfig({ ...env }, () => {});
  poller ??= createPoller({ config, get: source.get, now: () => clock.t + skew, log });
  const stats = { falseNotices: 0, checks: 0, poller, config };
  const check = () => {
    for (const sport of config.sports) {
      for (const kind of config.props ? ['odds', 'props'] : ['odds']) {
        const entry = poller.cache[sport][kind];
        if (!entry.at || entry.refused || entry.paused) continue;
        stats.checks += 1;
        if (freshness(entry, clock.t + skew).state !== 'fresh') stats.falseNotices += 1;
      }
    }
  };
  for (;;) {
    const answerAt = source.pending.reduce((min, p) => Math.min(min, p.at), Infinity);
    const at = Math.min(Math.max(poller.nextAt() - skew, clock.t), answerAt, clock.t + maxStep);
    if (!(at < to)) break;
    clock.t = Math.max(clock.t, Math.ceil(at / TICK) * TICK);
    if (answerAt <= clock.t) {
      for (const p of source.pending.filter((q) => q.at <= clock.t)) {
        source.pending.splice(source.pending.indexOf(p), 1);
        p.resolve();
      }
      await new Promise((resolve) => setImmediate(resolve)); // the poller takes the answer
    }
    check();
    const started = poller.tick();
    if (source.pending.length) await new Promise((resolve) => setImmediate(resolve));
    else if (!(await started)) clock.t += TICK;
  }
  clock.t = to;
  return stats;
}

// The most requests in any `width` ms.
export function busiest(calls, width) {
  let most = 0;
  for (let i = 0, j = 0; i < calls.length; i++) {
    while (calls[i].at - calls[j].at >= width) j++;
    most = Math.max(most, i - j + 1);
  }
  return most;
}

// Seconds between two refreshes of one sport's odds (or props): the time span over the requests.
export function interval(calls, path, from, to) {
  const n = calls.filter((c) => c.path === path && c.at >= from && c.at < to).length;
  return n ? (to - from) / n / 1000 : Infinity;
}

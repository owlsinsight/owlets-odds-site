import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPoller, MONTH_USED } from '../src/poller.js';
import { readAllowance, allowedRate, othersSpend, every, OTHERS_MOST } from '../src/pace.js';
import { freshness } from '../src/pages/parts.js';
import { loadConfig } from '../src/config.js';
import { fixture, REFUSAL, NO_DATA } from './helpers.js';
import { PLANS, planSource, run as simulate, busiest, T0, DAY, MONTH } from './sim.js';

// A poller with a pretend clock and a pretend data source. `answer(path, t)` decides what
// the source says; every request is recorded with the time it was made.
function setup(env, answer) {
  const logs = [];
  const clock = { t: 1_000_000 };
  const requests = [];
  const config = loadConfig(env, (line) => logs.push(line));
  const get = async (path) => {
    requests.push({ path, at: clock.t });
    return { status: 0, json: null, retryAfter: null, reason: null, headers: {}, ...answer(path, clock.t) };
  };
  const poller = createPoller({ config, get, now: () => clock.t, log: (line) => logs.push(line) });
  // Lets `ms` of pretend time pass, calling the poller every 250 ms as its timer does.
  const run = async (ms) => {
    for (const end = clock.t + ms; clock.t < end; clock.t += 250) await poller.tick();
  };
  return { poller, clock, requests, logs, run, config };
}

const ok = (path) => ({ status: 200, json: path.endsWith('/odds') ? fixture('nba-odds') : fixture('nba-props') });
const perMinute = (requests, from, minutes) => requests.filter((r) => r.at >= from && r.at < from + minutes * 60_000).length / minutes;
const gaps = (requests) => requests.slice(1).map((r, i) => r.at - requests[i].at);
const EIGHT = 'nba,ncaab,nfl,nhl,ncaaf,mlb,soccer,tennis';
// What the API sends with every answer: what is left of the month and when it starts again.
const allowance = (left, resetAt) => ({ 'x-ratelimit-remaining-month': String(left), 'x-ratelimit-reset-month': new Date(resetAt).toISOString(), 'x-ratelimit-remaining-minute': '19' });

test('the allowance is read from the headers the API sends, refusals included', () => {
  assert.deepEqual(readAllowance(allowance(9000, T0), T0 - DAY), { left: 9000, resetAt: T0 });
  assert.deepEqual(readAllowance({ 'x-ratelimit-remaining-month': 'unlimited', 'x-ratelimit-reset-month': 'unlimited' }, T0), { left: Infinity, resetAt: Infinity });
  for (const bad of [{}, { 'x-ratelimit-remaining-month': '-1', 'x-ratelimit-reset-month': new Date(T0).toISOString() }, { 'x-ratelimit-remaining-month': '12', 'x-ratelimit-reset-month': 'soon' }, { 'x-ratelimit-remaining-month': '1e9', 'x-ratelimit-reset-month': new Date(T0).toISOString() }]) {
    assert.equal(readAllowance(bad, T0 - DAY), null, JSON.stringify(bad));
  }
  // 9,000 left with 3 days to go: a tenth and the last request kept back
  assert.ok(Math.abs(allowedRate({ left: 9000, resetAt: T0 + 3 * DAY }, T0) * DAY - 2699.67) < 0.01);
  assert.equal(allowedRate({ left: 1, resetAt: T0 + DAY }, T0), 0);
  assert.equal(allowedRate({ left: 5, resetAt: T0 }, T0 + 1), Infinity, 'a month that has ended limits nothing');
  assert.deepEqual([29_000, 30_000, 119_000, 120_000, 179 * 60_000, 3 * 3600_000, 50 * 3600_000].map(every), ['about every 29 seconds', 'about every 30 seconds', 'about every 119 seconds', 'about every 2 minutes', 'about every 3 hours', 'about every 3 hours', 'about every 2 days']);
});

test('one request at a time: the timer fires every 250 ms, and nothing leaves while an answer is out', async () => {
  const clock = { t: 1_000_000 };
  const pending = [];
  let out = 0;
  let most = 0;
  const get = (path) => {
    most = Math.max(most, ++out);
    return new Promise((resolve) => pending.push({ at: clock.t + 14_000, resolve: () => ((out -= 1), resolve(ok(path))) }));
  };
  const poller = createPoller({ config: loadConfig({ SPORTS: EIGHT }, () => {}), get, now: () => clock.t, log: () => {} });
  const starts = [];
  for (let i = 0; i < 4 * 60 * 5; i++) {
    clock.t += 250;
    for (const p of pending.filter((q) => q.at <= clock.t)) {
      pending.splice(pending.indexOf(p), 1);
      p.resolve();
    }
    await new Promise((resolve) => setImmediate(resolve));
    const before = out;
    poller.tick(); // as the timer calls it: not awaited
    if (out > before) starts.push(clock.t);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(most, 1, 'never two requests out at once');
  assert.ok(starts.length >= 20, `${starts.length} requests in 5 minutes of 14-second answers`);
  assert.ok(Math.min(...starts.slice(1).map((t, i) => t - starts[i])) >= 14_000);
});

test('no headers, or a plan without a monthly limit: the settings set the pace, and the requests are spread out', async () => {
  for (const plan of [null, PLANS.hof]) {
    const clock = { t: T0 };
    const source = plan ? planSource({ plan, clock }) : planSource({ plan: PLANS.hof, clock });
    if (!plan) {
      const get = source.get;
      source.get = async (path) => ({ ...(await get(path)), headers: {} }); // an answer that says nothing about the month
    }
    await simulate({ env: { SPORTS: 'nba,nfl,nhl,mlb' }, source, clock, from: T0, to: T0 + 30 * 60_000 });
    const calls = source.calls.filter((c) => c.at >= T0 + 5 * 60_000);
    // 4 sports x (2 odds + 2/3 props) a minute = 10.67
    assert.ok(Math.abs(perMinute(calls, T0 + 5 * 60_000, 25) - 10.67) < 0.1, `requests a minute: ${perMinute(calls, T0 + 5 * 60_000, 25)}`);
    // every sport keeps its own beat: odds every 30 s, props every 90 s
    for (const [path, ms] of [['/api/v1/nba/odds', 30_000], ['/api/v1/mlb/props', 90_000]]) {
      const mine = calls.filter((c) => c.path === path);
      assert.ok(Math.abs((mine.at(-1).at - mine[0].at) / (mine.length - 1) - ms) < 300, path);
    }
    // never two requests closer than 0.8 times the average spacing (5.6 s here), from the first round on
    assert.ok(Math.min(...gaps(source.calls)) >= 0.8 * (60_000 / 10.67) - 250, `smallest gap ${Math.min(...gaps(source.calls))} ms`);
  }
});

test('the start line states the fastest pace; the first answer states the pace the allowance sets', async () => {
  const s = setup({ SPORTS: 'nba,nfl' }, (path, t) => ({ ...ok(path), headers: allowance(9000, t + 3 * DAY) }));
  s.poller.start();
  s.poller.stop();
  assert.match(s.logs[0], /^\[poller\] 2 sports \(nba, nfl\) from the Owls data service on this machine: at the fastest, odds every 30 s and player props every 90 s = 5\.3 requests a minute\. Slower when the data plan's monthly allowance needs it\.$/);
  await s.run(1000);
  // 9,000 left for 3 days: (0.9 x 9,000 - 1) / 3 = 2,700 a day, where the settings want 7,680
  assert.match(s.logs.join('\n'), /\[poller\] 9,000 requests left in the data plan's monthly allowance until \S+ \S+ UTC\. To make them last: each sport's odds about every 85 seconds and player props about every 4 minutes\./);
  const off = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, ok);
  off.poller.start();
  off.poller.stop();
  assert.match(off.logs[0], /odds every 30 s \(player props off\) = 2\.0 requests a minute\./);
  await off.run(10 * 60_000);
  assert.ok(off.requests.every((r) => r.path === '/api/v1/nba/odds'), 'no props requests when player props are off');
});

test('the pace follows the allowance after every answer: another program, a new plan, the next month', async () => {
  const clock = { t: T0 };
  // Bench, one sport, 6,000 left for 4 days. Day 2: another program on the key sends 3,000
  // requests. Day 3: the plan goes up to Rookie (75,000 a month). Day 5: a new month.
  const plan = { ...PLANS.bench };
  const source = planSource({ plan, clock, left: 6000, resetAt: T0 + 4 * DAY, other: (t) => (t > T0 + DAY ? Math.min(3000, Math.floor((t - T0 - DAY) / 28_800)) : 0) });
  const env = { SPORTS: 'nba', PLAYER_PROPS: 'off' };
  const day = (n) => source.calls.filter((c) => c.at >= T0 + n * DAY && c.at < T0 + (n + 1) * DAY).length;
  const { poller } = await simulate({ env, source, clock, from: T0, to: T0 + 2 * DAY });
  // day 1: about (0.9 x 6,000) / 4 days
  assert.ok(Math.abs(day(0) - 1350) < 40, `day 1: ${day(0)}`);
  // day 2: what the other program spends is no longer there to spend
  assert.ok(day(1) < 0.8 * day(0), `day 2: ${day(1)}`);
  plan.month = 75_000;
  await simulate({ env, source, clock, from: T0 + 2 * DAY, to: T0 + 6 * DAY, poller });
  // the first answer after the change tells the site: then the pace in the settings, odds every 30 s
  const after = source.calls.filter((c) => c.at >= T0 + 2 * DAY + 4 * 3600_000 && c.at < T0 + 3 * DAY).length;
  assert.equal(after, 20 * 120, 'with room to spare');
  // the next month: 75,000 for 30 days is (0.9 x 75,000) / 30 = 2,250 a day, under the 2,880 the settings want
  assert.ok(Math.abs(day(5) - 2250) < 30, `the next month: ${day(5)} a day`);
  assert.equal(source.refusedMonth + source.refusedMinute, 0);
});

test('an answer from the data service\'s 2-second cache spends nothing, and its older count is not believed', async () => {
  let left = 5000;
  let cached = false;
  const resetAt = 1_000_000 + 10 * DAY;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => {
    const headers = cached ? { ...allowance(9000, resetAt), 'x-owlet-cache': 'hit' } : { ...allowance((left -= 1), resetAt), 'x-owlet-cache': 'miss' };
    return { ...ok(path), headers };
  });
  await s.run(1000);
  const first = s.poller.cache.nba.odds.every;
  cached = true; // from now on the cache replays an answer with 9,000 left, from before a busy minute elsewhere
  await s.run(3 * 3600_000);
  assert.ok(s.requests.length > 40);
  // the pace still follows the 4,999 left (it is a little quicker only because 3 hours went by)
  assert.ok(s.poller.cache.nba.odds.every > 0.97 * first, `${s.poller.cache.nba.odds.every} against ${first}`);
  assert.equal(left, 4999, 'nothing spent since the first answer');
  assert.deepEqual(s.poller.counts(), { spent: 1, charged: 1 }, 'and the site counts none of the cached answers as its own');
});

test('the monthly allowance used up: one line for the owner, a reason in /healthz, one request every 15 minutes, back when it is', async () => {
  let refused = true;
  const resetAt = 1_000_000 + 2 * DAY;
  const s = setup({ SPORTS: 'nba,nfl', PLAYER_PROPS: 'off' }, (path) =>
    refused
      ? { status: 429, json: { error: 'Rate limit exceeded', limit: 'per-month', resetAt: new Date(resetAt).toISOString() }, retryAfter: null, headers: allowance(0, resetAt) }
      : { ...ok(path), headers: allowance(70_000, resetAt + 30 * DAY) },
  );
  await s.run(60 * 60_000);
  assert.equal(s.requests.length, 4, 'one at once, then one every 15 minutes');
  assert.deepEqual(gaps(s.requests), [900_000, 900_000, 900_000]);
  assert.equal(s.poller.paused(), MONTH_USED);
  for (const sport of ['nba', 'nfl']) assert.equal(s.poller.cache[sport].odds.paused, MONTH_USED);
  const lines = s.logs.filter((line) => line.includes('used up'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\[poller\] The data plan's monthly request allowance is used up \(this site sent 1 request since it started\)\. It starts again at \d{4}-\d\d-\d\d \d\d:\d\d UTC\. Until then the pages say prices are paused, and the site asks once every 15 minutes\.$/);
  assert.ok(lines[0].includes(new Date(resetAt).toISOString().slice(0, 16).replace('T', ' ')));
  refused = false; // a new plan, or another program stopped: the next check finds room
  await s.run(16 * 60_000);
  assert.equal(s.poller.paused(), null);
  assert.equal(s.poller.cache.nba.odds.paused, null);
  assert.ok(s.poller.cache.nfl.odds.data, 'every sport fills again');
  assert.match(s.logs.join('\n'), /The monthly allowance is available again/);
});

test('the monthly allowance used up at night: the check waits for the reset and 30 s more, then the pace starts again', async () => {
  const resetAt = 1_000_000 + 40 * 60_000;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) =>
    t < resetAt ? { status: 429, json: { error: 'Rate limit exceeded', limit: 'per-month', resetAt: new Date(resetAt).toISOString() }, headers: allowance(0, resetAt) } : { ...ok(path), headers: allowance(9999, resetAt + 30 * DAY) },
  );
  await s.run(60 * 60_000);
  assert.deepEqual(s.requests.slice(0, 4).map((r) => (r.at - 1_000_000) / 60_000), [0, 15, 30, 40.5]);
  assert.equal(s.poller.paused(), null);
});

test('a 429 for too many requests a minute pauses every request, for as long as the source asks', async () => {
  let limited = true;
  const s = setup({ SPORTS: 'nba,nfl' }, (path) => (limited ? { status: 429, json: { error: 'Rate limit exceeded', limit: 'per-minute' }, retryAfter: 20 } : ok(path)));
  await s.run(29_000);
  assert.equal(s.requests.length, 1, 'one request, then silence for at least 30 s');
  assert.equal(s.poller.cache.nba.odds.error.code, 'rate_limited');
  assert.equal(s.poller.paused(), 'rate_limited');
  await s.run(60_000);
  assert.equal(s.requests.length, 2, 'the second pause is 60 s');
  assert.match(s.logs.join('\n'), /429 \(too many requests a minute\)\. Pausing every request for 30 s/);
  limited = false;
  await s.run(5 * 60_000);
  assert.ok(Math.abs(perMinute(s.requests, s.clock.t - 3 * 60_000, 3) - 5.33) < 0.4, 'back to the usual pace');
  assert.equal(s.poller.cache.nba.odds.error, null);
  // a Retry-After longer than the backoff, even past five minutes, is respected
  const long = setup({ SPORTS: 'nba' }, () => ({ status: 429, json: {}, retryAfter: 600 }));
  await long.run(599_000);
  assert.equal(long.requests.length, 1);
  await long.run(5_000);
  assert.equal(long.requests.length, 2);
  // ...up to an hour: a Retry-After of a day does not silence the site for a day
  const day = setup({ SPORTS: 'nba' }, () => ({ status: 429, json: {}, retryAfter: 86_400 }));
  await day.run(59 * 60_000);
  assert.equal(day.requests.length, 1);
  await day.run(2 * 60_000);
  assert.equal(day.requests.length, 2);
});

test('a plan without player props: the refusal is remembered for every sport and checked again every 15 minutes', async () => {
  let upgraded = false;
  const s = setup({ SPORTS: EIGHT }, (path) => (path.endsWith('/props') && !upgraded ? { status: REFUSAL.status, json: REFUSAL.body } : ok(path)));
  await s.run(60 * 60_000);
  const props = s.requests.filter((r) => r.path.endsWith('/props'));
  assert.equal(props.length, 4, 'one, then one every 15 minutes');
  assert.deepEqual(gaps(props), [900_000, 900_000, 900_000]);
  for (const sport of EIGHT.split(',')) {
    assert.equal(s.poller.cache[sport].props.refused, true, sport);
    assert.equal(s.poller.cache[sport].props.data, null);
  }
  assert.ok(s.poller.cache.nba.odds.data.games.length > 0, 'odds are unaffected');
  assert.equal(s.logs.filter((line) => line.includes('does not include player props')).length, 1, 'one log line, not one per sport');
  upgraded = true;
  await s.run(17 * 60_000);
  for (const sport of EIGHT.split(',')) assert.ok(s.poller.cache[sport].props.data, sport);
});

test('a sport whose last answer had no games is asked four times less often', async () => {
  const empty = { status: 200, json: { success: true, data: {}, meta: {} } };
  const s = setup({ SPORTS: 'nba,mlb', PLAYER_PROPS: 'off' }, (path) => (path.includes('mlb') ? empty : ok(path)));
  await s.run(30 * 60_000);
  const count = (sport) => s.requests.filter((r) => r.path === `/api/v1/${sport}/odds`).length;
  assert.equal(count('nba'), 60);
  assert.equal(count('mlb'), 15, 'every 2 minutes after the first answer, which left 19 s after nba\'s');
  assert.equal(s.poller.cache.mlb.odds.every, 120_000);
  // the same for player props
  const p = setup({ SPORTS: 'nba,mlb' }, (path) => (path === '/api/v1/mlb/props' ? { status: 200, json: { success: true, data: [], meta: {} } } : ok(path)));
  await p.run(30 * 60_000);
  assert.equal(p.poller.cache.mlb.props.every, 360_000);
  assert.ok(p.requests.filter((r) => r.path === '/api/v1/mlb/props').length <= 6);
});

test('an unreachable source: the state is recorded, the last prices are kept, and it is not hammered', async () => {
  let down = false;
  const s = setup({ SPORTS: 'nba' }, (path) => (down ? { status: 0, reason: 'ECONNREFUSED' } : ok(path)));
  await s.run(5_000);
  const loadedAt = s.poller.cache.nba.odds.at;
  assert.ok(loadedAt > 0);
  down = true;
  const before = s.requests.length;
  await s.run(30 * 60_000);
  const entry = s.poller.cache.nba.odds;
  assert.equal(entry.error.code, 'unreachable');
  assert.equal(entry.at, loadedAt, 'the time of the last good prices does not move');
  assert.ok(entry.data.games.length > 0, 'the last prices are kept (pages mark them as not updating)');
  const during = s.requests.length - before;
  assert.ok(during < 30, `${during} requests in 30 minutes of outage (the usual pace would be 80)`);
  assert.equal(s.logs.filter((line) => line.includes('cannot reach')).length, 2, 'one log line per feed, not one per attempt');
  down = false;
  await s.run(6 * 60_000);
  assert.equal(s.poller.cache.nba.odds.error, null);
  assert.ok(s.poller.cache.nba.odds.at > loadedAt);
});

test('an answer the poller cannot handle is logged, and the feed is not asked again at once', async () => {
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, () => ({ status: 200, json: { data: { pinnacle: [] } }, get headers() { throw new Error('broken answer'); } }));
  await s.run(60_000);
  assert.match(s.logs.join('\n'), /\[poller\] nba odds: broken answer/);
  assert.equal(s.requests.length, 2, 'once at the start, once 30 s later');
});

test('a server without the Owls data, a 401 and an unreadable answer are told apart', async () => {
  const cases = [
    [{ status: NO_DATA.status, json: NO_DATA.body }, 'no_owls_data', /^\[poller\] No Owls data on this server: the data service says this server was ordered without the data add-on, which is chosen when a server is ordered at owlets\.app\. The site shows no prices until it has data\.$/m],
    [{ status: 401, json: { error: 'Invalid API key' } }, 'unauthorized', /asked for a key \(401\)/],
    [{ status: 200, json: null }, 'bad_answer', /cannot read/],
    [{ status: 200, json: { success: false, error: 'x' } }, 'bad_answer', /cannot read/],
    [{ status: 500, json: null }, 'http_500', /answered 500/],
  ];
  for (const [answer, code, line] of cases) {
    const s = setup({ SPORTS: 'nba' }, () => answer);
    await s.run(1000);
    assert.equal(s.poller.cache.nba.odds.error.code, code);
    assert.equal(s.poller.cache.nba.odds.data, null);
    assert.match(s.logs.join('\n'), line);
  }
});

test('a server without the Owls data: one log line for all sports, again only if it comes and goes', async () => {
  let addOn = false;
  const s = setup({ SPORTS: 'nba,nfl,nhl,mlb' }, (path) => (addOn ? ok(path) : { status: NO_DATA.status, json: NO_DATA.body }));
  const noAddOn = () => s.logs.filter((line) => line.includes('No Owls data on this server')).length;
  await s.run(30 * 60_000);
  assert.equal(noAddOn(), 1, 'eight feeds, thirty minutes, one line');
  for (const sport of ['nba', 'nfl', 'nhl', 'mlb']) {
    assert.equal(s.poller.cache[sport].odds.error.code, 'no_owls_data');
    assert.equal(s.poller.cache[sport].props.error.code, 'no_owls_data');
  }
  // the add-on is bought: the site fills by itself within the longest wait (5 minutes)
  addOn = true;
  await s.run(6 * 60_000);
  for (const sport of ['nba', 'nfl', 'nhl', 'mlb']) assert.ok(s.poller.cache[sport].odds.data, sport);
  // and it lapses: said once more
  addOn = false;
  await s.run(10 * 60_000);
  assert.equal(noAddOn(), 2);
});

test('a restart sends one request, and the pace comes from its answer: no burst', async () => {
  const clock = { t: T0 };
  const source = planSource({ plan: PLANS.bench, clock, left: 5000, resetAt: T0 + 10 * DAY });
  const env = { SPORTS: EIGHT };
  for (let i = 0; i < 6; i++) await simulate({ env, source, clock, from: T0 + i * 600_000, to: T0 + (i + 1) * 600_000 });
  // 8 sports on what is left: one request about every 3 minutes; each restart sends one at once
  assert.ok(busiest(source.calls, 60_000) <= 2, `busiest minute ${busiest(source.calls, 60_000)}`);
  assert.ok(source.calls.length <= 6 * 5, `${source.calls.length} requests in an hour`);
});

test('the pages see the pace, and the month interval used when the data was fetched', async () => {
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => ({ ...ok(path), headers: allowance(3000, t + 3 * DAY) }));
  await s.run(1000);
  const entry = s.poller.cache.nba.odds; // 2,880 a day wanted, 900 a day allowed: every 96 s
  assert.ok(entry.every > 90_000 && entry.every < 100_000, `every ${entry.every}`);
  assert.ok(Math.abs(entry.fetchedEvery / entry.every - 1) < 0.01, 'the interval the first answer set, not the one before it');
  assert.equal(s.poller.cache.nba.props.every, Infinity, 'player props off: never fetched');
  assert.ok(MONTH > 0);
});

test('a 200 that says 0 are left pauses at once; so does a monthly refusal without the count, even one whose reset has passed', async () => {
  const resetAt = 1_000_000 + 2 * DAY;
  const zero = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => ({ ...ok(path), headers: allowance(0, resetAt) }));
  await zero.run(14 * 60_000);
  assert.equal(zero.poller.paused(), MONTH_USED);
  assert.equal(zero.requests.length, 1, 'nothing more until the 15-minute check');
  for (const body of [{ limit: 'per-month', resetAt: new Date(resetAt).toISOString() }, { details: { limit: 'per-day' } }, { limit: 'per-month', resetAt: new Date(1_000_000 - DAY).toISOString() }]) {
    const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, () => ({ status: 429, json: { error: 'Rate limit exceeded', ...body }, retryAfter: null, headers: {} }));
    await s.run(14 * 60_000);
    assert.equal(s.poller.paused(), MONTH_USED, JSON.stringify(body));
    assert.equal(s.requests.length, 1, `${JSON.stringify(body)}: no request before the 15-minute check`);
  }
});

test('an empty answer comes without the count but is charged: the site counts it itself', async () => {
  const resetAt = 1_000_000 + 10 * DAY;
  let left = 50_000;
  // nba has games and its answers carry the count; mlb is out of season: charged, no count
  const s = setup({ SPORTS: 'nba,mlb', PLAYER_PROPS: 'off' }, (path) => {
    left -= 1;
    return path.includes('mlb') ? { status: 200, json: { success: true, data: {}, meta: {} }, headers: { 'x-owlet-cache': 'miss' } } : { ...ok(path), headers: { ...allowance(left, resetAt), 'x-owlet-cache': 'miss' } };
  });
  await s.run(2 * 3600_000);
  const { spent, charged } = s.poller.counts();
  assert.equal(spent, s.requests.length);
  assert.equal(charged, s.requests.length, 'every answer, empty ones included');
  assert.equal(50_000 - left, charged);
  assert.ok(!s.logs.join('\n').includes('Other programs'), 'its own empty answers are not taken for another program');
});

test('a 503 outage of the API\'s limiter (a count of 0 with it): that sport waits its Retry-After, nothing is paused for the month', async () => {
  const resetAt = 1_000_000 + 20 * DAY;
  let down = true;
  let wait = 5;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) =>
    down
      ? { status: 503, retryAfter: wait, json: { error: 'Temporarily unavailable: rate limit system', limit: 'system' }, headers: { ...allowance(0, t + 3600_000), 'x-owlet-cache': 'miss' } }
      : { ...ok(path), headers: { ...allowance(250_000, resetAt), 'x-owlet-cache': 'miss' } },
  );
  await s.run(250);
  down = false;
  assert.equal(s.poller.paused(), null);
  assert.equal(s.poller.cache.nba.odds.paused, null);
  assert.deepEqual(s.poller.counts(), { spent: 0, charged: 0 }, 'an outage answer is not a request the allowance counted');
  await s.run(60_000);
  assert.equal(s.requests[1].at - s.requests[0].at, 30_000, 'Retry-After 5: the next request at the usual pace');
  assert.ok(!s.logs.join('\n').includes('used up'));
  // a longer Retry-After is waited out by that sport
  const l = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => (l.requests.length === 1 ? { status: 503, retryAfter: 120, json: { limit: 'system' }, headers: allowance(0, t + 3600_000) } : ok(path)));
  await l.run(5 * 60_000);
  assert.equal(l.requests[1].at - l.requests[0].at, 120_000);
  assert.equal(l.poller.paused(), null);
  wait = 0;
});

test('the server clock steps back an hour: requests carry on, and no data is dated after now', async () => {
  const s = setup({ SPORTS: 'nba,nfl' }, ok);
  await s.run(10 * 60_000);
  const before = s.requests.length;
  s.clock.t -= 3600_000;
  await s.run(60_000);
  assert.ok(s.requests.length - before >= 4, `${s.requests.length - before} requests in the minute after the step`);
  const entry = s.poller.cache.nba.odds;
  assert.ok(entry.at <= s.clock.t);
  assert.equal(freshness(entry, s.clock.t).state, 'fresh');
  assert.match(s.logs.join('\n'), /The server's clock went back 3600 s/);
  // between the step and the next tick a page is drawn: its time is now, not one to come
  s.clock.t -= 3600_000;
  assert.equal(freshness(s.poller.cache.nba.odds, s.clock.t).at, s.clock.t);
});

test('a refusal because another program on the key had a request in flight: that request is asked again a second later, nothing else waits, and it is counted', async () => {
  const resetAt = 1_000_000 + 10 * DAY;
  let busyFor = 2;
  const s = setup({ SPORTS: 'nba,nfl', PLAYER_PROPS: 'off' }, (path) => {
    if (path === '/api/v1/nba/odds' && busyFor > 0) {
      busyFor -= 1;
      return { status: 429, retryAfter: 1, json: { error: 'Concurrent request limit exceeded', code: 'CONCURRENCY_LIMIT', limit: 1, current: 1 }, headers: { 'x-owlet-cache': 'miss' } };
    }
    return { ...ok(path), headers: { ...allowance(1_000_000, resetAt), 'x-owlet-cache': 'miss' } };
  });
  await s.run(250);
  assert.equal(s.poller.paused(), null, 'no pause for every request');
  await s.run(40_000);
  assert.deepEqual(s.requests.slice(0, 4).map((r) => [r.path.split('/')[3], r.at - 1_000_000]), [['nba', 0], ['nba', 1000], ['nfl', 12_000], ['nba', 30_000]], 'asked again once, then on its beat');
  assert.equal(s.poller.counts().charged, s.requests.length, 'the API charges the refusals too');
  assert.equal(s.poller.cache.nba.odds.error, null);
});

test('what other programs on the key spend: measured over a day at least, and left at most half of what is left on the first day, nine tenths after', () => {
  const resetAt = T0 + 10 * DAY;
  const first = othersSpend(null, { left: 10_000, resetAt }, 0, T0);
  const hour = othersSpend(first.watch, { left: 9_900, resetAt }, 0, T0 + 3600_000);
  assert.ok(Math.abs(hour.rate * DAY - 100) < 1e-6, 'a busy hour is spread over a day');
  assert.equal(hour.day, false);
  const later = othersSpend(first.watch, { left: 9_000, resetAt }, 200, T0 + 2 * DAY);
  assert.ok(Math.abs(later.rate * DAY - 400) < 1e-6, '(1,000 fewer - the site\'s own 200) over 2 days');
  assert.equal(later.day, true);
  // a program that would spend everything
  const a = { left: 1000, resetAt: T0 + DAY };
  assert.ok(Math.abs(allowedRate(a, T0, 1) * DAY - (0.9 * 500 - 1)) < 1e-6);
  assert.ok(Math.abs(allowedRate(a, T0, 1, OTHERS_MOST.afterDay) * DAY - (0.9 * 100 - 1)) < 1e-6);
  assert.equal(OTHERS_MOST.firstDay, 0.5);
  assert.equal(OTHERS_MOST.afterDay, 0.9);
});

test('the plan goes up while the allowance is used up, and one sport is out of season: an empty answer does not end the pause, the next sport\'s count does', async () => {
  for (const sports of ['mlb,nba', 'nba,mlb']) {
    const plan = { ...PLANS.bench };
    const clock = { t: T0 };
    const source = planSource({ plan, clock, left: 0, resetAt: T0 + 20 * DAY, empty: ['mlb'] });
    const env = { SPORTS: sports, PLAYER_PROPS: 'off' };
    const { poller } = await simulate({ env, source, clock, from: T0, to: T0 + 3600_000 });
    assert.equal(poller.paused(), MONTH_USED);
    plan.month = 75_000; // upgraded: the same month now has room
    await simulate({ env, source, clock, from: T0 + 3600_000, to: T0 + 3600_000 + 60_000, poller });
    assert.equal(poller.paused(), null, `${sports}: back within a minute of the first check after the upgrade`);
    await simulate({ env, source, clock, from: T0 + 3600_000 + 60_000, to: T0 + 2 * 3600_000, poller });
    assert.equal(poller.paused(), null, sports);
    assert.equal(freshness(poller.cache.nba.odds, clock.t).state, 'fresh', sports);
    assert.ok(Number.isFinite(poller.cache.nba.odds.every), sports);
    assert.equal(source.refusedMonth, 4, `${sports}: refused only until the upgrade`);
  }
});

test('used up, then an answer without the count: it cannot say the month is back, so the pause holds; the probe asks a sport whose answers carry the count first', async () => {
  const resetAt = 1_000_000 + 20 * DAY;
  const empty = { status: 200, json: { success: true, data: {}, meta: {} }, retryAfter: null, headers: {} };
  const refused = { status: 429, json: { error: 'Rate limit exceeded', limit: 'per-month' }, retryAfter: null, headers: allowance(0, resetAt) };
  let state = 'room';
  // mlb is out of season (no count); nba's answers carry it. nba's answer says 0 left: paused.
  const s = setup({ SPORTS: 'mlb,nba', PLAYER_PROPS: 'off' }, (path) => {
    if (path.includes('mlb')) return state === 'used' ? refused : empty;
    if (state === 'room') return { ...ok(path), headers: allowance(0, resetAt) };
    return state === 'used' ? refused : { ...ok(path), headers: allowance(70_000, resetAt) };
  });
  await s.run(60_000);
  assert.equal(s.poller.paused(), MONTH_USED);
  state = 'upgraded'; // the plan goes up
  const before = s.requests.length;
  await s.run(15 * 60_000);
  assert.equal(s.poller.paused(), null);
  assert.equal(s.requests[before].path, '/api/v1/nba/odds', 'the first check asked nba, whose answer says what is left, though mlb waited longer');
  // the same, but only answers without the count come back: the pause holds
  const blind = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => (blind.requests.length === 1 ? { ...ok(path), headers: allowance(0, resetAt) } : empty));
  await blind.run(2 * 3600_000);
  assert.equal(blind.poller.paused(), MONTH_USED);
  assert.ok(blind.requests.length <= 9, `${blind.requests.length} requests: one, then one every 15 minutes`);
});

const iso = (ms) => new Date(ms).toISOString();
const usedUp = (resetAt) => ({ status: 429, json: { error: 'Rate limit exceeded', limit: 'per-month', resetAt: iso(resetAt) }, retryAfter: null, headers: allowance(0, resetAt) });
const failed = { status: 500, json: { error: 'Internal server error' }, retryAfter: null, headers: {} };
const noProps = { status: 403, json: { error: 'Upgrade required', requiredTier: 'rookie' }, retryAfter: null, headers: {} };

test('the answer that ends a monthly pause, or brings player props back, is dated at the new pace: if requests then fail, the board says "not updating" within minutes', async () => {
  const resetAt = 1_000_000 + 3600_000;
  let down = false;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => (down ? failed : t < resetAt ? usedUp(resetAt) : { ...ok(path), headers: allowance(75_000, resetAt + 30 * DAY) }));
  await s.run(3600_000 + 30_250);
  assert.equal(s.poller.paused(), null);
  const entry = s.poller.cache.nba.odds;
  assert.ok(Number.isFinite(entry.fetchedEvery), `fetched at ${entry.fetchedEvery}`);
  down = true;
  await s.run(10 * 60_000);
  assert.equal(freshness(entry, s.clock.t).state, 'stale');
  // Bench, then Rookie: the 15-minute check brings player props back
  let plan = 'bench';
  let fail = false;
  const p = setup({ SPORTS: 'nba', PLAYER_PROPS: 'on' }, (path) => (fail ? failed : path.endsWith('/props') && plan === 'bench' ? noProps : { ...ok(path), headers: allowance(70_000, 1_000_000 + 20 * DAY) }));
  await p.run(60_000);
  assert.equal(p.poller.cache.nba.props.refused, true);
  plan = 'rookie';
  await p.run(15 * 60_000);
  const props = p.poller.cache.nba.props;
  assert.equal(props.refused, false);
  assert.ok(Number.isFinite(props.fetchedEvery), `fetched at ${props.fetchedEvery}`);
  fail = true;
  await p.run(10 * 60_000);
  assert.equal(freshness(props, p.clock.t).state, 'stale');
});

test('a board whose pace is not a number (nothing more to fetch this month) is late from the 3-minute floor', () => {
  const at = 1_000_000;
  for (const [every, fetchedEvery] of [[Infinity, 30_000], [Infinity, Infinity], [30_000, Infinity]]) {
    const entry = { data: { feedStale: false }, at, every, fetchedEvery, paused: null };
    assert.equal(freshness(entry, at + 179_000).state, 'fresh', `${every} ${fetchedEvery}`);
    assert.equal(freshness(entry, at + 181_000).state, 'stale', `${every} ${fetchedEvery}`);
    assert.equal(freshness(entry, at + 181_000 + 3600_000).gone, true, `${every} ${fetchedEvery}`);
  }
});

test('the site counts every answer the data source charges, a 500 and a request left without an answer included, and none of its refusals', async () => {
  const resetAt = 1_000_000 + DAY;
  const cases = [
    [failed, 1],
    [{ status: 0, reason: 'no answer in 15 seconds' }, 1],
    [{ status: 0, reason: 'the answer was cut off' }, 1],
    [{ status: 200, json: { success: false, error: 'x' } }, 1],
    [{ status: 404, json: { error: 'Not found' } }, 1],
    [{ status: 429, retryAfter: 1, json: { error: 'Concurrent request limit exceeded', code: 'CONCURRENCY_LIMIT' } }, 1],
    [{ status: 0, reason: 'ECONNREFUSED' }, 0],
    [{ status: 502, json: { error: 'upstream_unreachable' } }, 0],
    [{ status: 503, json: { error: 'no_owls_data' } }, 0],
    [{ status: 503, retryAfter: 5, json: { error: 'Temporarily unavailable: rate limit system', limit: 'system' }, headers: allowance(0, resetAt) }, 0],
    [{ status: 401, json: { error: 'Unauthorized' } }, 0],
    [{ status: 429, retryAfter: 20, json: { error: 'Rate limit exceeded', limit: 'per-minute' }, headers: allowance(500, resetAt) }, 0],
    [usedUp(resetAt), 0],
  ];
  for (const [answer, n] of cases) {
    const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, () => answer);
    await s.run(250);
    assert.equal(s.poller.counts().charged, n, JSON.stringify(answer));
  }
  const props = setup({ SPORTS: 'nba', PLAYER_PROPS: 'on' }, (path) => (path.endsWith('/props') ? noProps : failed));
  await props.run(60_000);
  assert.ok(props.requests.some((r) => r.path.endsWith('/props')));
  assert.equal(props.poller.counts().charged, props.requests.filter((r) => r.path.endsWith('/odds')).length, 'the props refusal is free');
});

test('a 0 left just after the reset by the server\'s clock: the data source\'s clock is behind, so the check comes again every 30 s, not 15 minutes', async () => {
  const resetAt = 1_000_000 + 3600_000;
  // the data source's month starts 2 minutes after the server's clock says it does
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => (t < resetAt + 120_000 ? usedUp(resetAt) : { ...ok(path), headers: allowance(10_000, resetAt + 30 * DAY) }));
  await s.run(3600_000 + 3 * 60_000);
  assert.equal(s.poller.paused(), null);
  assert.deepEqual(s.requests.filter((r) => r.at >= resetAt).slice(0, 5).map((r) => (r.at - resetAt) / 1000), [0, 30, 60, 90, 120]);
});

test('a check at the reset that fails is tried again when the data source says: its limiter briefly down (Retry-After 5), or a refusal because another request was in flight (charged, so the month is back)', async () => {
  const resetAt = 1_000_000 + 70 * 60_000; // the first check after it is 30 s after it
  for (const blip of ['503', 'concurrent']) {
    let hit = false;
    const s = setup({ SPORTS: 'nba,nfl', PLAYER_PROPS: 'off' }, (path, t) => {
      if (t < resetAt) return usedUp(resetAt);
      if (!hit) {
        hit = true;
        return blip === '503' ? { status: 503, retryAfter: 5, json: { limit: 'system' }, headers: allowance(0, t + 3600_000) } : { status: 429, retryAfter: 1, json: { error: 'Concurrent request limit exceeded', code: 'CONCURRENCY_LIMIT' } };
      }
      return { ...ok(path), headers: allowance(9_000, resetAt + 30 * DAY) };
    });
    await s.run(70 * 60_000 + 30_250);
    // the charged refusal ends the pause at once (its request is asked again a second later)
    assert.equal(s.poller.paused(), blip === '503' ? MONTH_USED : null, blip);
    await s.run(60_000);
    assert.equal(s.poller.paused(), null, blip);
    if (blip === '503') assert.deepEqual(s.requests.filter((r) => r.at >= resetAt).slice(0, 2).map((r) => (r.at - resetAt) / 1000), [30, 35]);
  }
  // checks that keep failing without a Retry-After back off; they never go every tick
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => (t < resetAt ? usedUp(resetAt) : failed));
  await s.run(70 * 60_000 + 3600_000);
  const after = s.requests.filter((r) => r.at >= resetAt).length;
  assert.ok(after >= 10 && after <= 14, `${after} checks in the hour after the reset`);
});

test('a refusal because another request was in flight is asked again only when the monthly allowance allows: never with the request kept back', async () => {
  const resetAt = 1_000_000 + 3600_000;
  // 10 left for the hour: requests minutes apart; the second is refused (and charged)
  let left = 11;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => {
    left -= 1;
    return s.requests.length === 2 ? { status: 429, retryAfter: 1, json: { error: 'Concurrent request limit exceeded', code: 'CONCURRENCY_LIMIT' } } : { ...ok(path), headers: allowance(left, resetAt) };
  });
  await s.run(3600_000 - 250);
  assert.ok(s.requests[2].at - s.requests[1].at > 5 * 60_000, `asked again ${(s.requests[2].at - s.requests[1].at) / 1000} s later`);
  assert.equal(s.poller.counts().charged, 11 - left, 'the refusal is counted');
  assert.ok(left >= 1, 'the request kept back is kept back');
  // a refusal of that kind without its code is known by its short Retry-After and no count
  const nocode = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => (nocode.requests.length === 1 ? { status: 429, retryAfter: 1, json: { error: 'Concurrent request limit exceeded' } } : ok(path)));
  await nocode.run(2000);
  assert.deepEqual(nocode.requests.map((r) => r.at - 1_000_000), [0, 1000]);
  assert.equal(nocode.poller.counts().charged, 2);
  // a data source that refuses every request that way: each is asked again once, never more
  const always = setup({ SPORTS: EIGHT, PLAYER_PROPS: 'off' }, () => ({ status: 429, retryAfter: 1, json: { error: 'Concurrent request limit exceeded', code: 'CONCURRENCY_LIMIT' } }));
  await always.run(3600_000);
  // 8 sports, odds every 30 s: 960 an hour at the pace, each asked again once
  assert.ok(always.requests.length <= 2 * 960 + 16, `${always.requests.length} requests in an hour`);
});

test('the server clock steps back: the checks, the pauses and the times the site keeps move back with it, a step of a minute too', async () => {
  const resetAt = 1_000_000 + 10 * DAY;
  // a step of a minute: the next request comes on its beat by the new clock
  const beat = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, ok);
  await beat.run(31_000);
  beat.clock.t -= 60_000;
  await beat.run(31_000);
  assert.equal(beat.requests.length, 3);
  // a pause for too many requests a minute
  const minute = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => (minute.requests.length === 1 ? { status: 429, retryAfter: 60, json: { limit: 'per-minute' } } : ok(path)));
  await minute.run(1000);
  minute.clock.t -= 10 * 60_000;
  await minute.run(61_000);
  assert.equal(minute.requests.length, 2, 'the pause ends 60 s after the refusal by the new clock');
  // the 15-minute check of a used-up allowance
  const used = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, () => usedUp(resetAt));
  await used.run(1000);
  used.clock.t -= 10 * 60_000;
  await used.run(15 * 60_000);
  assert.equal(used.requests.length, 2, 'checked again 15 minutes after the last check by the new clock');
  // the 15-minute check for player props
  const props = setup({ SPORTS: 'nba', PLAYER_PROPS: 'on' }, (path) => (path.endsWith('/props') ? noProps : ok(path)));
  await props.run(60_000);
  props.clock.t -= 10 * 60_000;
  await props.run(15 * 60_000);
  assert.equal(props.requests.filter((r) => r.path.endsWith('/props')).length, 2);
  // the time the prices were current: they keep their age
  const data = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => (data.requests.length === 1 ? ok(path) : failed));
  await data.run(2 * 60_000);
  data.clock.t -= 10 * 60_000;
  await data.run(90_000);
  assert.equal(freshness(data.poller.cache.nba.odds, data.clock.t).state, 'stale', 'three and a half minutes old by either clock');
});

test('a failing sport backs off to once every 5 minutes, and a Retry-After over an hour is cut to an hour', async () => {
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, () => failed);
  await s.run(3600_000);
  assert.deepEqual(gaps(s.requests).slice(-3), [300_000, 300_000, 300_000]);
  const day = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => (day.requests.length === 1 ? { status: 503, retryAfter: 86_400, json: { error: 'Service unavailable' } } : ok(path)));
  await day.run(61 * 60_000);
  assert.equal(day.requests[1].at - day.requests[0].at, 3600_000);
});

test('a cached answer with a lower count than the last one is newer (another program on the server asked since): the site believes it', async () => {
  const resetAt = 1_000_000 + 3 * DAY;
  let cached = false;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => ({ ...ok(path), headers: cached ? { ...allowance(1_000, resetAt), 'x-owlet-cache': 'hit' } : { ...allowance(9_000, resetAt), 'x-owlet-cache': 'miss' } }));
  await s.run(1000);
  const first = s.poller.cache.nba.odds.every;
  cached = true;
  await s.run(5 * 60_000);
  assert.ok(s.poller.cache.nba.odds.every > 5 * first, `${s.poller.cache.nba.odds.every} against ${first}`);
});

test('the check whether the month is back never asks for player props the plan does not have', async () => {
  const resetAt = 1_000_000 + 20 * DAY;
  let used = false;
  const s = setup({ SPORTS: 'nba,nfl', PLAYER_PROPS: 'on' }, (path) => (path.endsWith('/props') ? noProps : used ? usedUp(resetAt) : { ...ok(path), headers: allowance(900_000, resetAt) }));
  await s.run(2 * 60_000);
  assert.equal(s.poller.cache.nfl.props.refused, true);
  used = true;
  await s.run(60_000);
  assert.equal(s.poller.paused(), MONTH_USED);
  const from = s.requests.length;
  await s.run(2 * 3600_000);
  assert.ok(s.requests.length - from >= 7);
  assert.deepEqual(s.requests.slice(from).filter((r) => r.path.endsWith('/props')), [], 'only odds are asked while paused');
});

test('a 429 that names no limit and has no Retry-After, after a count of 0, is the month\'s refusal, not the minute\'s', async () => {
  const resetAt = 1_000_000 + DAY;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => (s.requests.length === 1 ? { ...ok(path), headers: allowance(0, resetAt) } : { status: 429, json: { error: 'Rate limit exceeded' }, retryAfter: null, headers: {} }));
  await s.run(3600_000);
  assert.equal(s.poller.paused(), MONTH_USED);
  assert.equal(s.requests.length, 4, 'one, then a check every 15 minutes');
  assert.ok(!s.logs.join('\n').includes('a minute'));
});

test('a smaller plan: a count that falls faster than any plan lets a key spend is not taken for other programs', () => {
  const resetAt = T0 + 20 * DAY;
  const w = othersSpend(null, { left: 250_000, resetAt }, 0, T0);
  const down = othersSpend(w.watch, { left: 60_000, resetAt }, 10, T0 + 60_000);
  assert.equal(down.rate, 0);
  assert.equal(down.watch.left, 60_000, 'watched again from the new count');
  // what one key can spend in that time is still another program
  const busy = othersSpend(w.watch, { left: 250_000 - 900, resetAt }, 0, T0 + 60_000);
  assert.ok(busy.rate > 0);
  // measured against the last answer, not the start of the watch: a day in, the same drop is a plan change
  const day = othersSpend(w.watch, { left: 240_000, resetAt }, 0, T0 + DAY);
  const drop = othersSpend(day.watch, { left: 60_000, resetAt }, 0, T0 + DAY + 60_000);
  assert.equal(drop.rate, 0);
});

test('a reset further off than the longest month is not believed: the settings set the pace, nothing stops', async () => {
  const t = 1_000_000;
  assert.equal(readAllowance(allowance(5000, t + 33 * DAY), t), null);
  assert.deepEqual(readAllowance(allowance(5000, t + 31 * DAY), t), { left: 5000, resetAt: t + 31 * DAY });
  for (const reset of ['9999-12-31T00:00:00Z', '+275760-09-13T00:00:00.000Z']) {
    const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => ({ ...ok(path), headers: { 'x-ratelimit-remaining-month': '1', 'x-ratelimit-reset-month': reset } }));
    await s.run(3600_000);
    assert.equal(s.requests.length, 120, reset);
    assert.equal(s.poller.paused(), null, reset);
  }
});

test('only the request kept back is left and the reset is more than an hour away: paused as for a used-up month, with the notice, and no request (no check either) until 30 s after the reset', async () => {
  const resetAt = 1_000_000 + 3 * 3600_000;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => ({ ...ok(path), headers: t < resetAt ? allowance(1, resetAt) : allowance(10_000, resetAt + 30 * DAY) }));
  await s.run(resetAt + 29_000 - 1_000_000);
  assert.equal(s.poller.paused(), MONTH_USED);
  assert.equal(s.poller.cache.nba.odds.paused, MONTH_USED);
  assert.equal(s.requests.length, 1, 'no check spends the request left');
  assert.equal(s.logs.filter((l) => /is down to 1 request, too few to plan with/.test(l)).length, 1);
  assert.ok(s.logs.some((l) => /sends nothing, so as not to spend what is left.*restart the site/.test(l)), s.logs.join('\n'));
  await s.run(2000);
  assert.deepEqual(s.requests.map((r) => (r.at - resetAt) / 1000), [-10_800, 30]);
  assert.equal(s.poller.paused(), null);
  // if the month has not started at that date after all (a date that keeps moving): from then
  // on every 15 minutes, as in any pause
  const moving = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => (t < resetAt ? { ...ok(path), headers: allowance(1, resetAt) } : { status: 429, retryAfter: null, json: { error: 'Rate limit exceeded', limit: 'per-month', resetAt: iso(t + 300) }, headers: {} }));
  await moving.run(resetAt - 1_000_000 + 3600_000);
  assert.deepEqual(moving.requests.filter((r) => r.at >= resetAt).map((r) => (r.at - resetAt) / 60_000), [0.5, 15.5, 30.5, 45.5]);
  // a refusal for the day, with requests left in the month: not this pause, so checked every 15 minutes
  const day = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => ({ status: 429, retryAfter: null, json: { error: 'Rate limit exceeded', limit: 'per-day', resetAt: iso(1_000_000 + DAY) }, headers: allowance(5000, 1_000_000 + 20 * DAY) }));
  await day.run(3600_000);
  assert.equal(day.poller.paused(), MONTH_USED);
  assert.deepEqual(day.requests.map((r) => (r.at - 1_000_000) / 60_000), [0, 15, 30, 45]);
  // the same when the site counts down answers that come without the count (a sport out of
  // season): 4 left, then 3 answers paced over the hours left, then nothing until the reset
  const empty = { status: 200, json: { success: true, data: {}, meta: { sport: 'nba', timestamp: iso(1_000_000) } } };
  const soon = 1_000_000 + 6 * 3600_000;
  const counted = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => (counted.requests.length === 1 ? { ...ok(path), headers: allowance(4, soon) } : empty));
  await counted.run(300 * 60_000);
  assert.equal(counted.poller.paused(), MONTH_USED, `${counted.requests.length} requests`);
  assert.equal(counted.requests.length, 4);
  await counted.run(soon + 31_000 - counted.clock.t);
  assert.equal(counted.requests.length, 5);
  assert.equal(counted.requests[4].at, soon + 30_000);
  assert.equal(counted.poller.paused(), null);
});

test('this server\'s clock 4 minutes fast: a refusal for the month after the reset by that clock keeps the pause, which ends once, when a request gets through', async () => {
  const resetAt = 1_000_000 + 3600_000;
  const flip = resetAt + 240_000; // when the data source's month starts, by this server's clock
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => (t < flip ? usedUp(resetAt) : { ...ok(path), headers: allowance(10_000, resetAt + 30 * DAY) }));
  await s.run(flip - 1000 - 1_000_000);
  assert.equal(s.poller.paused(), MONTH_USED);
  await s.run(60_000);
  assert.equal(s.poller.paused(), null);
  assert.equal(s.logs.filter((l) => /is used up/.test(l)).length, 1, s.logs.join('\n'));
  assert.equal(s.logs.filter((l) => /available again/.test(l)).length, 1);
});

test('a refusal for the month or the day whose reset keeps moving: asked again once at that reset, then every 15 minutes', async () => {
  for (const [limit, ahead] of [['per-month', 300], ['per-month', 5000], ['per-day', 1000]]) {
    const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => ({ status: 429, retryAfter: null, json: { error: 'Rate limit exceeded', limit, resetAt: iso(t + ahead) }, headers: {} }));
    await s.run(2 * 3600_000);
    assert.ok(s.requests.length <= 10, `${limit} +${ahead} ms: ${s.requests.length} requests in 2 h`);
    assert.ok(gaps(s.requests).slice(2).every((gap) => gap >= 15 * 60_000), `${limit} +${ahead} ms`);
  }
  // a date to start again further off than the longest month is not believed, not even in the log
  const far = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, () => ({ status: 429, retryAfter: null, json: { error: 'Rate limit exceeded', limit: 'per-month', resetAt: '9999-12-31T00:00:00Z' }, headers: {} }));
  await far.run(60_000);
  assert.ok(far.logs.some((l) => /did not say when it starts again/.test(l)), far.logs.join('\n'));
  // a reset that has truly passed (the source's clock behind): every 30 s for 5 minutes at most, then every 15
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => ({ status: 429, retryAfter: null, json: { error: 'Rate limit exceeded', limit: 'per-month', resetAt: iso(t - 60_000) }, headers: {} }));
  await s.run(2 * 3600_000);
  assert.ok(s.requests.length <= 20, `${s.requests.length} requests in 2 h`);
});

test('a 503 Retry-After far beyond an hour (1e308 s) is cut to an hour', async () => {
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path) => (s.requests.length === 1 ? { status: 503, retryAfter: 1e308, json: { error: 'Service unavailable' } } : ok(path)));
  await s.run(61 * 60_000);
  assert.equal(s.requests[1].at - s.requests[0].at, 3600_000);
});

test('no room left less than an hour before the reset: the site waits for the reset without the paused notice, and its boards say "not updating"', async () => {
  const resetAt = 1_000_000 + 50 * 60_000;
  const s = setup({ SPORTS: 'nba', PLAYER_PROPS: 'off' }, (path, t) => ({ ...ok(path), headers: t < resetAt ? allowance(1, resetAt) : allowance(10_000, resetAt + 30 * DAY) }));
  await s.run(49 * 60_000);
  assert.equal(s.poller.paused(), null);
  assert.equal(freshness(s.poller.cache.nba.odds, s.clock.t).state, 'stale');
  await s.run(2 * 60_000);
  assert.deepEqual(s.requests.slice(0, 2).map((r) => (r.at - resetAt) / 1000), [-3000, 30]);
});

test('a check right at the reset refused because another request was in flight: that refusal is charged, so the month is back and the site carries on at once', async () => {
  const resetAt = 1_000_000 + 3600_000; // the checks every 15 minutes land on it
  let hit = false;
  const s = setup({ SPORTS: 'nba,nfl', PLAYER_PROPS: 'off' }, (path, t) => {
    if (t < resetAt) return usedUp(resetAt);
    if (!hit) {
      hit = true;
      return { status: 429, retryAfter: 1, json: { error: 'Concurrent request limit exceeded', code: 'CONCURRENCY_LIMIT' } };
    }
    return { ...ok(path), headers: allowance(9_000, resetAt + 30 * DAY) };
  });
  await s.run(3600_000 + 5000);
  const after = s.requests.filter((r) => r.at >= resetAt).map((r) => (r.at - resetAt) / 1000);
  assert.equal(after[0], 0);
  assert.ok(after[1] <= 2, `requests after the reset at ${after} s`);
  assert.equal(s.poller.paused(), null);
});

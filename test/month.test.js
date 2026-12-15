// Whole months on a pretend clock: the real poller against a pretend data source that counts
// and enforces each plan's allowance as the API does (see sim.js). These runs are where the
// README's "What fits" table comes from: `node --test test/month.test.js` prints it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLANS, planSource, run, busiest, interval, T0, DAY, MONTH } from './sim.js';
import { freshness, started } from '../src/pages/parts.js';

const SPORTS = { 1: 'nba', 4: 'nba,nfl,nhl,mlb', 8: 'nba,ncaab,nfl,nhl,ncaaf,mlb,soccer,tennis' };
const seconds = (s) => (!Number.isFinite(s) ? '-' : s < 120 ? `${Math.round(s)} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
// How often the other program on the key was refused, and when (see planSource in sim.js).
const times = (n) => (n === 1 ? 'once' : `${n} times`);
const refusedOther = (source) => (source.otherRefused ? `the other program refused ${times(source.otherRefused)}, from ${(Math.max(...source.otherRefusedBefore) / 60_000).toFixed(0)} min before the reset` : 'the other program never refused');
// What the settings alone would send in `ms` (odds every 30 s, props every 90 s).
const wanted = (count, props, ms) => count * (ms / 30_000 + (props ? ms / 90_000 : 0));

async function month({ plan, count, props, left, resetAt = T0 + MONTH, from = T0, to = resetAt, other, maxStep }) {
  const clock = { t: from };
  const source = planSource({ plan, clock, left, resetAt, other });
  const stats = await run({ env: { SPORTS: SPORTS[count], PLAYER_PROPS: props ? 'on' : 'off' }, source, clock, from, to, maxStep });
  return { source, stats, odds: interval(source.calls, '/api/v1/nba/odds', from, to), props: props ? interval(source.calls, '/api/v1/nba/props', from, to) : Infinity };
}

test('a whole month on every plan, 1, 4 and 8 sports, player props off and on: never refused, the allowance used, no false notice', async (t) => {
  const rows = [];
  for (const key of ['bench', 'rookie', 'mvp', 'hof']) {
    const plan = PLANS[key];
    for (const props of plan.props ? [false, true] : [false]) {
      for (const count of [1, 4, 8]) {
        const r = await month({ plan, count, props });
        const { source, stats } = r;
        const label = `${plan.name}, ${count} ${count === 1 ? 'sport' : 'sports'}, props ${props ? 'on' : 'off'}`;
        assert.equal(source.refusedMonth, 0, `${label}: refused for the month`);
        assert.equal(source.refusedMinute, 0, `${label}: refused for the minute`);
        assert.equal(stats.falseNotices, 0, `${label}: "not updating" on a healthy source`);
        assert.ok(stats.checks > 0);
        const settings = wanted(count, props, MONTH);
        if (settings > plan.month) assert.ok(source.spent >= 0.8 * plan.month, `${label}: used ${source.spent} of ${plan.month}`);
        else {
          // the allowance covers the settings: the pace is the settings'
          assert.ok(Math.abs(r.odds - 30) < 0.3, `${label}: odds every ${r.odds} s`);
          if (props) assert.ok(Math.abs(r.props - 90) < 0.9, `${label}: props every ${r.props} s`);
        }
        rows.push({ label, plan: plan.name, count, props, spent: source.spent, allowance: plan.month, odds: r.odds, propsEvery: r.props, minute: busiest(source.calls, 60_000) });
      }
    }
  }
  t.diagnostic('plan | sports | props | odds of one sport | its props | requests used / allowance | busiest minute');
  for (const r of rows) t.diagnostic(`${r.plan} | ${r.count} | ${r.props ? 'on' : 'off'} | ${seconds(r.odds)} | ${seconds(r.propsEvery)} | ${r.spent.toLocaleString('en-US')} / ${Number.isFinite(r.allowance) ? r.allowance.toLocaleString('en-US') : 'unlimited'} | ${r.minute}`);
});

test('starting in the middle of a month: plenty left, almost nothing left', async (t) => {
  // Bench, 4 sports. 9,000 left with 3 days to go: the settings would send 34,560 in 3 days,
  // so the 9,000 set the pace.
  const plenty = await month({ plan: PLANS.bench, count: 4, props: false, left: 9000, resetAt: T0 + 3 * DAY });
  assert.equal(plenty.source.refusedMonth + plenty.source.refusedMinute, 0);
  assert.equal(plenty.stats.falseNotices, 0);
  assert.ok(plenty.source.spent >= 0.8 * 9000, `used ${plenty.source.spent}`);
  // 200 left with 20 days to go (in steps of a minute at most, see run() in sim.js)
  const little = await month({ plan: PLANS.bench, count: 4, props: false, left: 200, resetAt: T0 + 20 * DAY, maxStep: 60_000 });
  assert.equal(little.source.refusedMonth + little.source.refusedMinute, 0);
  assert.equal(little.stats.falseNotices, 0);
  assert.ok(little.source.spent >= 0.8 * 200, `used ${little.source.spent}`);
  // all but the request kept back: once only that one is left, more than an hour before the
  // reset, the site pauses and sends nothing, so no check spends it
  assert.equal(little.source.spent, 199);
  assert.equal(little.stats.poller.paused(), 'monthly_allowance_used');
  t.diagnostic(`9,000 left, 3 days: used ${plenty.source.spent}, odds of one sport every ${seconds(plenty.odds)}, busiest minute ${busiest(plenty.source.calls, 60_000)}`);
  t.diagnostic(`200 left, 20 days: used ${little.source.spent}, odds of one sport every ${seconds(little.odds)}, busiest minute ${busiest(little.source.calls, 60_000)}, paused for the last ${((T0 + 20 * DAY - little.source.calls.at(-1).at) / 3600_000).toFixed(1)} h with no request`);
});

test('Bench with player props left on (the default): props are checked every 15 minutes, which spends nothing', async (t) => {
  const r = await month({ plan: PLANS.bench, count: 4, props: true });
  assert.equal(r.source.refusedMonth + r.source.refusedMinute, 0);
  assert.equal(r.stats.falseNotices, 0);
  const asks = r.source.calls.filter((c) => c.path.endsWith('/props'));
  const checks = asks.length;
  // one at the start, then one every 15 minutes (2,881 in 30 days at most)
  assert.ok(checks <= MONTH / (15 * 60_000) + 1 && checks >= MONTH / (15 * 60_000) - 10, `${checks} checks`);
  assert.ok(Math.min(...asks.slice(1).map((c, i) => c.at - asks[i].at)) >= 15 * 60_000);
  assert.ok(r.source.spent >= 0.8 * PLANS.bench.month && r.source.used <= PLANS.bench.month);
  t.diagnostic(`Bench, 4 sports, PLAYER_PROPS on: ${r.source.spent} odds requests used, ${checks} props checks, odds of one sport every ${seconds(r.odds)}`);
});

test('another program on the same key spends 30% of the month: the site takes what is left, never refused', async (t) => {
  const plan = PLANS.bench;
  const other = (at) => Math.floor((0.3 * plan.month * (at - T0)) / MONTH); // 3,000 spread over the month
  const r = await month({ plan, count: 4, props: false, other });
  assert.equal(r.source.refusedMonth + r.source.refusedMinute, 0);
  assert.equal(r.stats.falseNotices, 0);
  assert.ok(r.source.otherSent >= 2999);
  assert.ok(r.source.used <= plan.month);
  assert.ok(r.source.spent >= 0.8 * (plan.month - r.source.otherSent), `the site used ${r.source.spent}`);
  assert.equal(r.source.otherRefused, 0);
  t.diagnostic(`other program ${r.source.otherSent}, this site ${r.source.spent}, together ${r.source.used} of ${plan.month}; odds of one sport every ${seconds(r.odds)}; ${refusedOther(r.source)}`);
});

test('another program spending 60% or 85% of the month: after a day of watching, the site leaves it up to nine tenths of what is left; in the last minutes beside the heavier one, a refusal', async (t) => {
  const plan = PLANS.bench;
  for (const share of [0.6, 0.85]) {
    const other = (at) => Math.floor((share * plan.month * (at - T0)) / MONTH);
    const r = await month({ plan, count: 4, props: false, other });
    assert.equal(r.source.refusedMonth + r.source.refusedMinute, 0, `${share}: refused`);
    assert.equal(r.stats.falseNotices, 0);
    assert.ok(r.source.used <= plan.month);
    assert.ok(r.source.spent >= 0.8 * (plan.month - r.source.otherSent), `${share}: the site used ${r.source.spent}`);
    t.diagnostic(`other program ${Math.round(share * 100)}% (${r.source.otherSent}), this site ${r.source.spent}, together ${r.source.used} of ${plan.month}; odds of one sport every ${seconds(r.odds)}; ${refusedOther(r.source)}`);
  }
  // The same months in steps of a minute (see run() in sim.js), so the last hour is seen as the
  // timer sees it: beside the heaviest program the two use the whole allowance in the last
  // minutes, and a refusal (which spends nothing) can fall to either.
  for (const share of [0.3, 0.6, 0.85]) {
    const other = (at) => Math.floor((share * plan.month * (at - T0)) / MONTH);
    const r = await month({ plan, count: 4, props: false, other, maxStep: 60_000 });
    assert.equal(r.source.refusedMinute, 0);
    assert.ok(r.source.refusedMonth <= 1, `${share}: refused ${r.source.refusedMonth}`);
    assert.ok(r.source.used <= plan.month);
    assert.ok(r.source.otherRefusedBefore.every((before) => before <= 15 * 60_000), `${share}: ${refusedOther(r.source)}`);
    const last = r.source.calls.filter((c) => c.at >= T0 + MONTH - 3600_000);
    t.diagnostic(`in steps of a minute, other program ${Math.round(share * 100)}%: this site ${r.source.spent}, together ${r.source.used}; the site refused for the month ${times(r.source.refusedMonth)}; ${refusedOther(r.source)}; boards found "not updating" ${times(r.stats.falseNotices)}, ${last.length} requests in the last hour`);
  }
});

test('sports out of season, whose odds answers come without the count (as the API sends them today): charged, counted by the site, never refused', async (t) => {
  const cases = [
    [PLANS.bench, 'mlb', true],
    [PLANS.bench, 'mlb,ncaaf', true],
    [PLANS.bench, 'nba,nfl,nhl,mlb', true, ['mlb']],
    [PLANS.rookie, 'nba,nfl,nhl,mlb', true, ['mlb']],
    [PLANS.rookie, 'mlb,ncaaf', false],
  ];
  for (const [plan, sports, props, empty = sports.split(',')] of cases) {
    const clock = { t: T0 };
    const source = planSource({ plan, clock, empty });
    const logs = [];
    const stats = await run({ env: { SPORTS: sports, PLAYER_PROPS: props ? 'on' : 'off' }, source, clock, from: T0, to: T0 + MONTH, log: (line) => logs.push(line) });
    const label = `${plan.name}, ${sports}, props ${props ? 'on' : 'off'}, out of season: ${empty}`;
    assert.equal(source.refusedMonth, 0, `${label}: refused for the month`);
    assert.equal(source.refusedMinute, 0, `${label}: refused for the minute`);
    assert.equal(stats.falseNotices, 0, label);
    assert.ok(!logs.some((line) => line.includes('Other programs')), `${label}: its own empty answers taken for another program`);
    const allEmpty = empty.length === sports.split(',').length;
    // with a sport in season its answers carry the count: the allowance is used as usual
    if (!allEmpty) assert.ok(source.spent >= 0.8 * plan.month, `${label}: used ${source.spent}`);
    // every answer without the count, and no props on the plan to bring it: under the smallest plan's 10,000
    if (allEmpty && !(props && plan.props)) assert.ok(source.spent <= 0.9 * 10_000 && logs.some((line) => line.includes('keeps under the smallest plan')), label);
    const first = sports.split(',')[0];
    t.diagnostic(`${label}: used ${source.spent} of ${plan.month.toLocaleString('en-US')}; ${first} odds every ${seconds(interval(source.calls, `/api/v1/${first}/odds`, T0, T0 + MONTH))}`);
  }
});

test('a sport that goes out of season mid-month: its answers stop carrying the count, the site counts them down itself, never refused', async (t) => {
  for (const plan of [PLANS.bench, PLANS.rookie]) {
    const clock = { t: T0 };
    const empty = [];
    const source = planSource({ plan, clock, empty });
    const env = { SPORTS: 'mlb', PLAYER_PROPS: 'off' };
    const first = await run({ env, source, clock, from: T0, to: T0 + 10 * DAY });
    empty.push('mlb'); // from day 10 every answer is empty and without the count
    const rest = await run({ env, source, clock, from: T0 + 10 * DAY, to: T0 + MONTH, poller: first.poller });
    assert.equal(source.refusedMonth + source.refusedMinute, 0, plan.name);
    assert.equal(first.falseNotices + rest.falseNotices, 0, plan.name);
    t.diagnostic(`${plan.name}, mlb out of season from day 10: used ${source.used} of ${plan.month.toLocaleString('en-US')}, ${source.calls.filter((c) => c.at >= T0 + 10 * DAY).length} requests after day 10`);
  }
});

test('restarted every hour for a day: one request at each start, the pace from its answer, no burst', async (t) => {
  const plan = PLANS.bench;
  const clock = { t: T0 };
  const source = planSource({ plan, clock, left: 6000, resetAt: T0 + 15 * DAY });
  const env = { SPORTS: SPORTS[8], PLAYER_PROPS: 'on' };
  let falseNotices = 0;
  for (let hour = 0; hour < 24; hour++) falseNotices += (await run({ env, source, clock, from: T0 + hour * 3600_000, to: T0 + (hour + 1) * 3600_000 })).falseNotices;
  assert.equal(falseNotices, 0);
  const steady = planSource({ plan, clock: (clock.t = T0, clock), left: 6000, resetAt: T0 + 15 * DAY });
  await run({ env, source: steady, clock, from: T0, to: T0 + DAY });
  assert.equal(source.refusedMonth + source.refusedMinute, 0);
  const most = { 2: busiest(source.calls, 2000), 5: busiest(source.calls, 5000), 60: busiest(source.calls, 60_000) };
  assert.deepEqual(most, { 2: 1, 5: 1, 60: 2 });
  // 24 restarts cost at most 24 extra requests in the day; the pace pays them back
  assert.ok(source.spent <= steady.spent + 24, `${source.spent} with restarts, ${steady.spent} without`);
  t.diagnostic(`restarted hourly: ${source.spent} requests in the day (busiest 2 s ${most[2]}, 5 s ${most[5]}, 60 s ${most[60]}); not restarted: ${steady.spent}`);
});

test('a slow data source (14 s answers for 3 minutes, then quick): one request at a time, and no lasting bunching', async (t) => {
  const clock = { t: T0 };
  const source = planSource({ plan: PLANS.hof, clock, delay: (at) => (at < T0 + 180_000 ? 14_000 : 50) });
  await run({ env: { SPORTS: SPORTS[8] }, source, clock, from: T0, to: T0 + 30 * 60_000 });
  const calls = source.calls;
  const after = calls.filter((c) => c.at >= T0 + 20 * 60_000);
  const most = { 2: busiest(calls, 2000), 5: busiest(calls, 5000), 60: busiest(calls, 60_000) };
  const steady = { 2: busiest(after, 2000), 5: busiest(after, 5000), 60: busiest(after, 60_000) };
  // the settings: 8 x (2 + 2/3) = 21.3 a minute, one every 2.8 s; requests never leave closer than 2.25 s
  assert.ok(Math.min(...calls.slice(1).map((c, i) => c.at - calls[i].at)) >= 2250);
  assert.deepEqual(most, { 2: 1, 5: 3, 60: 22 });
  assert.ok(steady[60] <= 23 && steady[5] <= 3 && steady[2] === 1, JSON.stringify(steady));
  t.diagnostic(`whole run: busiest 2 s ${most[2]}, 5 s ${most[5]}, 60 s ${most[60]}; from minute 20: 2 s ${steady[2]}, 5 s ${steady[5]}, 60 s ${steady[60]}`);
});

test('"not updating" follows the pace: 2.5 times the interval late, never sooner than 3 minutes; hidden an hour later', () => {
  const at = T0;
  const entry = (every, fetchedEvery = every) => ({ at, every, fetchedEvery, data: { feedStale: false }, paused: null });
  const state = (e, ageS) => freshness(e, at + ageS * 1000);
  // a sport refreshed every 5 minutes: late after 12.5 minutes, not before
  assert.equal(state(entry(300_000), 700).state, 'fresh');
  assert.equal(state(entry(300_000), 760).state, 'stale');
  // refreshed every 30 s: the 3-minute floor
  assert.equal(state(entry(30_000), 170).state, 'fresh');
  assert.equal(state(entry(30_000), 190).state, 'stale');
  // the pace sped up after this fetch: judged against the slower one it was fetched at
  assert.equal(state(entry(30_000, 300_000), 700).state, 'fresh');
  // nothing being fetched (the month is used up): the pace it was fetched at counts
  assert.equal(state(entry(Infinity, 300_000), 700).state, 'fresh');
  // prices are hidden an hour after they became late
  assert.equal(state(entry(300_000), 750 + 3599).gone, false);
  assert.equal(state(entry(300_000), 750 + 3601).gone, true);
  // the feed calling itself stale, or a pause, is "not updating" at once
  assert.equal(freshness({ ...entry(300_000), data: { feedStale: true } }, at + 1000).state, 'stale');
  assert.equal(freshness({ ...entry(300_000), paused: 'rate_limited' }, at + 1000).state, 'stale');
});

test('a game has started from its start time on, to the millisecond', () => {
  assert.equal(started({ live: false, start: T0 }, T0 - 1), false);
  assert.equal(started({ live: false, start: T0 }, T0), true);
  assert.equal(started({ live: true, start: T0 }, T0 - DAY), true);
});

test('a week of server errors before the reset on Bench: each is charged, the site counts it, and the month is never refused', async (t) => {
  for (const days of [1, 3, 7]) {
    const clock = { t: T0 };
    const fail = (at, path) => path === '/api/v1/nba/odds' && at >= T0 + MONTH - days * DAY;
    const source = planSource({ plan: PLANS.bench, clock, empty: ['mlb', 'nhl'], fail });
    await run({ env: { SPORTS: 'nba,mlb,nhl', PLAYER_PROPS: 'off' }, source, clock, from: T0, to: T0 + MONTH - 1000 });
    const span = `${days} ${days === 1 ? 'day' : 'days'}`;
    assert.equal(source.refusedMonth, 0, `${span} of 500s`);
    t.diagnostic(`${span} of 500s on nba odds (mlb, nhl out of season): used ${source.used.toLocaleString('en-US')} of 10,000, refused ${source.refusedMonth}`);
  }
});

test('this server\'s clock 5 minutes fast for 3 days (Bench and Rookie, 4 sports, player props on): with the answers\' Date header, no board says "not updating"; without it, they do', async (t) => {
  for (const plan of [PLANS.bench, PLANS.rookie]) {
    for (const dated of [true, false]) {
      const clock = { t: T0 };
      const source = planSource({ plan, clock, dated });
      const stats = await run({ env: { SPORTS: SPORTS[4], PLAYER_PROPS: 'on' }, source, clock, from: T0, to: T0 + 3 * DAY, skew: 300_000 });
      assert.equal(source.refusedMonth + source.refusedMinute, 0);
      if (dated) assert.equal(stats.falseNotices, 0, `${plan.name}`);
      else assert.ok(stats.falseNotices > 0, `${plan.name}: without a Date, the arrival time stands in`);
      t.diagnostic(`${plan.name}, ${dated ? 'with' : 'without'} the Date header: boards found "not updating" ${stats.falseNotices} of ${stats.checks} times`);
    }
  }
});

test('the server clock ahead of the data source\'s at the reset: the request kept back stays kept back, and no false pause lasts', async (t) => {
  for (const skew of [5_000, 60_000]) {
    const clock = { t: T0 };
    const resetAt = T0 + 3 * DAY;
    const source = planSource({ plan: PLANS.bench, clock, left: 1000, resetAt });
    const stats = await run({ env: { SPORTS: SPORTS[4], PLAYER_PROPS: 'off' }, source, clock, from: T0, to: resetAt + 2 * 60_000, skew });
    // within the 30 s margin the request kept back is never spent; past it, one is
    if (skew <= 30_000) assert.ok(source.months[0] <= 9_999, `${skew / 1000} s: the month ended with ${source.months[0]} used`);
    assert.equal(stats.poller.paused(), null, `${skew / 1000} s`);
    t.diagnostic(`server clock ${skew / 1000} s ahead: the month ended with ${source.months[0].toLocaleString('en-US')} of 10,000 used, ${source.refusedMonth} refused; paused 2 min after the reset: ${stats.poller.paused()}`);
  }
});

test('a move to a smaller plan on day 2 (MVP to Rookie): not taken for another program, so what is left is spent, never refused', async (t) => {
  const plan = { ...PLANS.mvp };
  const clock = { t: T0 };
  const source = planSource({ plan, clock });
  const env = { SPORTS: SPORTS[8], PLAYER_PROPS: 'on' };
  const first = await run({ env, source, clock, from: T0, to: T0 + 2 * DAY });
  const usedAtChange = source.used;
  Object.assign(plan, { month: PLANS.rookie.month, minute: PLANS.rookie.minute });
  await run({ env, source, clock, from: T0 + 2 * DAY, to: T0 + MONTH - 1000, poller: first.poller });
  const room = PLANS.rookie.month - usedAtChange;
  const spent = source.used - usedAtChange;
  assert.equal(source.refusedMonth + source.refusedMinute, 0);
  assert.ok(spent >= 0.9 * room, `spent ${spent} of the ${room} left`);
  t.diagnostic(`MVP to Rookie on day 2: ${usedAtChange.toLocaleString('en-US')} used at the change; spent ${spent.toLocaleString('en-US')} of the ${room.toLocaleString('en-US')} left (${((100 * spent) / room).toFixed(1)}%), refused 0`);
});

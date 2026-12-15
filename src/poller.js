// The poller: the only code that asks the data source for anything.
//
// It fetches each sport's odds and player props and keeps the latest answer in memory. Pages
// are drawn from that memory, so a visitor never causes a request upstream. Requests go out
// one at a time from a single queue: never two in flight, and never closer together than
// 0.8 times the average spacing the pace allows. The pace is the settings', slowed when the
// data plan's monthly allowance needs it (see pace.js).

import { normalizeOdds, normalizeProps, sentAt, time } from './normalize.js';
import { readAllowance, allowedRate, othersSpend, stretch, every, EMPTY_SLOWER, BLIND_RATE, OTHERS_MOST, LONGEST_MONTH_MS } from './pace.js';

export const NO_ADD_ON = 'no_owls_data'; // the data service's answer on a server without the Owls data add-on
export const MONTH_USED = 'monthly_allowance_used'; // why requests are paused, as /healthz says it
export const RATE_LIMITED = 'rate_limited';
const PROPS_RECHECK_MS = 15 * 60_000; // how often to ask again after "your plan has no props"
const MONTH_RECHECK_MS = 15 * 60_000; // how often to ask again once the monthly allowance is used up
// The data source's clock may be a little behind the server's. From the reset by the server's
// clock the old month's count holds this much longer (the request kept back stays kept back),
// and for RESET_SKEW_MS after it a "still used up" is asked again every RESET_RECHECK_MS.
const RESET_MARGIN_MS = 30_000;
const RESET_SKEW_MS = 5 * 60_000;
const RESET_RECHECK_MS = 30_000;
const RESET_RECHECKS = RESET_SKEW_MS / RESET_RECHECK_MS; // at most this many of them in one pause
const STUCK_MS = 3600_000; // no room left this far from the reset pauses as a used-up month (see hasRoom)
const LONGEST_WAIT_MS = 5 * 60_000; // the longest backoff after failures, unless the pace is slower
const LONGEST_PAUSE_MS = 60 * 60_000; // the longest Retry-After that is honoured
const CONCURRENT = 'CONCURRENCY_LIMIT'; // a 429 because another request on the key was in flight
const GATE = 1.25; // requests may leave at up to 1.25 times the average rate, never faster
const TICK_MS = 250;

// `gate` is how much faster than the average pace two requests may follow each other: the
// tests of the pages set it to Infinity so the site fills at once on their stopped clock.
export function createPoller({ config, get, now = Date.now, log = console.log, gate = GATE }) {
  // cache[sport].odds / cache[sport].props:
  //   data          the normalized answer, or null if none yet
  //   at            when that data was current (ms), 0 if never
  //   triedAt       when the last request finished (ms), 0 if never
  //   error         null, or { code, status, since } while requests are failing
  //   refused       props only: the data plan does not include player props
  //   every         the current interval between two fetches (ms); Infinity while not fetched
  //   fetchedEvery  the interval when the data was fetched
  //   paused        MONTH_USED while the monthly allowance is used up, else null
  const cache = {};
  const jobs = [];
  for (const sport of config.sports) cache[sport] = { odds: slot(config.oddsSeconds), props: slot(config.props ? config.propsSeconds : Infinity) };
  for (const sport of config.sports) jobs.push(job(sport, 'odds', config.oddsSeconds));
  if (config.props) for (const sport of config.sports) jobs.push(job(sport, 'props', config.propsSeconds));

  let allowance = null; // the last { left, resetAt } the data source sent
  let lastStart = -Infinity; // when the last paced request left
  let pausedUntil = -Infinity; // after a 429 for too many requests a minute
  let rateLimited = 0;
  let monthUsed = null; // { resetAt, checkAt, failed, early, short, kept } while the monthly allowance is used up
  let propsRefused = null; // { checker, checkAt } while the data plan has no player props
  let spent = 0; // requests that reached the data source since the site started (see charges())
  let charged = 0; // of those, the ones the allowance counted
  let others = { rate: 0, watch: null, day: false }; // what other programs on the same key spend
  let loggedFactor = null;
  let busy = false;
  let timer = null;
  let lastTick = -Infinity;
  const said = new Set(); // facts about the whole server that are logged once, not once per sport

  // The pace right now: how much every interval is stretched, the requests a millisecond that
  // leaves, and the requests a millisecond the allowance can pay for. A sport whose last answer
  // had no games counts at its slower pace.
  function pace(t) {
    const wanted = jobs.filter(active).reduce((sum, j) => sum + 1 / base(j), 0);
    if (monthUsed) return { factor: Infinity, rate: 0, allowed: 0 };
    let allowed;
    if (!current(t)) allowed = blind() ? BLIND_RATE : Infinity;
    else if (t < allowance.resetAt) allowed = allowedRate(allowance, t, others.rate, othersMost());
    // Just after the reset by this server's clock: the count may still be the old month's.
    else allowed = allowance.left > 1 ? Infinity : 0;
    return { factor: stretch(wanted, allowed), rate: Math.min(wanted, allowed), allowed };
  }
  const active = (j) => j.kind === 'odds' || !propsRefused;
  const base = (j) => j.base * (j.empty ? EMPTY_SLOWER : 1);
  const current = (t) => allowance !== null && t < allowance.resetAt + RESET_MARGIN_MS;
  const othersMost = () => (others.day ? OTHERS_MOST.afterDay : OTHERS_MOST.firstDay);
  // Whether the allowance can pay for one more request before it starts again, with a tenth of
  // what is left and the last request kept back (the pace then sends it before the reset). When
  // it cannot and the month has more than an hour to go, the site pauses as if the month were
  // used up. Closer to the reset it only waits for it: every month that the allowance paces
  // runs down to the request kept back in its last minutes.
  const hasRoom = (t) => !current(t) || t >= allowance.resetAt || allowedRate(allowance, t, others.rate, othersMost()) > 0;
  const stuck = (t) => !hasRoom(t) && allowance.resetAt - t > STUCK_MS;
  // No count of this month is known, and every sport's last answer came empty and without one.
  const blind = () => jobs.filter(active).every((j) => j.blind);
  // After failures the pace holds for three tries, then halves each time, down to once every
  // five minutes (or the paced interval, if that is longer). Never before a Retry-After is up.
  const due = (j, p) => {
    const interval = base(j) * p.factor;
    return Math.max(j.notBefore, j.last + Math.min(interval * 2 ** Math.max(0, j.fails - 3), Math.max(interval, LONGEST_WAIT_MS)));
  };

  // Tells the pages the pace of each feed, and whether requests are paused.
  function publish(p) {
    for (const j of jobs) {
      const entry = cache[j.sport][j.kind];
      entry.every = active(j) ? base(j) * p.factor : Infinity;
      entry.paused = monthUsed ? MONTH_USED : null;
    }
  }

  // Starts the one request that is due, if any.
  async function tick() {
    const t = now();
    if (t < lastTick) stepBack(lastTick - t);
    lastTick = t;
    const p = pace(t);
    publish(p);
    if (busy || t < pausedUntil) return false;
    const pick = choose(t, p);
    if (!pick.job) return false;
    busy = true;
    if (pick.paced) lastStart = t;
    // Each sport keeps its own beat: a request that left a little late does not push the next
    // one later. One that is more than an interval behind starts a new beat. A retry after a
    // "one request at a time" refusal keeps the beat it was on.
    const { job } = pick;
    if (pick.retry) job.retryAt = Infinity;
    else {
      const planned = due(job, p);
      job.last = pick.paced && job.fails === 0 && t - planned < base(job) * p.factor ? planned : t;
      job.retried = false;
    }
    try {
      await run(job, pick.probe);
    } catch (error) {
      job.fails += 1;
      log(`[poller] ${job.sport} ${job.kind}: ${error.message}`);
    } finally {
      busy = false;
    }
    return true;
  }

  // Which request leaves now: { job }, or { at } when none may yet. A check that the plan has
  // player props again, or that the monthly allowance is back, spends nothing when the answer
  // is no, so it does not wait its turn.
  function choose(t, p) {
    if (monthUsed) {
      if (t < monthUsed.checkAt) return { at: monthUsed.checkAt };
      // A sport whose answers carry the count first: an empty answer cannot say the month is back.
      return { job: jobs.filter(active).sort((a, b) => a.blind - b.blind || a.last - b.last)[0], probe: true, paced: false };
    }
    // A request asked again after a "one at a time" refusal waits for the spacing the monthly
    // allowance needs (none when it is not what sets the pace), and never spends the request kept back.
    const retryGate = p.allowed > 0 ? lastStart + 1 / (gate * p.allowed) : Infinity;
    const retry = jobs.find((j) => active(j) && j.retryAt <= t);
    if (retry && t >= retryGate) return { job: retry, retry: true, paced: false };
    if (propsRefused && t >= propsRefused.checkAt) return { job: propsRefused.checker, probe: false, paced: false };
    let next = null;
    for (const j of jobs) if (active(j) && (!next || due(j, p) < due(next, p))) next = j;
    // Nothing left to plan with this month: the next request waits for the reset.
    const at = p.rate > 0 ? Math.max(due(next, p), lastStart + 1 / (gate * p.rate)) : allowance ? allowance.resetAt + RESET_MARGIN_MS : Infinity;
    if (t >= at) return { job: next, probe: false, paced: true };
    const retryAt = Math.max(retryGate, Math.min(...jobs.filter(active).map((j) => j.retryAt)));
    return { at: Math.min(at, propsRefused?.checkAt ?? Infinity, retryAt) };
  }

  // When the next request can leave (Infinity while one is out), for a simulation that jumps
  // from one request to the next instead of ticking every 250 ms.
  function nextAt() {
    const t = now();
    return busy ? Infinity : Math.max(pausedUntil, choose(t, pace(t)).at ?? t);
  }

  async function run(job, probe) {
    const entry = cache[job.sport][job.kind];
    const answer = await get(`/api/v1/${job.sport}/${job.kind}`);
    const t = now();
    entry.triedAt = t;
    const cached = answer.headers?.['x-owlet-cache'] === 'hit';
    // A 429 because another program on the key had a request in flight at the same moment (the
    // plan allows so many at once). The API charges it and sends no count with it.
    const concurrent = answer.status === 429 && (answer.json?.code === CONCURRENT || (answer.headers?.['x-ratelimit-remaining-month'] === undefined && answer.retryAfter !== null && answer.retryAfter <= 2 && typeof answer.json?.limit !== 'string'));
    const paid = !cached && charges(answer, concurrent);
    if (!cached && (paid || answer.status === 429)) spent += 1;
    if (paid) charged += 1;
    const read = readHeaders(answer, t, cached);
    // Charged without a count (an empty answer, a failure, that refusal): the site counts it itself.
    if (paid && !read && current(t) && Number.isFinite(allowance.left)) {
      allowance = { ...allowance, left: Math.max(0, allowance.left - 1) };
      if (!monthUsed && stuck(t)) monthGone(null, { json: null }, t);
    }
    if (propsRefused && job === propsRefused.checker) propsRefused.checkAt = t + PROPS_RECHECK_MS;
    const ok = answer.status === 200 && answer.json && answer.json.success !== false && answer.json.data;
    const data = ok ? (job.kind === 'odds' ? normalizeOdds : normalizeProps)(answer.json, { books: config.books, receivedAt: t, sent: sentAt(answer.headers, t) }) : null;
    if (data && !cached) job.blind = !read && data.games.length === 0;
    if (monthUsed && probe) checked(answer, read, concurrent, t);

    if (data) {
      entry.data = data;
      entry.at = data.at;
      entry.error = null;
      rateLimited = 0;
      job.fails = 0;
      job.empty = data.games.length === 0;
      said.delete(NO_ADD_ON);
      if (job.kind === 'props' && propsRefused) {
        // The plan has player props (again): every sport asks for them.
        propsRefused = null;
        said.delete('refused');
        for (const sport of config.sports) cache[sport].props.refused = false;
      }
      // The pace this answer sets, after the pause or the props refusal it may have ended.
      publish(pace(t));
      entry.fetchedEvery = entry.every;
      blindLine(t);
      return report(job, 'ok', `${data.games.length} games`);
    }

    if (concurrent) {
      // Asked again once, a second later, or later if the monthly allowance needs it (see choose()).
      if (!job.retried) Object.assign(job, { retried: true, retryAt: t + Math.max(1, answer.retryAfter ?? 1) * 1000 });
      if (!said.has(CONCURRENT)) log('[poller] The data service refused a request because another request on the same data key was being answered at that moment (the data plan allows only so many at once). The site asks once more, a second later or when the monthly allowance allows; nothing else waits.');
      said.add(CONCURRENT);
      return;
    }
    if (answer.status === 429) {
      if (refusedForMonth(answer)) return monthGone(entry, answer, t);
      // Too many requests a minute: stop everything for a while, longer each time, as long as the
      // source asks (up to an hour), then carry on at the usual pace.
      rateLimited += 1;
      const backoff = Math.min(30_000 * 2 ** (rateLimited - 1), LONGEST_WAIT_MS);
      const wait = Math.min(Math.max((answer.retryAfter ?? 0) * 1000, backoff), LONGEST_PAUSE_MS);
      pausedUntil = t + wait;
      entry.error = { code: RATE_LIMITED, status: 429, since: entry.error?.since ?? t };
      return report(job, RATE_LIMITED, `the data source answered 429 (too many requests a minute). Pausing every request for ${Math.round(wait / 1000)} s`);
    }
    if (job.kind === 'props' && answer.status === 403 && answer.json?.requiredTier) {
      // The data plan has no player props. That is so for every sport: one request every 15
      // minutes checks again, and no other sport asks meanwhile.
      propsRefused = { checker: job, checkAt: t + PROPS_RECHECK_MS };
      for (const sport of config.sports) Object.assign(cache[sport].props, { data: null, at: 0, triedAt: t, error: null, refused: true });
      report(job, 'refused', 'The data plan does not include player props (Rookie or higher does). Checking again every 15 minutes');
      publish(pace(t)); // the boards say at once how often odds now refresh
      blindLine(t);
      return;
    }

    job.fails += 1;
    // A short outage (503 with Retry-After): that sport waits as long as it is asked to.
    if (answer.retryAfter) job.notBefore = t + Math.min(answer.retryAfter * 1000, LONGEST_PAUSE_MS);
    const code = failure(answer);
    entry.error = { code, status: answer.status, since: entry.error?.since ?? t };
    return report(job, code, explain(code, answer, config));
  }

  // Every answer that says how much of the monthly allowance is left resets the pace.
  function readHeaders(answer, t, cached) {
    // Only answers and refusals carry the true count: an outage answer (503) says 0 left.
    if (answer.status !== 200 && answer.status !== 429) return null;
    const read = readAllowance(answer.headers, t);
    if (!read) return null;
    said.delete('blind');
    // The data service's 2-second cache replays the headers of the answer it kept: a count up
    // to 2 s older than one already seen. The lower of the two is the true one.
    if (cached && allowance && read.resetAt === allowance.resetAt && read.left > allowance.left) return read;
    allowance = read;
    if (!cached) others = othersSpend(others.watch, read, charged, t);
    if (!monthUsed && stuck(t)) monthGone(null, { json: null }, t);
    const p = pace(t);
    // A line for the owner when the pace changes by more than a fifth.
    if (Number.isFinite(p.factor) && (loggedFactor === null || Math.abs(Math.log(p.factor / loggedFactor)) > Math.log(1.2))) {
      loggedFactor = p.factor;
      const odds = every(config.oddsSeconds * 1000 * p.factor);
      const props = config.props && !propsRefused ? ` and player props ${every(config.propsSeconds * 1000 * p.factor)}` : '';
      const theirs = others.rate > 0 ? ` Other programs on the same key spend about ${Math.round(others.rate * 86_400_000).toLocaleString('en-US')} a day; the site leaves those for them.` : '';
      if (p.factor > 1) log(`[poller] ${read.left.toLocaleString('en-US')} ${read.left === 1 ? 'request' : 'requests'} left in the data plan's monthly allowance until ${stamp(read.resetAt)}. To make them last: each sport's odds ${odds}${props}.${theirs}`);
      else log(`[poller] The data plan's monthly allowance covers the pace in the settings: each sport's odds ${odds}${props}.`);
    }
    return read;
  }

  // A refusal because the month's (or the day's) allowance is used up, not the minute's.
  function refusedForMonth(answer) {
    const limit = answer.json?.limit ?? answer.json?.details?.limit;
    return limit === 'per-month' || limit === 'per-day' || (answer.retryAfter === null && allowance?.left === 0);
  }

  // The monthly allowance is used up: one line for the owner, then a check every 15 minutes.
  function monthGone(entry, answer, t) {
    if (entry) entry.error = { code: MONTH_USED, status: 429, since: entry.error?.since ?? t };
    if (monthUsed) return; // already paused: the check this answered has set the next one
    const left = current(t) ? allowance.left : 0;
    // Not refused, but what is left is too few to plan with: a check would spend one of those
    // requests, so none is sent before the month starts again (see checkAgain).
    const kept = !entry && left > 0;
    monthUsed = { resetAt: resetOf(answer, t), checkAt: Infinity, failed: 0, early: false, short: 0, kept };
    checkAgain(t, MONTH_RECHECK_MS);
    if (said.has(MONTH_USED)) return;
    said.add(MONTH_USED);
    const state = left > 0 ? `is down to ${left.toLocaleString('en-US')} ${left === 1 ? 'request' : 'requests'}, too few to plan with${others.rate > 0 ? ' beside what other programs on the same key spend' : ''}` : 'is used up';
    log(
      `[poller] The data plan's monthly request allowance ${state} (this site sent ${spent.toLocaleString('en-US')} ${spent === 1 ? 'request' : 'requests'} since it started). ` +
        `${Number.isFinite(monthUsed.resetAt) ? `It starts again at ${stamp(monthUsed.resetAt)}` : 'The data source did not say when it starts again'}. ` +
        (kept
          ? 'Until then the pages say prices are paused, and the site sends nothing, so as not to spend what is left; it asks again 30 seconds after the new month starts. If you move to a bigger plan, restart the site.'
          : 'Until then the pages say prices are paused, and the site asks once every 15 minutes.'),
    );
  }
  // The reset a refusal gives, if it can be this month's; else the one the last count gave.
  function resetOf(answer, t) {
    const at = time(answer.json?.resetAt ?? answer.json?.details?.resetAt);
    return Number.isFinite(at) && at - t <= LONGEST_MONTH_MS ? at : (allowance?.resetAt ?? Infinity);
  }

  // The answer to a check whether the monthly allowance is back.
  function checked(answer, read, concurrent, t) {
    monthUsed.kept = false;
    // Refused for the month (or the day): still used up, also when this server's clock says the
    // new month has begun (the data source's clock is behind).
    const refused = answer.status === 429 && !concurrent && refusedForMonth(answer);
    // The data source's limits let this request through (it refuses one for another request in
    // flight only after them): the month has room, unless the last count left none this month.
    const through = answer.status === 200 || concurrent;
    if (!refused && (read || through) && hasRoom(t)) return monthBack(t);
    if (read || refused) {
      // Still used up.
      monthUsed.resetAt = read ? allowance.resetAt : resetOf(answer, t);
      monthUsed.failed = 0;
      return checkAgain(t, MONTH_RECHECK_MS);
    }
    if (through) {
      // Let through, but without the count, while the last count said there is no room this
      // month (a bigger plan?): the check goes at once to a sport whose answers carry the count.
      if (jobs.some((j) => active(j) && !j.blind)) monthUsed.checkAt = t + (concurrent ? 1000 : 0);
      else checkAgain(t, MONTH_RECHECK_MS);
      return;
    }
    // The check itself failed (the data source briefly unavailable, or no answer): again when the
    // source says, or in 30 s; after two failures in a row, twice as long each time.
    const backoff = RESET_RECHECK_MS * 2 ** Math.max(0, monthUsed.failed - 1);
    checkAgain(t, Math.min(Math.max(answer.retryAfter ? answer.retryAfter * 1000 : 0, monthUsed.failed ? backoff : 0) || RESET_RECHECK_MS, MONTH_RECHECK_MS));
    monthUsed.failed += 1;
  }

  // When to check again: `wait` from now, but sooner at the reset the data source gave (30 s
  // after it), once a pause: a source whose reset keeps moving is not asked every 30 s. While
  // the requests left are kept, only then. Once that reset has passed by the server's clock, the
  // source's clock is behind: for 5 minutes after it, never more than 30 s apart (at most 10
  // times a pause).
  function checkAgain(t, wait) {
    const after = monthUsed.resetAt + RESET_MARGIN_MS;
    let next = t + wait;
    if (t < after) {
      if (monthUsed.kept || (!monthUsed.early && after < next)) Object.assign(monthUsed, { early: true, checkAt: after });
      else monthUsed.checkAt = next;
      return;
    }
    if (t < monthUsed.resetAt + RESET_SKEW_MS && monthUsed.short < RESET_RECHECKS && wait > RESET_RECHECK_MS) {
      next = t + RESET_RECHECK_MS;
      monthUsed.short += 1;
    }
    monthUsed.checkAt = next;
  }

  // One line for the owner while no answer has said what is left (see BLIND_RATE in pace.js).
  function blindLine(t) {
    if (current(t) || !blind() || said.has('blind')) return;
    said.add('blind');
    const p = pace(t);
    log(`[poller] No answer has said how much of the data plan's monthly allowance is left: the data service leaves the count out when a sport has no games. Until one does, the site keeps under the smallest plan's 10,000 requests a month: each sport's odds ${every(config.oddsSeconds * 1000 * EMPTY_SLOWER * p.factor)}.`);
  }

  // The server's clock went back (a time sync, a resumed machine): everything the site has
  // scheduled moves back with it, so nothing waits for the size of the step.
  function stepBack(by) {
    for (const j of jobs) Object.assign(j, { last: j.last - by, notBefore: j.notBefore - by, retryAt: j.retryAt - by });
    lastStart -= by;
    pausedUntil -= by;
    if (monthUsed) monthUsed.checkAt -= by;
    if (propsRefused) propsRefused.checkAt -= by;
    if (others.watch) others.watch = { ...others.watch, at: others.watch.at - by, last: { ...others.watch.last, at: others.watch.last.at - by } };
    for (const sport of config.sports) {
      for (const kind of ['odds', 'props']) {
        const entry = cache[sport][kind];
        if (entry.at) entry.at -= by;
        if (entry.triedAt) entry.triedAt -= by;
        if (entry.error) entry.error = { ...entry.error, since: entry.error.since - by };
      }
    }
    if (by >= 1000) log(`[poller] The server's clock went back ${Math.round(by / 1000)} s; the site's schedule moved back with it.`);
  }

  function monthBack(t) {
    monthUsed = null;
    // Let through after the reset: the data source's new month has begun, so the count kept from
    // the old one says nothing now (the next answer that carries one sets the pace again).
    if (allowance && t >= allowance.resetAt) allowance = null;
    said.delete(MONTH_USED);
    for (const sport of config.sports) for (const kind of ['odds', 'props']) if (cache[sport][kind].error?.code === MONTH_USED) cache[sport][kind].error = null;
    loggedFactor = null;
    log('[poller] The monthly allowance is available again: prices update again.');
  }

  // One log line when a sport's state changes, not one every 30 seconds. "No data add-on" and
  // "no player props in the plan" are true of the whole server: one line, not one per sport.
  function report(job, state, detail) {
    if (job.state === state) return;
    job.state = state;
    if (state === NO_ADD_ON || state === 'refused') {
      if (!said.has(state)) log(`[poller] ${detail}.`);
      said.add(state);
      return;
    }
    log(`[poller] ${job.sport} ${job.kind}: ${state === 'ok' ? `ok, ${detail}` : detail}.`);
  }

  function start() {
    const count = config.sports.length;
    const perMinute = (count * 60) / config.oddsSeconds + (config.props ? (count * 60) / config.propsSeconds : 0);
    log(
      `[poller] ${count} ${count === 1 ? 'sport' : 'sports'} (${config.sports.join(', ')}) from ${config.source.label}: ` +
        `at the fastest, odds every ${config.oddsSeconds} s${config.props ? ` and player props every ${config.propsSeconds} s` : ' (player props off)'} = ${perMinute.toFixed(1)} requests a minute. ` +
        'Slower when the data plan\'s monthly allowance needs it.',
    );
    timer = setInterval(tick, TICK_MS);
    tick();
  }

  function stop() {
    clearInterval(timer);
  }

  // For /healthz: why requests are paused, if they are.
  const paused = () => (monthUsed ? MONTH_USED : now() < pausedUntil ? RATE_LIMITED : null);

  // For the tests: what the site has sent and what the allowance charged for, since it started.
  const counts = () => ({ spent, charged });

  return { cache, start, stop, tick, paused, nextAt, counts };
}

const job = (sport, kind, seconds) => ({ sport, kind, base: seconds * 1000, last: -Infinity, fails: 0, empty: false, blind: false, notBefore: -Infinity, retryAt: Infinity, retried: false, state: '' });
const slot = (seconds) => ({ data: null, at: 0, triedAt: 0, error: null, refused: false, every: seconds * 1000, fetchedEvery: 0, paused: null });
const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

// Whether the data source counted this answer against the monthly allowance. It counts every
// request that gets through its limits, a failure too (it charges a 500 before sending it). It
// does not count its refusals (a plan without player props, a request without a key, too many
// for the minute, day or month, its limiter down) or what the data service on the server
// answers itself (no data add-on, the source unreachable), nor a request the data service never
// took. A request with no answer may have reached the source, so it counts: the next answer
// with the count puts it right.
function charges(answer, concurrent) {
  const { status } = answer;
  if (status === 0) return answer.reason !== 'ECONNREFUSED';
  if (status === 401 || status === 502) return false;
  if (status === 403) return !answer.json?.requiredTier;
  if (status === 429) return concurrent;
  if (status === 503) return !(answer.json?.limit === 'system' || answer.json?.error === NO_ADD_ON);
  return true;
}

function failure(answer) {
  if (answer.status === 0) return 'unreachable';
  if (answer.status === 503 && answer.json?.error === NO_ADD_ON) return NO_ADD_ON;
  if (answer.status === 401) return 'unauthorized';
  if (answer.status === 200) return 'bad_answer';
  return `http_${answer.status}`;
}

function explain(code, answer, config) {
  if (code === 'unreachable') return `cannot reach ${config.source.label} (${answer.reason ?? 'no answer'})`;
  if (code === NO_ADD_ON) return 'No Owls data on this server: the data service says this server was ordered without the data add-on, which is chosen when a server is ordered at owlets.app. The site shows no prices until it has data';
  if (code === 'unauthorized') return 'the data source asked for a key (401). This site reads the Owls data service on the server, which needs none';
  if (code === 'bad_answer') return 'the data source sent an answer this site cannot read';
  return `the data source answered ${answer.status}`;
}

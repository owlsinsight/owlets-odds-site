// How often the site may ask for data. ODDS_SECONDS and PROPS_SECONDS set the fastest pace;
// the data plan's monthly request allowance can only slow it down.
//
// Most answers from the data source carry how many requests are left this month and when the
// count starts again; an empty answer (a sport out of season) is charged but carries no count,
// so the site counts those itself. From that the site works out how many requests a minute
// would last until then, keeping back a tenth of what is left, and stretches every interval by
// the same factor when the settings would ask for more. It is worked out again after every
// answer, so a new month, a new plan or another program using the same allowance is followed.

export const RESERVE = 0.1; // the share of what is left that the site does not plan to spend
export const EMPTY_SLOWER = 4; // a sport whose last answer had no games is asked 4 times less often
// While no answer has said what is left (every sport out of season, so every answer comes
// without the count), the site keeps under the smallest plan's 10,000 requests a month: a
// tenth in reserve, spread over the longest month.
export const BLIND_RATE = ((1 - RESERVE) * 10_000) / (31 * 86_400_000);
// What other programs on the same key are left, at most: half of what is left until they have
// been watched for a day, nine tenths after.
export const OTHERS_MOST = { firstDay: 0.5, afterDay: 0.9 };

// The allowance in one answer's headers: { left, resetAt }, with Infinity for a plan without a
// monthly limit, or null when the answer does not say (then the settings alone set the pace).
// A reset further off than the longest month cannot be this month's: it is not believed.
export function readAllowance(headers, now) {
  const left = headers?.['x-ratelimit-remaining-month'];
  const reset = headers?.['x-ratelimit-reset-month'];
  if (left === 'unlimited') return { left: Infinity, resetAt: Infinity };
  const resetAt = Date.parse(reset);
  if (!/^\d{1,12}$/.test(left ?? '') || !Number.isFinite(resetAt) || resetAt - now > LONGEST_MONTH_MS) return null;
  return { left: Number(left), resetAt };
}
export const LONGEST_MONTH_MS = 32 * 86_400_000;

// Requests a millisecond the allowance can pay for until it resets. It leaves what other
// programs on the same key spend at `othersRate` until then (at most the share `othersMost` of
// what is left), and keeps back a tenth of the rest and the last request, so the site never
// uses the allowance up. Infinity when the allowance sets no limit (or is from a month that
// has ended).
export function allowedRate(allowance, now, othersRate = 0, othersMost = OTHERS_MOST.firstDay) {
  if (!allowance || allowance.left === Infinity || now >= allowance.resetAt) return Infinity;
  const until = allowance.resetAt - now;
  const theirs = Math.min(othersRate * until, allowance.left * othersMost);
  return Math.max(0, (1 - RESERVE) * (allowance.left - theirs) - 1) / until;
}

// What other programs on the same key spend, in requests a millisecond: the fall in the count
// left that this site's own requests do not explain, over the time watched (a day at least,
// so one busy hour is not taken for the month). Starts again with a new month, a bigger
// allowance, or a smaller one: a count that fell faster since the last answer than any plan
// lets a key spend is a plan change, not other programs. `watch` is this function's own
// memory: pass the object it returned last time. `day` is true once they have been watched
// for a whole day.
export function othersSpend(watch, read, mine, now) {
  if (!read || read.left === Infinity) return { rate: 0, watch: null, day: false };
  const here = { left: read.left, mine, at: now };
  const same = watch && watch.resetAt === read.resetAt;
  const theirs = same ? watch.left - read.left - (mine - watch.mine) : -1;
  const sinceLast = same ? watch.last.left - read.left - (mine - watch.last.mine) : 0;
  if (theirs < 0 || sinceLast > MOST_A_MINUTE * Math.max(1, (now - watch.last.at) / 60_000)) {
    return { rate: 0, watch: { resetAt: read.resetAt, ...here, last: here }, day: false };
  }
  return { rate: theirs / Math.max(now - watch.at, OTHERS_WINDOW_MS), watch: { ...watch, last: here }, day: now - watch.at >= OTHERS_WINDOW_MS };
}
const OTHERS_WINDOW_MS = 86_400_000;
const MOST_A_MINUTE = 1_000; // the most requests any plan lets a key spend in a minute (Hall of Fame's limit)

// How much longer than the settings ask every interval has to be: 1, or more.
// `wanted` is the requests a millisecond the settings ask for.
export const stretch = (wanted, allowed) => (wanted > allowed ? wanted / allowed : 1);

// "about every 30 seconds", "about every 3 minutes", "about every 2 hours".
export function every(ms) {
  if (!Number.isFinite(ms)) return null;
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 120) return `about every ${s} seconds`;
  const min = Math.round(s / 60);
  if (min < 120) return `about every ${min} minutes`;
  const h = Math.round(min / 60);
  return h < 48 ? `about every ${h} hours` : `about every ${Math.round(h / 24)} days`;
}

// A small per-visitor request limit, so the board cannot be pulled as a bulk feed.
//
// Token bucket: each address may make `perMinute` page requests in a burst, and earns them
// back at `perMinute` a minute. A page that refreshes itself every 15 seconds uses 4 a minute.

const TIDY_ABOVE = 5000; // addresses remembered before old ones are dropped
const MOST = 50_000; // never remember more than this many

export function createLimiter({ perMinute, now = Date.now }) {
  const buckets = new Map(); // address -> { tokens, at }
  const perMs = perMinute / 60_000;
  let tidied = 0;

  // Returns 0 when the request may go ahead, or the seconds to wait.
  function wait(address) {
    const t = now();
    const bucket = buckets.get(address) ?? { tokens: perMinute, at: t };
    bucket.tokens = Math.min(perMinute, bucket.tokens + (t - bucket.at) * perMs);
    bucket.at = t;
    buckets.set(address, bucket);
    if (buckets.size > TIDY_ABOVE && t - tidied > 1000) tidy(t);
    if (bucket.tokens < 1) return Math.ceil((1 - bucket.tokens) / perMs / 1000);
    bucket.tokens -= 1;
    return 0;
  }
  wait.size = () => buckets.size; // addresses remembered, for the tests
  return wait;

  // Drop addresses not seen for a minute: by then their bucket is full again anyway.
  function tidy(t) {
    tidied = t;
    for (const [address, bucket] of buckets) if (t - bucket.at > 60_000) buckets.delete(address);
    if (buckets.size > MOST) buckets.clear();
  }
}

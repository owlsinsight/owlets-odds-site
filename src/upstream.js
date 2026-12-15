// The one place that talks to the data source: the Owls data service on this machine.
//
// Plain node:http on purpose: the request carries exactly the headers written here and nothing
// a browser would add (the data service refuses browser-style requests). There is no key here:
// the data service holds it and adds it. It asks for plain bytes: the data service never
// compresses what it sends back, so there is nothing to decode.

import http from 'node:http';

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 32 * 1024 * 1024; // the largest answer accepted
// The answer headers the poller reads: the plan's request allowance, and whether the data
// service answered from its 2-second cache (such an answer spent nothing).
const KEPT = ['x-ratelimit-remaining-month', 'x-ratelimit-reset-month', 'x-ratelimit-remaining-minute', 'x-owlet-cache', 'date', 'age'];

// Returns get(path) -> { status, json, retryAfter, headers, reason }. It never throws and
// always settles: status 0 means the source could not be reached or the answer was not
// complete, and `reason` says why.
export function createUpstream({ baseUrl, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES }) {
  const base = new URL(baseUrl);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const headers = { accept: 'application/json', 'accept-encoding': 'identity', 'user-agent': 'owlets-odds-site/1' };

  function get(path) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (answer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ status: 0, json: null, retryAfter: null, headers: {}, reason: null, ...answer });
      };
      // Every way an answer can go wrong ends here: the promise settles and the socket is dropped.
      const fail = (reason) => {
        done({ reason });
        request.destroy();
      };
      const request = http.request(new URL(path, base), { method: 'GET', agent, headers }, (response) => {
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) fail('answer too large');
          else chunks.push(chunk);
        });
        // The connection closed before the whole answer arrived ("aborted" in Node's words).
        response.on('error', () => fail('the answer was cut off'));
        response.on('close', () => {
          if (!response.complete) fail('the answer was cut off');
        });
        response.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            /* an answer that is not JSON keeps json null */
          }
          const retryAfter = Number(response.headers['retry-after']);
          const kept = Object.fromEntries(KEPT.filter((name) => typeof response.headers[name] === 'string').map((name) => [name, response.headers[name]]));
          done({ status: response.statusCode, json, retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null, headers: kept });
        });
      });
      const timer = setTimeout(() => fail(`no answer in ${Math.round(timeoutMs / 1000)} seconds`), timeoutMs);
      request.on('error', (error) => done({ reason: error.code || error.message }));
      request.end();
    });
  }
  get.close = () => agent.destroy(); // drops the kept-open connection when the site shuts down
  return get;
}

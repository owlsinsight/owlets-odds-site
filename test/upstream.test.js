// The data client against answers that go wrong in every way a socket can: each one must
// settle (a request that never settles would stop the poller for good, since it sends one at
// a time), say why, and leave the client able to ask again.

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import zlib from 'node:zlib';
import { createUpstream } from '../src/upstream.js';
import { listenLocal } from './helpers.js';

const GOOD = JSON.stringify({ success: true, data: {} });

// A pretend data source that writes raw bytes. `answer(socket, request, n)` decides what the
// n-th request gets; `requests` keeps each request's head as text.
async function rawSource(answer) {
  const requests = [];
  const sockets = new Set();
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let head = '';
    socket.on('data', (chunk) => {
      head += chunk;
      while (head.includes('\r\n\r\n')) {
        const request = head.slice(0, head.indexOf('\r\n\r\n'));
        head = head.slice(head.indexOf('\r\n\r\n') + 4);
        requests.push(request);
        answer(socket, request, requests.length);
      }
    });
  });
  const port = await listenLocal(server);
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    connections: () => connections,
    close: () => new Promise((resolve) => (sockets.forEach((s) => s.destroy()), server.close(resolve))),
  };
}
const reply = (socket, body, head = []) => socket.write(['HTTP/1.1 200 OK', 'Content-Type: application/json', `Content-Length: ${Buffer.byteLength(body)}`, ...head, '', ''].join('\r\n') + body);

async function timed(promise) {
  const start = Date.now();
  const answer = await promise;
  return { ...answer, ms: Date.now() - start };
}

test('it asks for plain bytes, and a compressed answer is not decoded: it is an answer it cannot read', { timeout: 5000 }, async () => {
  const source = await rawSource((socket) => {
    const body = zlib.gzipSync(GOOD);
    socket.write(['HTTP/1.1 200 OK', 'Content-Encoding: gzip', `Content-Length: ${body.length}`, '', ''].join('\r\n'));
    socket.write(body);
  });
  const get = createUpstream({ baseUrl: source.url });
  try {
    const answer = await get('/api/v1/nba/odds');
    assert.match(source.requests[0], /\r\naccept-encoding: identity\r\n/i);
    assert.equal(answer.status, 200);
    assert.equal(answer.json, null);
  } finally {
    get.close();
    await source.close();
  }
});

test('an answer cut off halfway settles at once, says so, and the next request goes through', { timeout: 5000 }, async () => {
  const source = await rawSource((socket, request, n) => {
    if (n === 1) {
      // promises 1,000 bytes, sends 12, then hangs up
      socket.write(['HTTP/1.1 200 OK', 'Content-Length: 1000', '', ''].join('\r\n') + '{"success":t');
      setTimeout(() => socket.destroy(), 20);
    } else if (n === 2) {
      // a chunked answer that stops inside a chunk
      socket.write(['HTTP/1.1 200 OK', 'Transfer-Encoding: chunked', '', ''].join('\r\n') + '400\r\n{"success":true');
      setTimeout(() => socket.destroy(), 20);
    } else reply(socket, GOOD);
  });
  const get = createUpstream({ baseUrl: source.url });
  try {
    for (let i = 0; i < 2; i++) {
      const cut = await timed(get('/api/v1/nba/odds'));
      assert.equal(cut.status, 0);
      assert.equal(cut.reason, 'the answer was cut off');
      assert.ok(cut.ms < 1000, `${cut.ms} ms`);
    }
    const next = await get('/api/v1/nba/odds');
    assert.equal(next.status, 200);
    assert.deepEqual(next.json, { success: true, data: {} });
  } finally {
    get.close();
    await source.close();
  }
});

test('a source that never answers, or switches protocols, settles at the time limit, and the next request goes through', { timeout: 10_000 }, async () => {
  const source = await rawSource((socket, request, n) => {
    if (n === 1) return; // silence
    if (n === 2) return socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    if (n === 3) return socket.write('HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\n{"succ'); // a trickle that stops
    reply(socket, GOOD);
  });
  const get = createUpstream({ baseUrl: source.url, timeoutMs: 400 });
  try {
    for (let i = 0; i < 3; i++) {
      const stuck = await timed(get('/api/v1/nba/odds'));
      assert.equal(stuck.status, 0);
      assert.ok(stuck.reason, 'a reason is given');
      assert.ok(stuck.ms < 2000, `request ${i + 1}: ${stuck.ms} ms`);
    }
    assert.equal((await get('/api/v1/nba/odds')).status, 200);
  } finally {
    get.close();
    await source.close();
  }
});

test('the time limit is 15 seconds', { timeout: 5000 }, async () => {
  const source = await rawSource(() => {}); // never answers
  mock.timers.enable({ apis: ['setTimeout'] });
  const get = createUpstream({ baseUrl: source.url });
  try {
    let settled = null;
    const pending = get('/api/v1/nba/odds').then((answer) => (settled = answer));
    for (let i = 0; i < 50 && source.requests.length === 0; i++) await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(14_999);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, null);
    mock.timers.tick(1);
    await pending;
    assert.equal(settled.reason, 'no answer in 15 seconds');
  } finally {
    mock.timers.reset();
    get.close();
    await source.close();
  }
});

test('an answer over the size limit is refused while it arrives; the limit is 32 MB', { timeout: 10_000 }, async () => {
  const big = Buffer.alloc(33 * 1024 * 1024, 32);
  const source = await rawSource((socket, request) => {
    if (request.includes('/small')) return reply(socket, ' '.repeat(5000));
    socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${big.length}\r\n\r\n`);
    socket.write(big);
  });
  try {
    const capped = createUpstream({ baseUrl: source.url, maxBytes: 1000 });
    const small = await capped('/small');
    capped.close();
    assert.equal(small.status, 0);
    assert.equal(small.reason, 'answer too large');
    const get = createUpstream({ baseUrl: source.url });
    const answer = await get('/big');
    get.close();
    assert.equal(answer.status, 0);
    assert.equal(answer.reason, 'answer too large');
  } finally {
    await source.close();
  }
});

test('the allowance headers, the cache header, Date and Age are kept; nothing else is', { timeout: 5000 }, async () => {
  const head = ['X-RateLimit-Remaining-Month: 9123', 'X-RateLimit-Reset-Month: 2027-01-01T00:00:00.000Z', 'X-RateLimit-Remaining-Minute: 19', 'X-RateLimit-Remaining-Day: unlimited', 'X-Owlet-Cache: hit', 'Set-Cookie: a=b', 'Retry-After: 7', 'Date: Tue, 15 Dec 2026 04:57:30 GMT', 'Age: 12'];
  const source = await rawSource((socket) => reply(socket, GOOD, head));
  const get = createUpstream({ baseUrl: source.url });
  try {
    const answer = await get('/api/v1/nba/odds');
    assert.deepEqual(answer.headers, { 'x-ratelimit-remaining-month': '9123', 'x-ratelimit-reset-month': '2027-01-01T00:00:00.000Z', 'x-ratelimit-remaining-minute': '19', 'x-owlet-cache': 'hit', date: 'Tue, 15 Dec 2026 04:57:30 GMT', age: '12' });
    assert.equal(answer.retryAfter, 7);
  } finally {
    get.close();
    await source.close();
  }
});

test('the time limit is stopped once the answer is in: no timer is left behind', { timeout: 5000 }, async () => {
  const source = await rawSource((socket) => reply(socket, GOOD));
  const get = createUpstream({ baseUrl: source.url, timeoutMs: 60_000 });
  // Watch the timers the client starts and stops (Node's own http timers are not these).
  const pending = new Set();
  const { setTimeout: start, clearTimeout: stop } = globalThis;
  globalThis.setTimeout = (...args) => {
    const timer = start(...args);
    pending.add(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    pending.delete(timer);
    return stop(timer);
  };
  try {
    assert.equal((await get('/api/v1/nba/odds')).status, 200);
    assert.equal((await get('/api/v1/nba/odds')).status, 200);
  } finally {
    Object.assign(globalThis, { setTimeout: start, clearTimeout: stop });
    for (const timer of pending) stop(timer);
    get.close();
    await source.close();
  }
  assert.equal(pending.size, 0, 'a 60-second timer per request would be left running');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../src/ratelimit.js';

test('an address gets its burst, then is told how long to wait', () => {
  let t = 0;
  const wait = createLimiter({ perMinute: 6, now: () => t });
  for (let i = 0; i < 6; i++) assert.equal(wait('1.2.3.4'), 0, `request ${i + 1}`);
  assert.equal(wait('1.2.3.4'), 10); // 6 a minute = one every 10 seconds
  t += 4000;
  assert.equal(wait('1.2.3.4'), 6);
  t += 6000;
  assert.equal(wait('1.2.3.4'), 0); // one request earned back
  assert.equal(wait('1.2.3.4'), 10);
});

test('each address has its own budget', () => {
  const wait = createLimiter({ perMinute: 5, now: () => 0 });
  for (let i = 0; i < 5; i++) wait('1.1.1.1');
  assert.ok(wait('1.1.1.1') > 0);
  assert.equal(wait('2.2.2.2'), 0);
});

test('the budget never grows past one minute of requests', () => {
  let t = 0;
  const wait = createLimiter({ perMinute: 5, now: () => t });
  wait('a');
  t += 3_600_000; // an hour later
  for (let i = 0; i < 5; i++) assert.equal(wait('a'), 0);
  assert.ok(wait('a') > 0);
});

test('memory stays bounded: addresses not seen for a minute are forgotten', () => {
  let t = 10_000;
  const wait = createLimiter({ perMinute: 5, now: () => t });
  let most = 0;
  for (let i = 0; i < 20_000; i++) {
    t += 10; // 100 new addresses a second, 200 seconds in all
    assert.equal(wait(`10.${i >> 16}.${(i >> 8) & 255}.${i & 255}`), 0);
    most = Math.max(most, wait.size());
  }
  // a minute of addresses (6,000) and the one second between tidies, never all 20,000
  assert.ok(most <= 6101, `remembered at most ${most}`);
  // an address dropped long ago simply starts again with a full budget
  assert.equal(wait('10.0.0.0'), 0);
});

test('memory stays bounded: never more than 50,000 addresses, even all inside one minute', () => {
  let t = 10_000;
  const wait = createLimiter({ perMinute: 5, now: () => t });
  let most = 0;
  for (let i = 0; i < 60_000; i++) {
    t += 1; // 1,000 new addresses a second
    wait(`a${i}`);
    most = Math.max(most, wait.size());
  }
  assert.ok(most <= 51_001, `remembered at most ${most}`);
});

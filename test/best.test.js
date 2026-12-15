import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestPrice, commonLine, bestOfGame } from '../src/best.js';
import { toDecimal, price, spread, ago, makeClock } from '../src/format.js';

const offers = (prices) => Object.entries(prices).map(([book, p]) => ({ book, price: p }));

test('best price: among negative prices the one closest to zero wins', () => {
  assert.deepEqual(bestPrice(offers({ a: -116, b: -120, c: -115, d: -122 })), { price: -115, books: ['c'], priced: 4 });
});

test('best price: among positive prices the highest wins', () => {
  assert.deepEqual(bestPrice(offers({ a: 103, b: 102, c: 113, d: 100 })), { price: 113, books: ['c'], priced: 4 });
});

test('best price: a positive price beats any negative one', () => {
  assert.deepEqual(bestPrice(offers({ a: -105, b: 100, c: -102 })), { price: 100, books: ['b'], priced: 3 });
  // +100 and -100 pay the same: both are named
  assert.deepEqual(bestPrice(offers({ a: -100, b: 100 })).books, ['a', 'b']);
});

test('best price: books tied at the best price are all named, in order', () => {
  assert.deepEqual(bestPrice(offers({ a: -110, b: -105, c: -112, d: -105 })), { price: -105, books: ['b', 'd'], priced: 4 });
});

test('best price: books with no price are skipped, and nobody pricing it gives null', () => {
  assert.deepEqual(bestPrice(offers({ a: null, b: -130, c: undefined })), { price: -130, books: ['b'], priced: 1 });
  assert.equal(bestPrice(offers({ a: null })), null);
  assert.equal(bestPrice([]), null);
});

test('common line: the line most books offer; a tie goes to the book listed first', () => {
  assert.equal(commonLine([232, 230.5, 231.5, 231.5, 231.5]), 231.5);
  assert.equal(commonLine([-3.5, -1.5, -3.5]), -3.5);
  assert.equal(commonLine([7, 6.5]), 7);
  assert.equal(commonLine([6.5, 7]), 6.5);
  assert.equal(commonLine([]), null);
});

test('a game: spread and total are compared only at the common line', () => {
  const books = [
    { key: 'a', ml: { home: 172, away: -198, draw: null }, spread: { point: 5, home: 100, away: -107 }, total: { point: 226, over: 105, under: -109 } },
    { key: 'b', ml: { home: 166, away: -198, draw: null }, spread: { point: 4.5, home: -108, away: -112 }, total: { point: 226.5, over: -110, under: -110 } },
    { key: 'c', ml: null, spread: { point: 4.5, home: -105, away: -115 }, total: { point: 226.5, over: -105, under: -112 } },
  ];
  const best = bestOfGame(books);
  assert.deepEqual(best.ml.home, { price: 172, books: ['a'], priced: 2 });
  assert.deepEqual(best.ml.away, { price: -198, books: ['a', 'b'], priced: 2 });
  assert.equal(best.ml.draw, null);
  // book a has the better-looking +100 and +105, but at another line: it cannot be the best
  assert.equal(best.spread.point, 4.5);
  assert.deepEqual(best.spread.home, { price: -105, books: ['c'], priced: 2 });
  assert.deepEqual(best.spread.away, { price: -112, books: ['b'], priced: 2 });
  assert.equal(best.total.point, 226.5);
  assert.deepEqual(best.total.over, { price: -105, books: ['c'], priced: 2 });
  assert.deepEqual(best.total.under, { price: -110, books: ['b'], priced: 2 });
});

test('a game with no books has no best anything', () => {
  assert.deepEqual(bestOfGame([]), { ml: { home: null, away: null, draw: null }, spread: null, total: null });
});

test('formats: American, decimal, spreads', () => {
  assert.equal(toDecimal(150), 2.5);
  assert.equal(toDecimal(-200), 1.5);
  assert.equal(price(113, 'american'), '+113');
  assert.equal(price(-115, 'american'), '−115'); // a real minus sign
  assert.equal(price(-115, 'decimal'), '1.87');
  assert.equal(price(113, 'decimal'), '2.13');
  assert.equal(price(100, 'decimal'), '2.00');
  // below 1.10 a third place, so two different prices never read the same
  assert.equal(price(-5000, 'decimal'), '1.020');
  assert.equal(price(-4500, 'decimal'), '1.022');
  assert.equal(price(-1001, 'decimal'), '1.100');
  assert.equal(price(-1000, 'decimal'), '1.10');
  assert.equal(price(-900, 'decimal'), '1.11');
  assert.equal(spread(-1.5), '−1.5');
  assert.equal(spread(4.5), '+4.5');
  assert.equal(spread(0), 'PK');
});

test('formats: how long ago, and times in the site time zone', () => {
  assert.equal(ago(4 * 60_000), '4 min');
  assert.equal(ago(20_000), '1 min');
  assert.equal(ago(3 * 3_600_000), '3 h');
  assert.equal(ago(3 * 86_400_000), '3 days');
  const at = Date.parse('2026-12-16T01:10:00Z');
  const eastern = makeClock('America/New_York');
  assert.equal(eastern.time(at), '8:10 PM');
  assert.equal(eastern.day(at), 'Tuesday, December 15');
  assert.equal(eastern.zone(at), 'EST');
  assert.equal(eastern.dayKey(at), '2026-12-15');
  const pacific = makeClock('America/Los_Angeles');
  assert.equal(pacific.time(at), '5:10 PM');
  assert.equal(pacific.zone(at), 'PST');
  // a whole board is labelled with the zone's year-round name, right in summer and in winter
  assert.equal(eastern.zoneName(), 'ET');
  assert.equal(pacific.zoneName(), 'PT');
  assert.equal(makeClock('UTC').zoneName(), 'UTC');
  assert.equal(makeClock('America/Phoenix').zoneName(), 'MST');
});

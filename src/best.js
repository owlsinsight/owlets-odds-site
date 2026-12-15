// Which price is best.
//
// Moneyline and player props: the highest price on a side wins.
// Spread and total: books do not all hang the same line, and -1.5 at -105 cannot be compared
// with -2 at +100. So the site first takes the line most books are offering, then the highest
// price at that line. Books on another line still show in the game table, unmarked.
// Change the rule here and every page follows.

import { toDecimal } from './format.js';

// offers: [{ book, price }] with American prices. Returns { price, books, priced }: `books` holds
// every book tied at the best price and `priced` is how many books had a price at all.
// Returns null when nobody has a price.
export function bestPrice(offers) {
  let top = null;
  let priced = 0;
  for (const offer of offers) {
    if (offer.price === null || offer.price === undefined) continue;
    priced += 1;
    const value = toDecimal(offer.price);
    if (!top || value > top.value + 1e-9) top = { value, price: offer.price, books: [offer.book] };
    else if (Math.abs(value - top.value) <= 1e-9) top.books.push(offer.book);
  }
  return top && { price: top.price, books: top.books, priced };
}

// points: the line each book offers, in book order. Returns the most common one; when two
// lines are tied, the one from the book listed first (BOOKS order, or the feed's own order).
export function commonLine(points) {
  const count = new Map();
  for (const p of points) count.set(p, (count.get(p) ?? 0) + 1);
  let line = null;
  for (const [point, books] of count) if (line === null || books > count.get(line)) line = point;
  return line;
}

// The best prices for one game. `books` are the game's book rows (see normalize.js).
export function bestOfGame(books) {
  const pick = (get) => bestPrice(books.map((b) => ({ book: b.key, price: get(b) })));
  const best = {
    ml: { home: pick((b) => b.ml?.home), away: pick((b) => b.ml?.away), draw: pick((b) => b.ml?.draw) },
    spread: null,
    total: null,
  };
  const spreadLine = commonLine(books.filter((b) => b.spread).map((b) => b.spread.point));
  if (spreadLine !== null) {
    const at = (b) => b.spread?.point === spreadLine;
    best.spread = { point: spreadLine, home: pick((b) => (at(b) ? b.spread.home : null)), away: pick((b) => (at(b) ? b.spread.away : null)) };
  }
  const totalLine = commonLine(books.filter((b) => b.total).map((b) => b.total.point));
  if (totalLine !== null) {
    const at = (b) => b.total?.point === totalLine;
    best.total = { point: totalLine, over: pick((b) => (at(b) ? b.total.over : null)), under: pick((b) => (at(b) ? b.total.under : null)) };
  }
  return best;
}

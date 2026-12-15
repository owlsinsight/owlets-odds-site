// Turns the feed's answers into the small shapes the pages use.
//
// The feed is treated as untrusted input: every field is checked, anything unexpected is
// skipped, and nothing but the fields below is kept (no ids, no deep links, no limits).
//
//   odds  -> { at, feedStale, games: [Game] }
//   Game  -> { id, slug, home, away, start, live, league, books: [Book], old: [{ title, at }], best }
//   Book  -> { key, title, ml: { home, away, draw }, spread: { point, home, away }, total: { point, over, under } }
//            (ml/spread/total are null when the book has no such market; `point` of a spread is the home side's)
//
//   props -> { at, feedStale, games: [{ id, slug, home, away, start, live, books: [{ key, title }], rows: [Row], old }] }
//   Row   -> { player, key, search, category, kind, line, prices: { [bookKey]: { over, under } }, best: { over, under } }

import { createHash } from 'node:crypto';
import { bestOfGame, bestPrice } from './best.js';

// A price is shown only while its book confirmed it this recently (by the feed's own clock).
export const OLD_PRICE_MS = 180_000;

// How much of one answer is kept, whatever it holds. The real answers recorded on 2026-12-15
// (all eight sports, every book) peaked at: 630 games (soccer odds), 14 books on one game (NBA,
// NCAAB and NFL odds), 867 props for one game across its books (NFL), 4,725 props in one answer
// (NHL) and 3,780 book rows in one answer (soccer odds). Each cap is about three times that or
// more, so a real answer is never cut. A garbled or hostile one cannot fill the memory of the
// smallest server (1 GB): the site keeps one answer per sport and kind, and with every answer
// of eight sports at these caps, fetched at the fastest settings (odds every 10 s, props every
// 30 s), it peaked at 680 MiB of memory (measured 2026-12-15, runs of 75 to 180 s).
export const MOST_GAMES = 2000; // games kept from one answer
export const MOST_BOOKS = 40; // books kept for one game
export const MOST_ROWS = 3000; // player lines kept for one game
export const MOST_ENTRIES = 15_000; // book rows (odds) or prices (props) kept from one answer
const YEAR_S = 31_536_000; // the feed's own age of its board is believed up to a year

// A time from the feed, in ms, or NaN: only a string or a number is read, so one odd field (an
// object or a deep array) costs that one value, never the whole answer.
export const time = (value) => (typeof value === 'string' || typeof value === 'number' ? Date.parse(value) : NaN);

// Feed text is shown as plain text: control characters become spaces, and zero-width and
// direction-changing characters (which can make a name read differently) are dropped.
const text = (value, max = 80) =>
  typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, max)
    : '';
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
// American odds are whole numbers of 100 or more, either sign. Anything else is not a price.
const american = (value) => (finite(value) !== null && Math.abs(value) >= 100 && Math.abs(value) <= 100_000 ? Math.round(value) : null);
// A book or category key: lower-case letters, digits and "_", and never a name every object
// already has ("__proto__", "constructor"), which no real book or category uses.
const bookKey = (value) => (typeof value === 'string' && /^[a-z0-9_]{1,30}$/.test(value) && !(value in Object.prototype) ? value : null);
const fold = (value) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); // drops accents

// "Jake LaRavia" and "Jake Laravia" are one name; also what the text filter matches on.
export const searchKey = (name) => fold(name).replace(/[^a-z0-9]+/g, ' ').trim();

// One player however a book writes him: "A.J. Barner" and "AJ Barner", "Deebo Samuel Sr." and
// "Deebo Samuel". A tag in brackets ("Sebastian Aho (CAR)") is dropped by the caller only when
// no other player of the game has the same name with another tag (see normalizeProps).
export function playerKey(name) {
  // Initials written apart ("a j barner") become one word, as in "AJ Barner".
  const words = searchKey(name.replace(/\([^)]*\)/g, ' ')).replace(/\b([a-z]) (?=[a-z]\b)/g, '$1').split(' ');
  if (words.length > 2 && /^(jr|sr|ii|iii|iv)$/.test(words.at(-1))) words.pop();
  return words.join(' ');
}

// "nba:Denver Nuggets@Portland Trail Blazers-20261216" -> "denver-nuggets-at-portland-trail-blazers-20261216"
function slugs(ids) {
  const plain = (id) => fold(id.replace(/^[a-z0-9]+:/, '').replace(/@/g, ' at ')).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
  const hash = (id) => createHash('sha1').update(id).digest('hex').slice(0, 8);
  const seen = new Map();
  for (const id of ids) seen.set(plain(id), (seen.get(plain(id)) ?? 0) + 1);
  // Two games that would share an address (or a name with no usable letters) get a suffix each.
  return new Map(ids.map((id) => [id, plain(id) && seen.get(plain(id)) === 1 ? plain(id) : `${plain(id) || 'game'}-${hash(id)}`.slice(0, 110)]));
}

// Which outcome belongs to which side. Books mostly use the feed's team names, but not always
// ("Man City" for "Manchester City"). An odd name is placed only when there is no doubt:
// a price on the wrong team is worse than a price left out.
function sides(outcomes, game) {
  const found = {};
  const unknown = [];
  const [home, away] = [searchKey(game.home), searchKey(game.away)];
  for (const outcome of outcomes) {
    if (!outcome || typeof outcome !== 'object') continue;
    const name = searchKey(text(outcome.name));
    if (name === home && !found.home) found.home = outcome;
    else if (name === away && !found.away) found.away = outcome;
    else if (/^((the )?(draw|tie)|x)$/.test(name) && !found.draw) found.draw = outcome;
    else unknown.push(outcome);
  }
  const open = ['home', 'away'].filter((side) => !found[side]);
  // One side named as the feed names it: the other name goes to the open side only if it is
  // more like that team than like the one already found.
  if (unknown.length === 1 && open.length === 1) {
    const [side, other] = open[0] === 'home' ? [game.home, game.away] : [game.away, game.home];
    if (alike(unknown[0].name, side) > alike(unknown[0].name, other)) found[open[0]] = unknown[0];
  }
  // Neither side named: placed only when at least one name clearly points one way and none
  // points the other ("Hull" is clearly Hull City; "UNC" and "North Carolina State" are not
  // clearly either of North Carolina and NC State, so that book is left out of the game).
  if (unknown.length === 2 && open.length === 2) {
    const [a, b] = unknown;
    const straight = clearly(a.name, game.home, game.away) || clearly(b.name, game.away, game.home);
    const crossed = clearly(a.name, game.away, game.home) || clearly(b.name, game.home, game.away);
    if (straight && !crossed) Object.assign(found, { home: a, away: b });
    if (crossed && !straight) Object.assign(found, { home: b, away: a });
  }
  return found;
}

// How alike two names are, from 0 to 1: the share of letter pairs they have in common.
function alike(a, b) {
  const pairs = (s) => {
    const t = fold(text(s)).replace(/[^a-z0-9]/g, '');
    return new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2)));
  };
  const [x, y] = [pairs(a), pairs(b)];
  if (!x.size || !y.size) return 0;
  return (2 * [...x].filter((pair) => y.has(pair)).length) / (x.size + y.size);
}

// `name` is clearly team `one` and not team `two`: half alike at least, and three times as
// alike as to the other. Every odd name in the recordings (82 rows, all soccer) passes.
const clearly = (name, one, two) => alike(name, one) >= 0.5 && alike(name, two) * 3 <= alike(name, one);

function bookRow(bookmaker, game) {
  const row = { key: bookmaker.key, title: text(bookmaker.title, 40) || bookmaker.key, ml: null, spread: null, total: null };
  for (const market of Array.isArray(bookmaker.markets) ? bookmaker.markets : []) {
    const outcomes = Array.isArray(market?.outcomes) ? market.outcomes : [];
    if (market?.key === 'h2h' && !row.ml) {
      const s = sides(outcomes, game);
      const ml = { home: american(s.home?.price), away: american(s.away?.price), draw: american(s.draw?.price) };
      if (ml.home !== null || ml.away !== null) row.ml = ml;
    }
    if (market?.key === 'spreads' && !row.spread) {
      const s = sides(outcomes, game);
      const [home, away] = [american(s.home?.price), american(s.away?.price)];
      const [point, other] = [finite(s.home?.point), finite(s.away?.point)];
      // Both sides, at the same line: +1.5 one way must be -1.5 the other.
      if (home !== null && away !== null && point !== null && other !== null && point + other === 0) row.spread = { point, home, away };
    }
    if (market?.key === 'totals' && !row.total) {
      const over = outcomes.find((o) => /^over$/i.test(text(o?.name)));
      const under = outcomes.find((o) => /^under$/i.test(text(o?.name)));
      const point = finite(over?.point);
      if (american(over?.price) !== null && american(under?.price) !== null && point !== null && point === finite(under?.point)) {
        row.total = { point, over: american(over.price), under: american(under.price) };
      }
    }
  }
  return row.ml || row.spread || row.total ? row : null;
}

// When the data source sent an answer, by its own clock: the answer's HTTP Date header, plus
// its Age header when a cache held it (a cache keeps the first Date and adds Age). Returns
// { at, held } (ms: when it was sent plus the time a cache held it, and that time), or null
// when there is no Date, it is not an HTTP date, or Date + Age is more than 32 days from this
// server's clock: then the time the answer arrived stands in for it.
const HTTP_DATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SENT_WITHIN_MS = 32 * 86_400_000;
export function sentAt(headers, receivedAt) {
  const m = typeof headers?.date === 'string' ? HTTP_DATE.exec(headers.date) : null;
  if (!m || +m[1] < 1 || +m[1] > 31 || +m[4] > 23 || +m[5] > 59 || +m[6] > 60) return null;
  const held = typeof headers.age === 'string' && /^\d{1,10}$/.test(headers.age) ? Number(headers.age) * 1000 : 0;
  const at = Date.UTC(+m[3], MONTHS.indexOf(m[2]), +m[1], +m[4], +m[5], +m[6]) + held;
  return Math.abs(at - receivedAt) <= SENT_WITHIN_MS ? { at, held } : null;
}
const MOST_TIME = 8.64e15; // the furthest a Date can be from 1970, either way

// The clock a book's last update is measured against: the feed's own, or, if the answer has
// none, when it was sent (or, without a Date, when it arrived). `at` is when the data was current, on this server's clock. The
// odds answer says how old its data was when it was made (meta.freshness.ageSeconds, by the
// data source's clock); a cache that held the answer adds the time it held it. An answer sent
// more than OLD_PRICE_MS after the feed's own time (replayed, or stuck) is as old as that gap.
// Both are measured on the data source's clocks (`sent`, from the answer's Date; see sentAt),
// so this server's clock being off does not change them; without a Date, the arrival time
// stands in, and a server clock more than OLD_PRICE_MS fast makes every feed look behind. Data
// older than OLD_PRICE_MS is shown as not updating.
function feedClock(meta, receivedAt, sent) {
  const feedTime = time(meta?.timestamp);
  const known = Number.isFinite(feedTime);
  const now = sent ? sent.at : receivedAt;
  const reference = known ? feedTime : now;
  const age = finite(meta?.freshness?.ageSeconds);
  const ms = age === null ? 0 : Math.min(Math.max(0, age), YEAR_S) * 1000;
  if (known && now - (feedTime + ms) > OLD_PRICE_MS) {
    // Sent long after the feed's own time: as old as that, counted back from when it arrived.
    return { reference, behind: true, at: Math.min(Math.max(feedTime + (receivedAt - now), -MOST_TIME), MOST_TIME) };
  }
  const old = ms + (sent ? sent.held : 0);
  return { reference, behind: old > OLD_PRICE_MS, at: receivedAt - old };
}

// options: { books: [keys to keep, in order] or [] for all, receivedAt: when the answer arrived
// (ms), sent: when the data source sent it, by its own clock (sentAt), or null }
export function normalizeOdds(body, { books = [], receivedAt, sent = null }) {
  const meta = body?.meta ?? {};
  const clock = feedClock(meta, receivedAt, sent);
  const byId = new Map();
  const data = body?.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : {};
  let entries = 0;

  for (const [key, events] of Object.entries(data)) {
    if (!bookKey(key) || !Array.isArray(events) || (books.length && !books.includes(key))) continue;
    for (const event of events) {
      if (entries >= MOST_ENTRIES) break;
      const id = text(event?.eventId, 160);
      const [home, away, start] = [text(event?.home_team), text(event?.away_team), time(event?.commence_time)];
      if (!id || !home || !away || !Number.isFinite(start)) continue;
      if (!byId.has(id)) {
        if (byId.size >= MOST_GAMES) continue;
        byId.set(id, { id, slug: '', home, away, start, live: false, league: '', books: [], old: [], best: null });
      }
      const game = byId.get(id);
      if (!game.league) game.league = text(event.league, 60);

      const bookmaker = (Array.isArray(event.bookmakers) ? event.bookmakers : []).find((b) => b?.key === key);
      if (!bookmaker || game.books.some((b) => b.key === key) || game.books.length + game.old.length >= MOST_BOOKS) continue;
      const row = bookRow(bookmaker, game);
      if (!row) continue;
      entries += 1;
      const updated = time(bookmaker.last_update);
      if (Number.isFinite(updated) && clock.reference - updated > OLD_PRICE_MS) {
        game.old.push({ title: row.title, at: updated });
        continue;
      }
      game.books.push(row);
      // A game is live when a book whose prices are current says so; a book left out as old does not count.
      if (event.status === 'live') game.live = true;
    }
  }

  const games = [...byId.values()].sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  const slugOf = slugs(games.map((g) => g.id));
  for (const game of games) {
    game.slug = slugOf.get(game.id);
    if (books.length) game.books.sort((a, b) => books.indexOf(a.key) - books.indexOf(b.key));
    game.best = bestOfGame(game.books);
  }
  return { at: clock.at, feedStale: meta.freshness?.stale === true || clock.behind, games };
}

// One row per player, category and line. Books are compared only where they offer the same bet:
// "20+" (a milestone) is "over 19.5", so the two share a row; "20+" and "over 20" disagree at
// exactly 20, so they stay apart.
function propKind(prop, line) {
  if (prop.marketStructure === 'pick_one') return 'pick'; // first scorer and the like: yes or no, no line
  if (!Number.isInteger(line)) return 'ou'; // over 8.5 means the same at every book
  if (prop.marketStructure === 'milestone') return 'plus'; // 20+
  // A whole-number line the book did not describe: with an under price it can only be an over/under.
  return prop.marketStructure === 'over_under' || american(prop.underPrice) !== null ? 'ou' : 'unsure';
}

export function normalizeProps(body, { books = [], receivedAt, sent = null }) {
  const clock = feedClock(body?.meta, receivedAt, sent);
  const games = [];
  let entries = 0;
  for (const entry of Array.isArray(body?.data) ? body.data : []) {
    if (games.length >= MOST_GAMES || entries >= MOST_ENTRIES) break;
    const id = text(entry?.gameId, 160);
    const [home, away, start] = [text(entry?.homeTeam), text(entry?.awayTeam), time(entry?.commenceTime)];
    if (!id || !home || !away || !Number.isFinite(start)) continue;
    const game = { id, slug: '', home, away, start, live: entry.isLive === true, books: [], rows: [], old: 0 };

    // First every current price of the game, then the rows: a player's key depends on the
    // other players of the same game.
    const offers = [];
    for (const book of Array.isArray(entry.books) ? entry.books : []) {
      const key = bookKey(book?.key);
      if (!key || (books.length && !books.includes(key)) || game.books.some((b) => b.key === key) || game.books.length >= MOST_BOOKS) continue;
      let kept = 0;
      for (const prop of Array.isArray(book.props) ? book.props : []) {
        const player = text(prop?.playerName, 100);
        const category = bookKey(prop?.category);
        const line = finite(prop?.line);
        const [over, under] = [american(prop?.overPrice), american(prop?.underPrice)];
        if (!player || !category || line === null || (over === null && under === null)) continue;
        const updated = time(prop.lastUpdate);
        if (Number.isFinite(updated) && clock.reference - updated > OLD_PRICE_MS) {
          game.old += 1;
          continue;
        }
        if (entries >= MOST_ENTRIES) break;
        entries += 1;
        offers.push({ book: key, player, category, line, over, under, kind: propKind(prop, line) });
        kept += 1;
      }
      if (kept) game.books.push({ key, title: text(book.title, 40) || key });
    }

    // "Elias Pettersson (#40)" and "Elias Pettersson (#25)" are two players; "Sebastian Aho (CAR)"
    // alone is the same player as "Sebastian Aho".
    const tags = new Map(); // name without its tag -> the tags it is seen with
    for (const offer of offers) {
      const tag = offer.player.match(/\(([^)]*)\)\s*$/)?.[1].trim().toLowerCase();
      if (tag === undefined) continue;
      const base = playerKey(offer.player);
      tags.set(base, (tags.get(base) ?? new Set()).add(tag));
    }
    const rows = new Map();
    for (const offer of offers) {
      const base = playerKey(offer.player);
      const tag = offer.player.match(/\(([^)]*)\)\s*$/)?.[1].trim().toLowerCase();
      const key = tag !== undefined && tags.get(base).size > 1 ? `${base} (${tag})` : base;
      // "20+" is "over 19.5": one row, under the over/under line.
      const [kind, line] = offer.kind === 'plus' ? ['ou', offer.line - 0.5] : [offer.kind, offer.line];
      const rowKey = [key, offer.category, kind, kind === 'pick' ? '' : line].join('|');
      if (!rows.has(rowKey)) {
        if (rows.size >= MOST_ROWS) continue;
        rows.set(rowKey, { player: offer.player, key, search: searchKey(offer.player), category: offer.category, kind: offer.kind, line: offer.line, prices: {}, best: null });
      }
      const row = rows.get(rowKey);
      if (offer.kind === 'ou' && row.kind === 'plus') Object.assign(row, { kind: 'ou', line: offer.line }); // a book prices both sides: show it as an over/under
      if (!row.prices[offer.book]) row.prices[offer.book] = { over: offer.over, under: offer.under };
    }
    if (!rows.size) continue;
    if (books.length) game.books.sort((a, b) => books.indexOf(a.key) - books.indexOf(b.key));
    // By player; a player's lines with the one most books price first, then from low to high.
    const offered = (row) => Object.keys(row.prices).length;
    const at = (row) => (row.kind === 'plus' ? row.line - 0.5 : row.line);
    game.rows = [...rows.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : offered(b) - offered(a) || at(a) - at(b)));
    for (const row of game.rows) {
      const side = (name) => bestPrice(game.books.map((b) => ({ book: b.key, price: row.prices[b.key]?.[name] })));
      row.best = { over: side('over'), under: side('under') };
    }
    games.push(game);
  }
  games.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  const slugOf = slugs(games.map((g) => g.id));
  for (const game of games) game.slug = slugOf.get(game.id);
  return { at: clock.at, feedStale: clock.behind, games };
}

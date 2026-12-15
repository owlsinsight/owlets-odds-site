import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOdds, normalizeProps, searchKey, sentAt } from '../src/normalize.js';
import { fixture, copy, RECORDED_AT } from './helpers.js';

const odds = (body, books = []) => normalizeOdds(body, { books, receivedAt: RECORDED_AT });
const props = (body, books = []) => normalizeProps(body, { books, receivedAt: RECORDED_AT });
const game = (result, slug) => result.games.find((g) => g.slug === slug);

test('odds: one game per event id, in start order, every book attached', () => {
  const result = odds(fixture('nba-odds'));
  assert.deepEqual(result.games.map((g) => g.slug), [
    'new-orleans-pelicans-at-los-angeles-lakers-20261215',
    'san-antonio-spurs-at-cleveland-cavaliers-20261216',
    'denver-nuggets-at-portland-trail-blazers-20261216',
  ]);
  const spurs = game(result, 'san-antonio-spurs-at-cleveland-cavaliers-20261216');
  assert.equal(spurs.home, 'Cleveland Cavaliers');
  assert.equal(spurs.away, 'San Antonio Spurs');
  assert.equal(spurs.start, Date.parse('2026-12-16T01:10:00Z'));
  assert.equal(spurs.live, false);
  assert.deepEqual(spurs.books.map((b) => b.key), ['pinnacle', 'fanduel', 'draftkings', 'novig', 'caesars', 'betmgm']);
  assert.equal(game(result, 'new-orleans-pelicans-at-los-angeles-lakers-20261215').live, true);
});

test('odds: prices and lines are the feed\'s own numbers', () => {
  const spurs = game(odds(fixture('nba-odds')), 'san-antonio-spurs-at-cleveland-cavaliers-20261216');
  const book = (key) => spurs.books.find((b) => b.key === key);
  assert.deepEqual(book('pinnacle'), { key: 'pinnacle', title: 'Pinnacle', ml: { home: 172, away: -198, draw: null }, spread: { point: 5, home: -105, away: -107 }, total: { point: 226, over: -105, under: -109 } });
  assert.deepEqual(book('novig').ml, { home: 182, away: -186, draw: null });
  assert.deepEqual(book('caesars').spread, { point: 4.5, home: -109, away: -109 });
  assert.deepEqual(book('fanduel').total, { point: 226.5, over: -110, under: -110 });
});

test('odds: a book with no moneyline for a game still shows its other markets', () => {
  const spurs = game(odds(fixture('nba-odds')), 'san-antonio-spurs-at-cleveland-cavaliers-20261216');
  const draftkings = spurs.books.find((b) => b.key === 'draftkings');
  assert.equal(draftkings.ml, null);
  assert.deepEqual(draftkings.spread, { point: 4.5, home: -105, away: -115 });
  assert.deepEqual(draftkings.total, { point: 225.5, over: -114, under: -106 });
});

test('odds: best prices from the recording', () => {
  const result = odds(fixture('nba-odds'));
  const nuggets = game(result, 'denver-nuggets-at-portland-trail-blazers-20261216').best;
  assert.deepEqual(nuggets.ml.away, { price: -115, books: ['novig'], priced: 6 });
  assert.deepEqual(nuggets.ml.home, { price: 113, books: ['novig'], priced: 6 });
  assert.equal(nuggets.spread.point, 1.5);
  assert.deepEqual(nuggets.spread.home, { price: -100, books: ['novig'], priced: 6 });
  assert.deepEqual(nuggets.spread.away, { price: -102, books: ['novig'], priced: 6 });
  // totals: Pinnacle 232, FanDuel 230.5, four books at 231.5
  assert.equal(nuggets.total.point, 231.5);
  assert.deepEqual(nuggets.total.over, { price: -104, books: ['novig'], priced: 4 });
  assert.deepEqual(nuggets.total.under, { price: -100, books: ['novig'], priced: 4 });
});

test('odds: BOOKS keeps only the chosen books, in the chosen order', () => {
  const result = odds(fixture('nba-odds'), ['betmgm', 'pinnacle', 'draftkings', 'caesars', 'nosuchbook']);
  const nuggets = game(result, 'denver-nuggets-at-portland-trail-blazers-20261216');
  assert.deepEqual(nuggets.books.map((b) => b.key), ['betmgm', 'pinnacle', 'draftkings', 'caesars']);
  assert.deepEqual(nuggets.best.ml.away, { price: -116, books: ['pinnacle'], priced: 4 });
  assert.deepEqual(nuggets.best.ml.home, { price: 104, books: ['caesars'], priced: 4 });
  // a tie: both books are named, in BOOKS order
  assert.deepEqual(nuggets.best.spread.away, { price: -105, books: ['betmgm', 'pinnacle'], priced: 4 });
});

test('odds: a book that has not confirmed its prices for 3 minutes is left out and named', () => {
  const body = copy(fixture('nba-odds'));
  const event = body.data.novig.find((e) => e.eventId === 'nba:Denver Nuggets@Portland Trail Blazers-20261216');
  event.bookmakers[0].last_update = '2026-12-15T04:53:00.000Z'; // 3 min 41 s before the feed's own clock
  const nuggets = game(odds(body), 'denver-nuggets-at-portland-trail-blazers-20261216');
  assert.ok(!nuggets.books.some((b) => b.key === 'novig'));
  assert.deepEqual(nuggets.old, [{ title: 'Novig', at: Date.parse('2026-12-15T04:53:00.000Z') }]);
  assert.deepEqual(nuggets.best.ml.away, { price: -116, books: ['pinnacle'], priced: 5 });
  // 2 min 59 s old is still shown
  event.bookmakers[0].last_update = '2026-12-15T04:53:42.000Z';
  assert.ok(game(odds(body), 'denver-nuggets-at-portland-trail-blazers-20261216').books.some((b) => b.key === 'novig'));
});

test('odds: a game whose books are all out of date stays listed, with no prices', () => {
  const body = copy(fixture('nba-odds'));
  for (const events of Object.values(body.data)) {
    for (const event of events) if (event.eventId.includes('Denver Nuggets')) event.bookmakers[0].last_update = '2026-12-15T04:40:00.000Z';
  }
  const nuggets = game(odds(body), 'denver-nuggets-at-portland-trail-blazers-20261216');
  assert.deepEqual(nuggets.books, []);
  assert.equal(nuggets.old.length, 6);
  assert.deepEqual(nuggets.best, { ml: { home: null, away: null, draw: null }, spread: null, total: null });
});

test('odds: the board is as old as the feed says, and a stale feed is flagged', () => {
  const body = copy(fixture('soccer-odds'));
  assert.equal(odds(body).at, RECORDED_AT - 3000); // meta.freshness.ageSeconds is 3
  assert.equal(odds(body).feedStale, false);
  body.meta.freshness = { ageSeconds: 400, stale: true };
  assert.equal(odds(body).at, RECORDED_AT - 400_000);
  assert.equal(odds(body).feedStale, true);
});

test('odds: an out-of-season sport is an empty board, not an error', () => {
  assert.deepEqual(odds(fixture('mlb-odds')), { at: RECORDED_AT, feedStale: false, games: [] });
});

test('odds: soccer has a draw, and books that spell a team their own way are matched to the right side', () => {
  const result = odds(fixture('soccer-odds'));
  const city = result.games.find((g) => g.home === 'Manchester City');
  const fanduel = city.books.find((b) => b.key === 'fanduel'); // writes "Man City" and "Hull"
  assert.deepEqual(fanduel.ml, { home: -475, away: 850, draw: 550 });
  assert.deepEqual(city.best.ml.draw, { price: 617, books: ['pinnacle'], priced: 6 });
  assert.deepEqual(city.best.ml.away, { price: 1100, books: ['hardrock'], priced: 6 });
  const sporting = result.games.find((g) => g.home === 'Sporting CP');
  assert.deepEqual(sporting.books.find((b) => b.key === 'fanduel').ml, { home: 400, away: -200, draw: 390 }); // "Sporting Lisbon"
});

test('odds: a total with only one side, or two sides at different lines, is not shown', () => {
  const result = odds(fixture('soccer-odds'));
  const city = result.games.find((g) => g.home === 'Manchester City');
  assert.equal(city.books.find((b) => b.key === 'hardrock').total, null); // the feed has only "Over 7.5"
  assert.deepEqual(city.books.find((b) => b.key === 'pinnacle').total, { point: 3.5, over: 106, under: -122 });
});

test('odds: values that are not prices are dropped, whatever the feed sends', () => {
  const body = copy(fixture('nba-odds'));
  const markets = body.data.pinnacle.find((e) => e.eventId.includes('Denver Nuggets')).bookmakers[0].markets;
  markets.find((m) => m.key === 'h2h').outcomes[0].price = '<img src=x onerror=alert(1)>';
  markets.find((m) => m.key === 'totals').outcomes[0].price = 1.91; // a decimal price in an American field
  const pinnacle = game(odds(body), 'denver-nuggets-at-portland-trail-blazers-20261216').books.find((b) => b.key === 'pinnacle');
  assert.deepEqual(pinnacle.ml, { home: null, away: -116, draw: null });
  assert.equal(pinnacle.total, null);
  // and a body that is nothing like the feed gives an empty board
  for (const junk of [null, 'text', [], { data: 'x' }, { data: { fanduel: 'x' } }, { data: { fanduel: [null, 7, { eventId: 5 }] } }]) {
    assert.deepEqual(odds(junk).games, []);
  }
});

test('odds: game addresses are plain, and two games never share one', () => {
  const body = copy(fixture('nba-odds'));
  const clash = copy(body.data.pinnacle[0]);
  clash.eventId = 'nba:Denver  Nuggets@Portland Trail Blazers-20261216'; // differs only by a space
  body.data.pinnacle.push(clash);
  const hostile = copy(body.data.pinnacle[0]);
  hostile.eventId = 'nba:<script>@"><img>-20261217';
  body.data.pinnacle.push(hostile);
  const slugs = odds(body).games.map((g) => g.slug);
  assert.equal(new Set(slugs).size, slugs.length);
  for (const slug of slugs) assert.match(slug, /^[a-z0-9-]{1,120}$/);
});

test('props: rows are one player, category and line, with each book\'s over and under', () => {
  const result = props(fixture('nba-props'));
  const spurs = game(result, 'san-antonio-spurs-at-cleveland-cavaliers-20261216');
  assert.deepEqual(spurs.books.map((b) => b.key), ['fanduel', 'draftkings', 'caesars', 'kalshi', 'novig']);
  const row = spurs.rows.find((r) => r.player === 'Tobias Harris' && r.category === 'points' && r.line === 8.5);
  assert.equal(row.kind, 'ou');
  assert.deepEqual(row.prices, {
    fanduel: { over: 102, under: -136 },
    draftkings: { over: -116, under: -110 },
    caesars: { over: -108, under: -124 },
    novig: { over: -107, under: -151 },
  });
  assert.deepEqual(row.best.over, { price: 102, books: ['fanduel'], priced: 4 });
  assert.deepEqual(row.best.under, { price: -110, books: ['draftkings'], priced: 4 });
});

test('props: books on another line are not compared with the main line', () => {
  const spurs = game(props(fixture('nba-props')), 'san-antonio-spurs-at-cleveland-cavaliers-20261216');
  const lines = spurs.rows.filter((r) => r.player === 'Tobias Harris' && r.category === 'points');
  // the line most books price comes first, then the others from low to high
  assert.deepEqual(lines.map((r) => [r.kind, r.line, Object.keys(r.prices).join()]), [
    ['ou', 8.5, 'fanduel,draftkings,caesars,novig'],
    ['plus', 5, 'caesars'],
    ['ou', 9.5, 'kalshi'],
  ]);
  // Kalshi's +138 is at 9.5: it is not the best price for "over 8.5"
  assert.equal(lines[0].best.over.price, 102);
});

test('props: "1+" (a milestone) is kept apart from an over/under on a whole-number line', () => {
  const body = copy(fixture('nba-props'));
  const entry = body.data.find((g) => g.gameId.includes('San Antonio Spurs'));
  const add = (book, prop) => entry.books.find((b) => b.key === book).props.push({ playerName: 'Test Player', category: 'points', lastUpdate: body.meta.timestamp, ...prop });
  add('fanduel', { line: 20, overPrice: -110, underPrice: -110, marketStructure: 'over_under' });
  add('draftkings', { line: 20, overPrice: 120, underPrice: null, marketStructure: 'milestone' });
  add('caesars', { line: 20, overPrice: 130, underPrice: null }); // the book did not say which it is
  add('novig', { line: 20, overPrice: -105, underPrice: -115 }); // unsaid, but an under price means over/under
  const rows = game(props(body), 'san-antonio-spurs-at-cleveland-cavaliers-20261216').rows.filter((r) => r.player === 'Test Player');
  assert.deepEqual(rows.map((r) => [r.kind, Object.keys(r.prices).join()]).sort(), [['ou', 'fanduel,novig'], ['plus', 'draftkings'], ['unsure', 'caesars']]);
  assert.equal(rows.find((r) => r.kind === 'ou').best.over.price, -105);
});

test('props: yes-or-no markets (first goal) join whatever line number the book put on them', () => {
  const result = props(fixture('nhl-props'));
  const row = result.games[0].rows.find((r) => r.player === 'Jackson Blake' && r.category === 'first_goal_scorer');
  assert.equal(row.kind, 'pick');
  assert.deepEqual(row.prices, { fanduel: { over: 1400, under: null }, caesars: { over: 1200, under: null }, novig: { over: 733, under: null } });
  assert.deepEqual(row.best.over, { price: 1400, books: ['fanduel'], priced: 3 });
  assert.equal(row.best.under, null);
});

test('props: a price its book has not confirmed for 3 minutes is left out and counted', () => {
  const result = props(fixture('nhl-props'));
  const points = result.games[0].rows.find((r) => r.player === 'Andrei Svechnikov' && r.category === 'points' && r.kind === 'ou');
  // Caesars' over/under 0.5, last confirmed 3 min 51 s before the feed's clock, is not shown
  // (its under +150 is gone); its "1+" milestone, the same bet as over 0.5, is current
  assert.deepEqual(points.prices.caesars, { over: -205, under: null });
  assert.deepEqual(Object.keys(points.prices), ['fanduel', 'caesars', 'novig']);
  assert.deepEqual(points.best.under, { price: -120, books: ['novig'], priced: 1 });
  assert.equal(result.games[0].old, 6);
});

test('props: the same player written two ways is one player; different names stay apart', () => {
  assert.equal(searchKey('Jake LaRavia'), searchKey('Jake Laravia'));
  assert.equal(searchKey('De’Aaron Fox'), searchKey("De'Aaron Fox"));
  assert.equal(searchKey('Juuso Välimäki'), 'juuso valimaki');
  assert.notEqual(searchKey('Sebastian Aho'), searchKey('Sebastian Aho (CAR)'));
});

test('props: an empty answer, and one that is not the feed at all, give no games', () => {
  assert.deepEqual(props(fixture('mlb-props')), { at: RECORDED_AT, feedStale: false, games: [] });
  for (const junk of [null, 'text', {}, { data: {} }, { data: [null, 5, { gameId: 'x' }, { gameId: 'x', homeTeam: 'A', awayTeam: 'B', commenceTime: 'never' }] }]) {
    assert.deepEqual(props(junk).games, []);
  }
});

// --- Fixes from the first reviews (2026-12-15) ---

import { MOST_GAMES, MOST_BOOKS, MOST_ROWS, OLD_PRICE_MS } from '../src/normalize.js';

const AT = new Date(RECORDED_AT - 10_000).toISOString();
// A one-game props answer: offers = [[book, playerName, category, line, over, under, marketStructure]].
function propsAnswer(offers, extra = {}) {
  const books = Object.create(null);
  for (const [book, playerName, category, line, overPrice, underPrice, marketStructure] of offers) {
    (books[book] ??= { key: book, title: book, props: [] }).props.push({ playerName, category, line, overPrice, underPrice, marketStructure, lastUpdate: AT });
  }
  return { success: true, data: [{ gameId: 'nfl:A@B-20261216', homeTeam: 'B', awayTeam: 'A', commenceTime: '2026-12-16T01:00:00Z', books: Object.values(books), ...extra }], meta: { timestamp: AT } };
}
// A one-game odds answer with one book's moneyline outcomes.
function oddsAnswer(home, away, outcomes, extra = {}) {
  return { success: true, data: { fanduel: [{ eventId: `x:${away}@${home}-1`, home_team: home, away_team: away, commence_time: '2026-12-16T01:00:00Z', bookmakers: [{ key: 'fanduel', title: 'FanDuel', last_update: AT, markets: [{ key: 'h2h', outcomes }] }], ...extra }] }, meta: { timestamp: AT } };
}

test('props: one player however the books write him; two players of one name stay two', () => {
  const pairs = [
    ['Deebo Samuel', 'Deebo Samuel Sr.'], ['A.J. Barner', 'AJ Barner'], ['J. J Peterka', 'JJ Peterka'], ['Sebastian Aho (CAR)', 'Sebastian Aho'],
    ['Oronde Gadsden II', 'Oronde Gadsden'], ['James Cook III', 'James Cook'], ['Kyle Pitts Sr.', 'Kyle Pitts'], ['Marvin Harrison Jr.', 'Marvin Harrison'],
    ['Ken Griffey IV', 'Ken Griffey'],
  ];
  for (const [one, two] of pairs) {
    const result = props(propsAnswer([['fanduel', one, 'touchdowns', 0.5, 220, null], ['kalshi', two, 'touchdowns', 0.5, 257, null], ['novig', two, 'touchdowns', 0.5, 233, null]]));
    const rows = result.games[0].rows;
    assert.equal(rows.length, 1, `${one} / ${two}`);
    assert.deepEqual(rows[0].best.over, { price: 257, books: ['kalshi'], priced: 3 }, `${one} / ${two}: the best is over all three books`);
  }
  // "Elias Pettersson (#40)" and "(#25)" are two players of one team: never merged, and
  // "Elias Pettersson" alone cannot be told apart, so it is a row of its own
  const two = props(propsAnswer([['fanduel', 'Elias Pettersson (#40)', 'points', 0.5, -150, 120], ['novig', 'Elias Pettersson (#25)', 'points', 0.5, 300, -400], ['caesars', 'Elias Pettersson (#40)', 'points', 0.5, -140, 110]]));
  const rows = two.games[0].rows;
  assert.deepEqual(rows.map((r) => [r.key, Object.keys(r.prices).join()]), [['elias pettersson (#25)', 'novig'], ['elias pettersson (#40)', 'fanduel,caesars']]);
  // a two-word name ending in letters that look like a suffix is left alone
  assert.notEqual(props(propsAnswer([['fanduel', 'Jordan Sr', 'points', 0.5, 100, -120]])).games[0].rows[0].key, 'jordan');
});

test('props: "20+" and "over 19.5" are one bet, so one row, compared across books', () => {
  const result = props(propsAnswer([
    ['draftkings', 'Christian McCaffrey', 'touchdowns', 2, 200, null, 'milestone'],
    ['kalshi', 'Christian McCaffrey', 'touchdowns', 1.5, 245, -320, 'over_under'],
    ['fanduel', 'Christian McCaffrey', 'touchdowns', 1.5, 210, -290, 'over_under'],
  ]));
  const rows = result.games[0].rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'ou');
  assert.equal(rows[0].line, 1.5);
  assert.deepEqual(rows[0].prices.draftkings, { over: 200, under: null });
  assert.deepEqual(rows[0].best.over, { price: 245, books: ['kalshi'], priced: 3 });
  // alone, "2+" stays written as 2+
  const alone = props(propsAnswer([['draftkings', 'Christian McCaffrey', 'touchdowns', 2, 200, null, 'milestone'], ['caesars', 'Christian McCaffrey', 'touchdowns', 2, 190, null, 'milestone']]));
  assert.deepEqual([alone.games[0].rows[0].kind, alone.games[0].rows[0].line], ['plus', 2]);
});

test('odds: an odd team name is placed only when it clearly points to one side', () => {
  const ml = (home, away, outcomes) => odds(oddsAnswer(home, away, outcomes)).games[0]?.books[0]?.ml ?? null;
  // neither side named as the feed names it: placed only when the names are clear
  assert.equal(ml('Alexander Zverev', 'Mischa Zverev', [{ name: 'A. Zverev', price: -300 }, { name: 'M. Zverev', price: 250 }]), null);
  assert.equal(ml('North Carolina', 'NC State', [{ name: 'UNC', price: -150 }, { name: 'North Carolina State', price: 130 }]), null);
  assert.equal(ml('Hull City', 'Manchester City', [{ name: 'Tigers', price: -120 }, { name: 'City', price: 100 }]), null);
  // the first review's hard cases (team names two books might really use): a price is placed
  // on the right team or left out, never put on the other team, whichever way round they come
  const hard = [
    ['Athletic Club', 'Atletico Madrid', 'Ath Bilbao', 'Atl Madrid'], ['Manchester United', 'Manchester City', 'Man Utd', 'Man City'],
    ['Inter Milan', 'AC Milan', 'Internazionale', 'Milan'], ['Real Madrid', 'Atletico Madrid', 'R. Madrid', 'Atl. Madrid'],
    ['Sporting CP', 'Sporting Braga', 'Sporting Lisbon', 'Braga'], ['Paris Saint Germain', 'Paris FC', 'PSG', 'Paris'],
    ['Los Angeles Lakers', 'Los Angeles Clippers', 'L.A. Lakers', 'L.A. Clippers'], ['New York Rangers', 'New York Islanders', 'NYR', 'NYI'],
    ['Alexander Zverev', 'Mischa Zverev', 'Zverev A.', 'Zverev M.'], ['Miami (FL)', 'Miami (OH)', 'Miami', 'Miami OH'],
    ['Michigan', 'Michigan St', 'Michigan Wolverines', 'Michigan State Spartans'], ['USC', 'South Carolina', 'Southern California', 'S Carolina'],
    ['Rangers', 'Queens Park Rangers', 'Glasgow Rangers', 'QPR'], ['Club America', 'America de Cali', 'América', 'América de Cali'],
  ];
  for (const [home, away, bookHome, bookAway] of hard) {
    for (const outcomes of [[{ name: bookHome, price: -400 }, { name: bookAway, price: 300 }], [{ name: bookAway, price: 300 }, { name: bookHome, price: -400 }]]) {
      const got = ml(home, away, outcomes);
      assert.ok(got === null || (got.home === -400 && got.away === 300) || (got.home === -400 && got.away === null) || (got.home === null && got.away === 300), `${home} v ${away}: ${JSON.stringify(got)}`);
    }
  }
  assert.deepEqual(ml('Manchester City', 'Hull City', [{ name: 'Man City', price: -475 }, { name: 'Hull', price: 850 }]), { home: -475, away: 850, draw: null });
  // one side named, the other a name exactly as like both teams (here: like neither): left out
  assert.deepEqual(ml('Arsenal', 'Chelsea', [{ name: 'Arsenal', price: 120 }, { name: 'Qqq', price: 200 }]), { home: 120, away: null, draw: null });
  // a draw called "The Draw" is the draw, never the away side
  assert.deepEqual(ml('Arsenal', 'Chelsea', [{ name: 'Arsenal', price: 120 }, { name: 'The Draw', price: 400 }]), { home: 120, away: null, draw: 400 });
  // outcomes that are not objects are skipped, not fatal
  assert.deepEqual(ml('Arsenal', 'Chelsea', [null, null]), null);
  assert.deepEqual(ml('Arsenal', 'Chelsea', [null, { name: 'Arsenal', price: 120 }, 7, { name: 'Chelsea', price: 200 }]), { home: 120, away: 200, draw: null });
});

test('odds and props: without the feed\'s clock, a book\'s age is measured from when the answer arrived; a feed far behind is stale', () => {
  const old = new Date(RECORDED_AT - 14 * 86_400_000).toISOString(); // two weeks
  const body = oddsAnswer('Arsenal', 'Chelsea', [{ name: 'Arsenal', price: 120 }, { name: 'Chelsea', price: 200 }]);
  body.data.fanduel[0].bookmakers[0].last_update = old;
  delete body.meta.timestamp;
  const result = odds(body);
  assert.deepEqual(result.games[0].books, []);
  assert.equal(result.games[0].old.length, 1);
  const answer = propsAnswer([['fanduel', 'A Player', 'points', 20.5, -110, -110]]);
  answer.data[0].books[0].props[0].lastUpdate = old;
  delete answer.meta;
  assert.equal(props(answer).games.length, 0, 'no current price left');
  // the same answer replayed hours later: the feed's clock is far behind, so it is stale, also
  // when the answer says its board was 3 s old when it was made
  const replayed = oddsAnswer('Arsenal', 'Chelsea', [{ name: 'Arsenal', price: 120 }, { name: 'Chelsea', price: 200 }]);
  replayed.meta.timestamp = new Date(RECORDED_AT - 2 * 3600_000).toISOString();
  replayed.meta.freshness = { ageSeconds: 3, stale: false };
  replayed.data.fanduel[0].bookmakers[0].last_update = replayed.meta.timestamp;
  assert.equal(odds(replayed).feedStale, true);
  assert.equal(odds(replayed).at, RECORDED_AT - 2 * 3600_000, 'as old as the feed\'s clock says');
  assert.equal(odds(replayed).games[0].books.length, 1, 'its books are as current as its clock, so kept, under the notice');
  replayed.meta.timestamp = new Date(RECORDED_AT - OLD_PRICE_MS + 4000).toISOString();
  assert.equal(odds(replayed).feedStale, false);
  replayed.meta.timestamp = new Date(RECORDED_AT - OLD_PRICE_MS - 4000).toISOString();
  assert.equal(odds(replayed).feedStale, true);
  delete replayed.meta.freshness;
  assert.equal(odds(replayed).feedStale, true);
  const behind = propsAnswer([['fanduel', 'A Player', 'points', 20.5, -110, -110]]);
  behind.meta.timestamp = new Date(RECORDED_AT - 2 * 3600_000).toISOString();
  behind.data[0].books[0].props[0].lastUpdate = behind.meta.timestamp;
  assert.equal(props(behind).feedStale, true);
  // and its prices are as old as its own clock says: "not updating" then gives their real age
  assert.equal(props(behind).at, Date.parse(behind.meta.timestamp));
  assert.equal(odds({ ...replayed, meta: { timestamp: behind.meta.timestamp } }).at, Date.parse(behind.meta.timestamp));
  assert.equal(odds(oddsAnswer('Arsenal', 'Chelsea', [{ name: 'Arsenal', price: 120 }, { name: 'Chelsea', price: 200 }])).at, RECORDED_AT, 'a current feed: as old as its arrival');
});

test('odds: the feed\'s own age of its board is believed only up to a year', () => {
  for (const age of [1e13, 1e18, 1e308, -5, 'x', Infinity]) {
    const body = copy(fixture('soccer-odds'));
    body.meta.freshness = { ageSeconds: age, stale: false };
    const at = odds(body).at;
    assert.ok(Number.isFinite(at) && at >= RECORDED_AT - 31_536_000_000 && at <= RECORDED_AT, `${age}`);
    assert.doesNotThrow(() => new Date(at).toISOString());
  }
});

test('a "live" game is one a book with current prices calls live; a book left out as old does not count', () => {
  const body = oddsAnswer('Arsenal', 'Chelsea', [{ name: 'Arsenal', price: 120 }, { name: 'Chelsea', price: 200 }], { status: 'live' });
  assert.equal(odds(body).games[0].live, true);
  body.data.fanduel[0].bookmakers[0].last_update = new Date(RECORDED_AT - 3600_000).toISOString();
  assert.equal(odds(body).games[0].live, false);
  assert.equal(props(propsAnswer([['fanduel', 'A Player', 'points', 20.5, -110, -110]], { isLive: true })).games[0].live, true);
});

test('feed keys that every object has ("__proto__", "constructor") are not books or categories', () => {
  const body = JSON.parse(`{"success":true,"data":{"__proto__":[{"eventId":"x:A@B-1","home_team":"B","away_team":"A","commence_time":"2026-12-16T01:00:00Z","bookmakers":[{"key":"__proto__","markets":[{"key":"h2h","outcomes":[{"name":"B","price":120},{"name":"A","price":-140}]}]}]}],"constructor":[]},"meta":{"timestamp":"${AT}"}}`);
  assert.deepEqual(odds(body).games, []);
  const answer = propsAnswer([['constructor', 'A Player', 'points', 20.5, -110, -110], ['fanduel', 'A Player', 'constructor', 20.5, -110, -110], ['fanduel', 'A Player', 'toString', 20.5, -110, -110], ['novig', 'A Player', 'points', 20.5, -105, -115]]);
  const game = props(answer).games[0];
  assert.deepEqual(game.books.map((b) => b.key), ['novig']);
  assert.deepEqual(game.rows.map((r) => r.category), ['points']);
});

test('an answer can hold only so much: games, books and lines are capped, far above the real recordings', () => {
  const many = { success: true, data: { fanduel: [] }, meta: { timestamp: AT } };
  for (let i = 0; i < MOST_GAMES + 500; i++) many.data.fanduel.push({ eventId: `x:A${i}@B${i}-1`, home_team: `B${i}`, away_team: `A${i}`, commence_time: '2026-12-16T01:00:00Z', bookmakers: [{ key: 'fanduel', last_update: AT, markets: [{ key: 'h2h', outcomes: [{ name: `B${i}`, price: 120 }, { name: `A${i}`, price: -140 }] }] }] });
  assert.equal(odds(many).games.length, MOST_GAMES);
  // one game with 100 books
  const crowded = { success: true, data: {}, meta: { timestamp: AT } };
  for (let i = 0; i < 100; i++) crowded.data[`book${i}`] = [{ eventId: 'x:A@B-1', home_team: 'B', away_team: 'A', commence_time: '2026-12-16T01:00:00Z', bookmakers: [{ key: `book${i}`, last_update: AT, markets: [{ key: 'h2h', outcomes: [{ name: 'B', price: 120 }, { name: 'A', price: -140 }] }] }] }];
  assert.equal(odds(crowded).games[0].books.length, MOST_BOOKS);
  const offers = [];
  for (let i = 0; i < MOST_ROWS + 500; i++) offers.push(['fanduel', `Player ${i}`, 'points', 20.5, -110, -110]);
  for (let i = 0; i < 100; i++) offers.push([`book${i}`, 'A Player', 'points', 20.5, -110, -110]);
  const game = props(propsAnswer(offers)).games[0];
  assert.equal(game.books.length, MOST_BOOKS);
  assert.equal(game.rows.length, MOST_ROWS);
  // the largest real answers are far below every cap
  assert.equal(odds(fixture('soccer-odds')).games.length < MOST_GAMES / 3, true);
});

test('feed text: control characters become spaces; zero-width and direction-changing ones are dropped', () => {
  const S = String.fromCharCode;
  const body = oddsAnswer(`Ars${S(0x200b)}enal${S(0x202e)}`, `Chel${S(0x0a)}sea${S(0x2066)}`, [{ name: 'Arsenal', price: 120 }, { name: 'Chelsea', price: 200 }]);
  body.data.fanduel[0].bookmakers[0].title = `Fan${S(0x85)}Duel${S(0xfeff)}`;
  const game = odds(body).games[0];
  assert.equal(game.home, 'Arsenal');
  assert.equal(game.away, 'Chel sea');
  assert.equal(game.books[0].title, 'Fan Duel');
});

test('one odd time in the feed (an object, a deep array) costs that one value, never the whole answer', () => {
  const deep = JSON.parse('['.repeat(5000) + ']'.repeat(5000)); // Date.parse throws on it
  const odd = { toString: 1, valueOf: 1 }; // and on this
  const body = oddsAnswer('Arsenal', 'Chelsea', [{ name: 'Arsenal', price: 120 }, { name: 'Chelsea', price: 200 }]);
  const event = (home, away, start) => ({ ...copy(body.data.fanduel[0]), eventId: `x:${away}@${home}-1`, home_team: home, away_team: away, commence_time: start });
  body.data.fanduel.push(event('Everton', 'Fulham', '2026-12-16T03:00:00Z'), event('Leeds', 'Wolves', odd));
  body.data.fanduel[1].bookmakers[0].markets[0].outcomes = [{ name: 'Everton', price: 110 }, { name: 'Fulham', price: 230 }];
  body.data.fanduel[0].bookmakers[0].last_update = deep; // that book's time is unknown: it is kept
  body.meta.timestamp = odd; // no feed clock: ages from the arrival
  const result = odds(body);
  assert.deepEqual(result.games.map((g) => [g.home, g.books.length]), [['Arsenal', 1], ['Everton', 1]], 'the game with no start time is left out, the rest kept');
  const answer = propsAnswer([['fanduel', 'A Player', 'points', 20.5, -110, -110], ['novig', 'A Player', 'points', 20.5, -105, -115]]);
  answer.data[0].books[0].props[0].lastUpdate = odd;
  answer.data.push({ ...copy(answer.data[0]), gameId: 'nfl:C@D-20261216', commenceTime: deep });
  answer.meta.timestamp = deep;
  const kept = props(answer);
  assert.equal(kept.games.length, 1);
  assert.equal(Object.keys(kept.games[0].rows[0].prices).length, 2);
});

test('feed text is cut to length: names, titles and players', () => {
  const long = 'N'.repeat(500);
  const result = odds(oddsAnswer(long, 'Chelsea', [{ name: long, price: 120 }, { name: 'Chelsea', price: 200 }]));
  assert.equal(result.games[0].home.length, 80);
  const answer = props(propsAnswer([['fanduel', 'P'.repeat(500), 'points', 20.5, -110, -110]]));
  assert.equal(answer.games[0].rows[0].player.length, 100);
});

test('an answer at every cap is cut to the cap: 15,000 book rows or prices kept from one answer', async () => {
  const { MOST_ENTRIES } = await import('../src/normalize.js');
  assert.equal(MOST_ENTRIES, 15_000);
  // 1,000 games of 20 books: 20,000 book rows
  const body = { success: true, data: {}, meta: { timestamp: AT } };
  for (let b = 0; b < 20; b++) {
    body.data[`book${b}`] = Array.from({ length: 1000 }, (_, g) => ({
      eventId: `x:A${g}@H${g}-1`, home_team: `Home ${g}`, away_team: `Away ${g}`, commence_time: '2026-12-16T01:00:00Z',
      bookmakers: [{ key: `book${b}`, title: `Book ${b}`, last_update: AT, markets: [{ key: 'h2h', outcomes: [{ name: `Home ${g}`, price: 120 }, { name: `Away ${g}`, price: -140 }] }] }],
    }));
  }
  const kept = odds(body).games.reduce((sum, g) => sum + g.books.length + g.old.length, 0);
  assert.equal(kept, MOST_ENTRIES);
  // 10 games of 2,000 player lines from one book: 20,000 prices
  const answer = { success: true, data: [], meta: { timestamp: AT } };
  for (let g = 0; g < 10; g++) {
    const list = Array.from({ length: 2000 }, (_, r) => ({ playerName: `Player ${g} ${r}`, category: 'points', line: 10.5, overPrice: -110, underPrice: -110, lastUpdate: AT }));
    answer.data.push({ gameId: `nba:A${g}@H${g}-20261216`, homeTeam: `H${g}`, awayTeam: `A${g}`, commenceTime: '2026-12-16T01:00:00Z', books: [{ key: 'fanduel', title: 'FanDuel', props: list }] });
  }
  assert.equal(props(answer).games.reduce((sum, g) => sum + g.rows.length, 0), MOST_ENTRIES);
});

test('odds: when the feed says how old its board is, that is the age shown, also when the feed is behind', () => {
  // The API's timestamp is when its data was made, and ageSeconds is how long before the answer.
  for (const behind of [60, 181, 300, 1800]) {
    const body = copy(fixture('nba-odds'));
    const dataAt = RECORDED_AT - behind * 1000;
    body.meta.timestamp = new Date(dataAt).toISOString();
    body.meta.freshness = { ageSeconds: behind, stale: behind > 90 };
    const result = odds(body);
    assert.equal(result.at, dataAt, `${behind} s behind`);
    assert.equal(result.feedStale, behind > 90, `${behind} s behind`);
  }
  // This server's clock 2 minutes ahead of the API's: the feed's own age (4 s) counts, not the
  // clocks. More than 3 minutes ahead, an answer cannot be told from one replayed later: stale.
  const ahead = copy(fixture('nba-odds'));
  ahead.meta.timestamp = new Date(RECORDED_AT - 120_000 - 4000).toISOString();
  ahead.meta.freshness = { ageSeconds: 4, stale: false };
  assert.equal(odds(ahead).feedStale, false);
  assert.equal(odds(ahead).at, RECORDED_AT - 4000);
  // the same 2 minutes ahead with a board 100 s old: 100 s counts, not the 220 s between the clocks
  ahead.meta.timestamp = new Date(RECORDED_AT - 120_000 - 100_000).toISOString();
  ahead.meta.freshness = { ageSeconds: 100, stale: false };
  assert.equal(odds(ahead).feedStale, false);
  assert.equal(odds(ahead).at, RECORDED_AT - 100_000);
  ahead.meta.freshness = { ageSeconds: 4, stale: false };
  ahead.meta.timestamp = new Date(RECORDED_AT - 600_000 - 4000).toISOString();
  assert.equal(odds(ahead).feedStale, true);
  assert.equal(odds(ahead).at, RECORDED_AT - 600_000 - 4000);
  // the player props feed gives no age of its own: there the clocks are compared (the README says so)
  const propsAhead = propsAnswer([['fanduel', 'A Player', 'points', 20.5, -110, -110]]);
  propsAhead.meta.timestamp = ahead.meta.timestamp;
  assert.equal(props(propsAhead).feedStale, true);
});

test('the answer\'s Date header (plus Age when a cache held it) is the data source\'s clock: this server\'s clock being off changes nothing, and a replay is stale, also through a cache', () => {
  const A = Math.floor(RECORDED_AT / 1000) * 1000; // when the API sent its answer, by its clock
  const date = (ms) => new Date(ms).toUTCString();
  const DAY = 86_400_000;
  const make = (behindMs, ageSeconds) => {
    const body = copy(fixture('nba-odds'));
    body.meta.timestamp = new Date(A - behindMs).toISOString();
    body.meta.freshness = { ageSeconds, stale: ageSeconds > 90 };
    return body;
  };
  const read = (body, headers, off, kind = normalizeOdds) => {
    const receivedAt = A + off; // this server's clock, `off` from the API's
    const r = kind(body, { receivedAt, sent: sentAt(headers, receivedAt) });
    return { stale: r.feedStale, age: receivedAt - r.at };
  };
  const answer = make(4000, 4);
  const playerProps = propsAnswer([['fanduel', 'A Player', 'points', 20.5, -110, -110]]);
  playerProps.meta.timestamp = new Date(A).toISOString(); // the props feed's time is the API's time of the answer
  playerProps.data[0].books[0].props[0].lastUpdate = new Date(A - 10_000).toISOString();
  for (const off of [-600_000, 0, 600_000]) {
    // this server's clock 10 minutes slow, right, 10 minutes fast: the board is 4 s old
    assert.deepEqual(read(answer, { date: date(A) }, off), { stale: false, age: 4000 }, `${off}`);
    assert.equal(read(playerProps, { date: date(A) }, off, normalizeProps).stale, false, `props ${off}`);
    // a recorded answer replayed 2 h later, by a server that sends its own Date, or through a
    // cache that kept the first Date and added Age (even one more than 32 days old)
    const replayed = make(7200_000 + 3000, 3);
    for (const headers of [{ date: date(A) }, { date: date(A - 7200_000), age: '7200' }, { date: date(A - 40 * DAY - 7200_000), age: String(40 * 86_400 + 7200) }]) {
      assert.deepEqual(read(replayed, headers, off), { stale: true, age: 7203_000 }, `${off} ${JSON.stringify(headers)}`);
    }
    // a stuck feed whose own age is 181 s shows 181 s
    assert.deepEqual(read(make(181_000, 181), { date: date(A) }, off), { stale: true, age: 181_000 }, `${off}`);
    // a cache that held a 4 s old board for 100 s: 104 s old; for 177 s: 181 s, stale
    assert.deepEqual(read(answer, { date: date(A - 100_000), age: '100' }, off), { stale: false, age: 104_000 }, `${off}`);
    assert.deepEqual(read(answer, { date: date(A - 177_000), age: '177' }, off), { stale: true, age: 181_000 }, `${off}`);
  }
  // Not caught (the README says so): a replay that sends the first Date again with no Age looks
  // like a fresh answer to a server whose clock is fast.
  assert.deepEqual(read(make(7200_000 + 3000, 3), { date: new Date(A - 7200_000).toUTCString() }, 0), { stale: false, age: 3000 });
  // a Date that is missing, is not an HTTP date, or is more than 32 days from this server's
  // clock: the arrival time stands in, as without one (a fast clock makes the feed look behind)
  for (const headers of [{}, { date: 'yesterday' }, { date: new Date(A).toISOString() }, { date: date(A).replace('GMT', 'UTC') }, { date: 'Tue, 99 Dec 2026 99:99:99 GMT' }, { date: 'Tue, 15 Dec 2026 04:99:30 GMT' }, { date: 'Tue, 00 Dec 2026 04:57:30 GMT' }, { date: 'Tue, 15 Dec 2026 24:57:30 GMT' }, { date: date(A + 40 * DAY) }, { date: date(A - 40 * DAY) }, { date: date(A), age: '9999999999' }]) {
    assert.equal(sentAt(headers, A + 600_000), null, JSON.stringify(headers));
    assert.deepEqual(read(answer, headers, 600_000), read(answer, null, 600_000), JSON.stringify(headers));
  }
  assert.deepEqual(read(answer, null, 600_000), { stale: true, age: 604_000 });
  assert.equal(read(playerProps, {}, 600_000, normalizeProps).stale, true);
  // an answer with no feed time of its own: each book's last update is measured against the
  // Date, so a book 1 minute old stays in on a clock 10 minutes fast
  const untimed = oddsAnswer('B', 'A', [{ name: 'B', price: -110 }, { name: 'A', price: 100 }]);
  delete untimed.meta.timestamp;
  untimed.data.fanduel[0].bookmakers[0].last_update = new Date(A - 60_000).toISOString();
  const bookCount = (headers) => normalizeOdds(untimed, { receivedAt: A + 600_000, sent: sentAt(headers, A + 600_000) }).games[0].books.length;
  assert.equal(bookCount({ date: date(A) }), 1);
  assert.equal(bookCount({}), 0);
  // an Age that is not a whole number of seconds is left out
  assert.deepEqual(sentAt({ date: date(A), age: '-5' }, A), { at: A, held: 0 });
  assert.deepEqual(sentAt({ date: date(A), age: '30' }, A), { at: A + 30_000, held: 30_000 });
});

test('odds: without the feed\'s own age, a feed up to 3 minutes behind is current and one further behind is stale', () => {
  for (const [behind, stale] of [[170, false], [200, true]]) {
    const body = copy(fixture('nba-odds'));
    delete body.meta.freshness;
    body.meta.timestamp = new Date(RECORDED_AT - behind * 1000).toISOString();
    assert.equal(odds(body).feedStale, stale, `${behind} s behind`);
    assert.equal(odds(body).at, stale ? RECORDED_AT - behind * 1000 : RECORDED_AT, `${behind} s behind`);
  }
});

test('a feed time at the very edge of what a date can hold never gives a board time that cannot be shown', () => {
  const metas = [
    { timestamp: '-271821-04-20T00:00:00.000Z', freshness: { ageSeconds: 1 } },
    { timestamp: '-271821-04-20T00:00:00.000Z' },
    { timestamp: '-271821-04-20T00:00:01.000Z', freshness: { ageSeconds: 2 } },
    { timestamp: '+275760-09-13T00:00:00.000Z', freshness: { ageSeconds: 1 } },
  ];
  for (const meta of metas) {
    const o = copy(fixture('nba-odds'));
    o.meta = meta;
    const p = propsAnswer([['fanduel', 'A Player', 'points', 20.5, -110, -110]]);
    p.meta = meta;
    for (const at of [odds(o).at, props(p).at]) assert.doesNotThrow(() => new Date(at).toISOString(), JSON.stringify(meta));
    // and with an answer Date a day ahead of, or behind, this server's clock
    for (const shift of [86_400_000, -86_400_000]) {
      const sent = sentAt({ date: new Date(RECORDED_AT + shift).toUTCString() }, RECORDED_AT);
      for (const at of [normalizeOdds(o, { receivedAt: RECORDED_AT, sent }).at, normalizeProps(p, { receivedAt: RECORDED_AT, sent }).at]) {
        assert.doesNotThrow(() => new Date(at).toISOString(), `${JSON.stringify(meta)} ${shift}`);
      }
    }
  }
});

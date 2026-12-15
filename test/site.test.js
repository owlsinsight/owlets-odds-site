// The site as a visitor sees it: every test starts the real server against a pretend data
// source that serves the recorded answers, then reads pages over HTTP.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startSite, fakeSource, recorded, demoRoutes, fixture, copy, text, gameBlock, tableRows, later, REFUSAL, NO_DATA, RECORDED_AT } from './helpers.js';
import { createUpstream } from '../src/upstream.js';

const NUGGETS = 'denver-nuggets-at-portland-trail-blazers-20261216';
const SPURS = 'san-antonio-spurs-at-cleveland-cavaliers-20261216';
const PELICANS = 'new-orleans-pelicans-at-los-angeles-lakers-20261215';

// The text of the table row that starts with `heading` ("Novig", "O 8.5").
const row = (html, heading) => tableRows(html).map(text).find((line) => line.startsWith(heading + ' ') || line === heading);

test('odds board: the best price on each side, and the book that has it', async () => {
  const site = await startSite();
  try {
    const response = await site.get('/nba');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    const html = await response.text();
    // negative moneyline, positive moneyline, spread and total (four books hang 231.5)
    assert.equal(
      gameBlock(html, NUGGETS),
      '11:10 PM Compare 6 books ' +
        'Denver Nuggets \u2212115 Novig \u22121.5 \u2212102 Novig O 231.5 \u2212104 Novig ' +
        'Portland Trail Blazers +113 Novig +1.5 \u2212100 Novig U 231.5 \u2212100 Novig',
    );
    assert.equal(
      gameBlock(html, SPURS),
      '8:10 PM Compare 6 books ' +
        'San Antonio Spurs \u2212186 Novig \u22124.5 \u2212109 Caesars O 226.5 +108 Novig ' +
        'Cleveland Cavaliers +182 Novig +4.5 +106 Novig U 226.5 \u2212110 FanDuel',
    );
    // a game in play is not compared: its pre-game prices at some books would look like the best
    assert.equal(gameBlock(html, PELICANS), '10:10 PM Live Game page New Orleans Pelicans Prices are not compared once a game has started. Los Angeles Lakers');
    // games in start order, under the day they start in the site's time zone
    assert.ok(html.indexOf(PELICANS) < html.indexOf(SPURS) && html.indexOf(SPURS) < html.indexOf(NUGGETS));
    assert.deepEqual([...html.matchAll(/<tbody role="rowgroup" class="day">.*?<th[^>]*>(.*?)<\/th>/g)].map((m) => m[1]), ['Monday, December 14', 'Tuesday, December 15']);
    assert.match(html, new RegExp(`href="/nba/game/${NUGGETS}"`));
    assert.match(text(html), /The best price on each side across 6 sportsbooks\. Times are ET\./);
    assert.match(text(html), /Updated 11:57:27 PM EST\. Prices here refresh about every 30 seconds\. Reload/);
  } finally {
    await site.stop();
  }
});

test('odds board: BOOKS narrows the comparison, and tied books are both counted', async () => {
  const site = await startSite({ env: { BOOKS: 'pinnacle,betmgm,draftkings,caesars,fanduel' } });
  try {
    const html = await site.page('/nba');
    assert.equal(
      gameBlock(html, NUGGETS),
      '11:10 PM Compare 5 books ' +
        'Denver Nuggets \u2212116 Pinnacle \u22121.5 \u2212105 Pinnacle, 1 more O 231.5 \u2212108 BetMGM ' +
        'Portland Trail Blazers +104 Caesars +1.5 \u2212107 Pinnacle U 231.5 \u2212108 DraftKings',
    );
    assert.ok(!html.includes('Novig'));
  } finally {
    await site.stop();
  }
});

test('odds board: a game only one book prices shows that book, with a plain link (nothing to compare)', async () => {
  const site = await startSite({ env: { BOOKS: 'novig' } });
  try {
    const html = await site.page('/nba');
    assert.match(text(html), /The best price on each side across 1 sportsbook\. Times are ET\./);
    assert.equal(
      gameBlock(html, NUGGETS),
      '11:10 PM Game page ' +
        'Denver Nuggets \u2212115 Novig \u22121.5 \u2212102 Novig O 231.5 \u2212104 Novig ' +
        'Portland Trail Blazers +113 Novig +1.5 \u2212100 Novig U 231.5 \u2212100 Novig',
    );
  } finally {
    await site.stop();
  }
});

test('odds board: decimal prices', async () => {
  const site = await startSite({ env: { ODDS_FORMAT: 'decimal' } });
  try {
    const html = await site.page('/nba');
    assert.equal(
      gameBlock(html, NUGGETS),
      '11:10 PM Compare 6 books ' +
        'Denver Nuggets 1.87 Novig \u22121.5 1.98 Novig O 231.5 1.96 Novig ' +
        'Portland Trail Blazers 2.13 Novig +1.5 2.00 Novig U 231.5 2.00 Novig',
    );
  } finally {
    await site.stop();
  }
});

test('odds board: times follow TIMEZONE', async () => {
  const site = await startSite({ env: { TIMEZONE: 'America/Los_Angeles' } });
  try {
    const html = await site.page('/nba');
    assert.match(gameBlock(html, NUGGETS), /^8:10 PM /);
    assert.match(text(html), /Times are PT\./, 'the zone\'s year-round name: right on both sides of a clock change');
    assert.match(text(html), /Updated 8:57:27 PM PST\./);
  } finally {
    await site.stop();
  }
});

test('the home page is the first sport in SPORTS, and the switcher lists only those sports', async () => {
  const site = await startSite({ env: { SPORTS: 'nhl,nba' } });
  try {
    const home = await site.page('/');
    assert.match(home, /<h1>NHL odds<\/h1>/);
    const nav = home.slice(home.indexOf('<nav aria-label="Sports">'), home.indexOf('</nav>'));
    assert.deepEqual([...nav.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]), ['/nhl', '/nba']);
    assert.match(nav, /<a href="\/nhl" aria-current="page">NHL<\/a>/);
    assert.equal((await site.get('/mlb')).status, 404, 'a sport that is not in SPORTS has no page');
    assert.equal((await site.get('/nfl/props')).status, 404);
  } finally {
    await site.stop();
  }
});

test('game page: every book in a row, the best price on each side marked, a missing market shown as a dash', async () => {
  const site = await startSite();
  try {
    const response = await site.get(`/nba/game/${SPURS}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<h1>San Antonio Spurs at Cleveland Cavaliers<\/h1>/);
    assert.match(text(html), /Tuesday, December 15, 8:10 PM EST/);
    const odds = html.slice(html.indexOf('<table class="prices odds">'), html.indexOf('</table>'));
    assert.equal(row(odds, 'Novig'), 'Novig best \u2212186 best +182 \u22124.5 \u2212113 best +4.5 +106 best 226.5 +108 226.5 \u2212111');
    assert.equal(row(odds, 'Caesars'), 'Caesars \u2212197 +166 best \u22124.5 \u2212109 +4.5 \u2212109 226.5 \u2212108 226.5 \u2212111');
    assert.equal(row(odds, 'FanDuel'), 'FanDuel \u2212198 +166 \u22124.5 \u2212112 +4.5 \u2212108 226.5 \u2212110 best 226.5 \u2212110');
    // DraftKings has no moneyline for this game
    assert.equal(row(odds, 'DraftKings'), 'DraftKings \u2013 \u2013 \u22124.5 \u2212115 +4.5 \u2212105 225.5 \u2212114 225.5 \u2212106');
    // Pinnacle is on another spread and total: shown, never marked, though +5 -105 looks better than +4.5 -109
    assert.equal(row(odds, 'Pinnacle'), 'Pinnacle \u2212198 +172 \u22125 \u2212107 +5 \u2212105 226 \u2212105 226 \u2212109');
    assert.equal(odds.match(/class="best"/g).length, 6, 'one best price for each of the six sides');
    assert.match(text(html), /compared at the line most books offer \(Cleveland Cavaliers \+4\.5, total 226\.5\)/);
    // a real table: column and row headers
    assert.match(odds, /<th scope="col" rowspan="2" class="pin">Sportsbook<\/th><th scope="colgroup" colspan="2">Moneyline<\/th>/);
    assert.match(odds, /<th scope="row" class="pin">Novig<\/th>/);
  } finally {
    await site.stop();
  }
});

const lineLabels = (html) => [...html.matchAll(/<th scope="row" class="line">(.*?)<\/th>/g)].map((m) => text(m[1]));

test('game page: the game\'s player props, when the plan has them: each player\'s main line', async () => {
  const site = await startSite();
  try {
    const html = await site.page(`/nba/game/${SPURS}`);
    const props = html.slice(html.indexOf('<h2>Player props</h2>'));
    const points = props.slice(props.indexOf('<h3>Points</h3>'), props.indexOf('<h3>Rebounds</h3>'));
    // one line per player, the one most books offer: Mitchell 24.5 (four books; not DraftKings' 23.5
    // or Caesars' 15+, which is over 14.5), Harris 8.5 (four books; not Caesars' 5+ or Kalshi's 9.5)
    assert.deepEqual(lineLabels(points), ['O 24.5', 'U 24.5', 'O 8.5', 'U 8.5']);
    assert.equal(row(points, 'Tobias Harris O 8.5'), 'Tobias Harris O 8.5 +102 FanDuel best +102 \u2212116 \u2212108 \u2013 \u2212107');
    assert.deepEqual([...props.matchAll(/<h3>(.*?)<\/h3>/g)].map((m) => m[1]), ['Points', 'Rebounds', 'Threes made', 'Double-double']);
    assert.ok(!props.includes('Jamal Murray'), 'only this game\'s players');
    // 16 lines: a "N+" line shares the row of the over at N - 0.5 (Caesars' Harris 1+ threes is over 0.5)
    assert.match(text(props), /Showing 8 of 16 lines: the line most books offer for each player\. All player props for this game/);
    assert.ok(props.includes(`<a href="/nba/props?game=${SPURS}">All player props for this game</a>`));
    // the page shows both, so it names both paces
    assert.match(text(html), /Updated 11:57:27 PM EST\. Odds here refresh about every 30 seconds and player props about every 90 seconds\. Reload/);
  } finally {
    await site.stop();
  }
});

test('game page: with many players it shows the first categories and says how much is left out', async () => {
  const routes = recorded();
  const body = copy(fixture('nba-props'));
  const game = body.data.find((g) => g.homeTeam === 'Cleveland Cavaliers');
  const prop = (n, category, line) => ({ playerName: `Player ${String(n).padStart(2, '0')}`, category, line, overPrice: -110, underPrice: -110, lastUpdate: body.meta.timestamp, marketStructure: 'over_under' });
  const many = [];
  for (let n = 1; n <= 35; n += 1) many.push(prop(n, 'rebounds', 4.5), prop(n, 'points', 10.5), prop(n, 'points', 12.5));
  game.books = [{ key: 'draftkings', title: 'DraftKings', lastUpdate: body.meta.timestamp, props: many }, { key: 'novig', title: 'Novig', lastUpdate: body.meta.timestamp, props: many.filter((p) => p.line !== 12.5) }];
  routes['/api/v1/nba/props'] = { body };
  const site = await startSite({ routes });
  try {
    const props = await site.page(`/nba/game/${SPURS}`);
    const points = props.slice(props.indexOf('<h3>Points</h3>'), props.indexOf('<h3>Rebounds</h3>'));
    const rebounds = props.slice(props.indexOf('<h3>Rebounds</h3>'));
    // 35 players x (points 10.5 at two books, points 12.5 at one, rebounds 4.5) = 105 lines, 70 of them
    // main lines; the page holds 60: all 35 in points (never the 12.5), then the first 25 in rebounds
    assert.equal(lineLabels(points).length, 70);
    assert.ok(lineLabels(points).every((label) => label === 'O 10.5' || label === 'U 10.5'));
    assert.equal(lineLabels(rebounds).length, 50);
    assert.match(rebounds, />Player 25</);
    assert.doesNotMatch(rebounds, />Player 26</);
    assert.match(text(props), /Showing 60 of 105 lines: the line most books offer for each player, in the first categories\. All player props for this game/);
  } finally {
    await site.stop();
  }
});

test('game page: a draw column for soccer, home side first', async () => {
  const site = await startSite({ env: { SPORTS: 'soccer' } });
  try {
    const board = await site.page('/soccer');
    const slug = board.match(/href="\/soccer\/game\/([a-z0-9-]*manchester-city[a-z0-9-]*)"/)[1];
    assert.match(gameBlock(board, slug), /Manchester City \u2212365 Novig .* Hull City \+1100 Hard Rock .* Draw \+617 Pinnacle$/);
    const html = await site.page(`/soccer/game/${slug}`);
    assert.match(html, /<h1>Manchester City vs Hull City<\/h1>/);
    assert.match(html, /<th scope="colgroup" colspan="3">Moneyline<\/th>/);
    // FanDuel calls the teams "Man City" and "Hull": its prices still land under the right team
    assert.match(row(html, 'FanDuel'), /^FanDuel \u2212475 \+850 \+550 /);
    // Hard Rock lists only "Over 7.5": no total shown for it
    assert.match(row(html, 'Hard Rock'), /\u2013 \u2013$/);
  } finally {
    await site.stop();
  }
});

test('game page: a game whose books are all out of date shows no prices and says which books', async () => {
  const routes = recorded();
  const body = copy(fixture('nba-odds'));
  for (const events of Object.values(body.data)) {
    for (const event of events) if (event.eventId.includes('Denver Nuggets')) event.bookmakers[0].last_update = '2026-12-15T04:40:00.000Z';
  }
  routes['/api/v1/nba/odds'] = { body };
  const site = await startSite({ routes });
  try {
    const board = await site.page('/nba');
    assert.equal(gameBlock(board, NUGGETS), '11:10 PM Game page Denver Nuggets \u2013 \u2013 \u2013 Portland Trail Blazers \u2013 \u2013 \u2013');
    const html = await site.page(`/nba/game/${NUGGETS}`);
    assert.match(text(html), /No current prices for this game\./);
    assert.match(text(html), /Not shown, because their prices for this game are more than 3 minutes old: Pinnacle \(last update 11:40 PM\), FanDuel/);
    const oddsPart = html.slice(0, html.indexOf('<h2>Player props</h2>'));
    assert.ok(oddsPart.includes('<h2>Odds</h2>') && !oddsPart.includes('<table'), 'no odds table');
  } finally {
    await site.stop();
  }
});

test('props board: by player and line, each book\'s over and under, the best of each marked', async () => {
  const site = await startSite();
  try {
    const response = await site.get('/nba/props');
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<h1>NBA player props<\/h1>/);
    // the default game is the next one to start
    assert.match(html, /<h2>San Antonio Spurs at Cleveland Cavaliers<\/h2>/);
    const points = html.slice(html.indexOf('<h3>Points</h3>'), html.indexOf('<h3>Rebounds</h3>'));
    assert.deepEqual([...points.matchAll(/<th scope="col"[^>]*>(.*?)<\/th>/g)].map((m) => m[1]), ['Player', 'Line', 'Best', 'FanDuel', 'DraftKings', 'Caesars', 'Kalshi', 'Novig']);
    assert.equal(row(points, 'Tobias Harris O 8.5'), 'Tobias Harris O 8.5 +102 FanDuel best +102 \u2212116 \u2212108 \u2013 \u2212107');
    assert.equal(row(points, 'U 8.5'), 'U 8.5 \u2212110 DraftKings \u2212136 best \u2212110 \u2212124 \u2013 \u2212151');
    // a line only one book prices is shown but not called "best"
    assert.equal(row(points, '5+'), '5+ \u2212380 Caesars \u2013 \u2013 \u2212380 \u2013 \u2013');
    assert.equal(row(points, 'O 9.5'), 'O 9.5 +138 Kalshi \u2013 \u2013 \u2013 +138 \u2013');
    // Kalshi has the best price on both sides of Mitchell's 24.5
    assert.equal(row(points, 'Donovan Mitchell O 24.5'), 'Donovan Mitchell O 24.5 \u2212100 Kalshi \u2212120 \u2013 \u2212117 best \u2212100 \u2212104');
    assert.equal(row(points, 'U 24.5'), 'U 24.5 \u2212104 Kalshi \u2212110 \u2013 \u2212114 best \u2212104 \u2212111');
    assert.match(points, /<th scope="rowgroup" class="who pin" rowspan="5">Tobias Harris<\/th>/);
    assert.match(points, /<tbody data-player="tobias harris">/);
  } finally {
    await site.stop();
  }
});

test('props board: the game, category and player filters work from the address alone', async () => {
  const site = await startSite();
  try {
    const all = await site.page('/nba/props');
    // a plain GET form: no script needed
    assert.match(all, /<form class="filters" method="get" action="\/nba\/props">/);
    assert.match(all, new RegExp(`<option value="${SPURS}" selected>San Antonio Spurs at Cleveland Cavaliers, Tue, Dec 15 8:10 PM</option>`));
    assert.match(all, new RegExp(`<option value="${NUGGETS}">Denver Nuggets at Portland Trail Blazers, Tue, Dec 15 11:10 PM</option>`));
    assert.match(all, /<option value="rebounds">Rebounds<\/option>/);
    const headings = (html) => [...html.matchAll(/<h3>(.*?)<\/h3>/g)].map((m) => m[1]);
    assert.deepEqual(headings(all), ['Points', 'Rebounds', 'Threes made', 'Double-double']);

    const game = await site.page(`/nba/props?game=${NUGGETS}`);
    assert.match(game, /<h2>Denver Nuggets at Portland Trail Blazers<\/h2>/);
    assert.ok(game.includes('Jamal Murray') && !game.includes('Tobias Harris'));

    const category = await site.page('/nba/props?category=rebounds');
    assert.deepEqual(headings(category), ['Rebounds']);
    assert.match(category, /<option value="rebounds" selected>/);

    const player = await site.page('/nba/props?q=MITCHELL');
    assert.ok(player.includes('Donovan Mitchell') && !player.includes('data-player="tobias harris"'));
    assert.match(player, /name="q" value="mitchell"/);

    const none = await site.page('/nba/props?q=nobody');
    assert.match(text(none), /No lines match\. Show every line for this game/);

    // values the site does not know fall back to the default view
    const odd = await site.page('/nba/props?game=no-such-game&category=no_such_category');
    assert.match(odd, /<h2>San Antonio Spurs at Cleveland Cavaliers<\/h2>/);
    assert.deepEqual(headings(odd), headings(all));
  } finally {
    await site.stop();
  }
});

test('props board: yes-or-no markets, milestones, and prices left out for being old', async () => {
  const site = await startSite();
  try {
    const html = await site.page('/nhl/props');
    const first = html.slice(html.indexOf('<h3>First goal</h3>'));
    assert.equal(row(first, 'Jackson Blake Yes'), 'Jackson Blake Yes +1400 FanDuel best +1400 +1200 +733');
    const points = html.slice(html.indexOf('<h3>Points</h3>'), html.indexOf('<h3>Goals</h3>'));
    // Caesars' under +150 was last confirmed almost 4 minutes before the feed's clock: left out,
    // so Novig's -120 is the only under and is not called "best"
    assert.equal(row(points, 'U 0.5'), 'U 0.5 \u2212120 Novig \u2013 \u2013 \u2212120');
    assert.match(text(html), /6 prices are left out because the book has not updated them in the last 3 minutes\./);
  } finally {
    await site.stop();
  }
});

test('a sport with no games says so on both boards', async () => {
  const site = await startSite();
  try {
    const odds = await site.get('/mlb');
    assert.equal(odds.status, 200);
    const html = await odds.text();
    assert.match(text(html), /No games listed right now\./);
    assert.match(text(html), /Updated 11:57:30 PM EST/);
    assert.match(text(await site.page('/mlb/props')), /No player props listed right now\./);
  } finally {
    await site.stop();
  }
});

test('every board says when it was updated; older than 3 minutes it says prices are not updating', async () => {
  const site = await startSite();
  try {
    let html = await site.page('/nba');
    // the feed said its board was 3 seconds old when it was fetched at 11:57:30
    assert.match(html, /<div id="board" data-at="1797310647000" data-now="1797310650000">/);
    assert.match(text(html), /Updated 11:57:27 PM EST\. Prices here refresh about every 30 seconds\. Reload/);
    assert.ok(!html.includes('not updating'));

    site.clock.t += 176_000; // nothing new fetched: the prices are now 2 min 59 s old
    html = await site.page('/nba');
    assert.match(text(html), /Updated 11:57:27 PM EST/);
    assert.ok(!html.includes('not updating'));

    site.clock.t += 2_000; // 3 min 1 s old
    html = await site.page('/nba');
    assert.match(text(html), /Prices are not updating\. The last update was Mon, Dec 14 at 11:57:27 PM EST, 3 min ago\./);

    site.clock.t += 59_000; // 4 minutes old
    html = await site.page('/nba');
    assert.match(text(html), /Prices are not updating\. The last update was Mon, Dec 14 at 11:57:27 PM EST, 4 min ago\. The prices below may have changed since then\./);
    assert.ok(!text(html).includes('Updated 11:57'));
    assert.match(gameBlock(html, NUGGETS), /Denver Nuggets \u2212115 Novig/, 'the last prices are still shown, under the warning');
    for (const path of [`/nba/game/${SPURS}`, '/nba/props', '/nba?fragment=1']) {
      assert.match(text(await site.page(path)), /Prices are not updating\. The last update was/, path);
    }
  } finally {
    await site.stop();
  }
});

test('when the source stops answering, the warning appears by itself and clears when it is back', async () => {
  const site = await startSite();
  try {
    const good = site.source.routes;
    site.source.routes = {}; // every request now gets an error
    for (let i = 0; i < 8; i++) {
      site.clock.t += 30_000;
      await site.poll();
    }
    let html = await site.page('/nba');
    assert.match(text(html), /Prices are not updating\. The last update was Mon, Dec 14 at 11:57:27 PM EST, 4 min ago\./);
    for (let i = 0; i < 12; i++) {
      site.clock.t += 30_000;
      site.source.routes = later(good, site.clock.t - RECORDED_AT); // answers again, current ones
      await site.poll();
    }
    html = await site.page('/nba');
    assert.ok(!html.includes('not updating'));
    assert.match(text(html), /Updated \d+:\d\d:\d\d [AP]M EST/);
  } finally {
    await site.stop();
  }
});

test('a feed that calls itself stale is shown as not updating, even if just fetched', async () => {
  const routes = recorded();
  const body = copy(fixture('nba-odds'));
  body.meta.freshness = { ageSeconds: 30, stale: true };
  routes['/api/v1/nba/odds'] = { body };
  const site = await startSite({ routes });
  try {
    assert.match(text(await site.page('/nba')), /Prices are not updating\./);
  } finally {
    await site.stop();
  }
});

test('just started: pages render and say the first prices are loading', async () => {
  const site = await startSite({ load: false });
  try {
    for (const path of ['/', '/nba', '/nba/props', '/mlb']) {
      const response = await site.get(path);
      assert.equal(response.status, 200, path);
      const html = await response.text();
      assert.match(text(html), /Loading the first prices\. They appear here as soon as they arrive\. Reload/, path);
      assert.match(html, /<footer class="wrap">/);
    }
    assert.equal(site.source.calls.length, 0);
  } finally {
    await site.stop();
  }
});

test('data source unreachable at start: a plain message, never a stack trace or an empty page', async () => {
  const dead = await fakeSource();
  await dead.close(); // the port now refuses connections
  const site = await startSite({ source: dead });
  try {
    for (const path of ['/', '/nba', '/nba/props', '/nhl', '/mlb/props']) {
      const response = await site.get(path);
      assert.equal(response.status, 200, path);
      const html = await response.text();
      assert.match(text(html), /No prices to show yet\. This site is not receiving odds data right now\. Prices appear here as soon as it does\./, path);
      assert.ok(!/ECONNREFUSED|Error:|\bat \w+ \(|node:/.test(html), `${path} shows no error text`);
      assert.match(html, /<h1>/);
      assert.match(html, /Odds data by <a href="https:\/\/owlsinsight\.com"/);
    }
    assert.equal((await site.get('/nba/game/anything')).status, 404);
    assert.match(site.logs.join('\n'), /\[poller\] nba odds: cannot reach the Owls data service on this machine \(ECONNREFUSED\)\./);
    const health = await (await site.get('/healthz')).json();
    assert.equal(health.sports.nba.odds.state, 'none');
    assert.equal(health.sports.nba.odds.error, 'unreachable');
  } finally {
    await site.stop();
  }
});

test('a server without the Owls data: boards say plainly that prices cannot be shown; the log tells the owner why, once', async () => {
  const routes = Object.fromEntries(Object.keys(recorded()).map((path) => [path, NO_DATA]));
  const site = await startSite({ routes });
  try {
    for (const path of ['/', '/nba', '/nhl', '/nba/props', '/nba?fragment=1']) {
      const response = await site.get(path);
      assert.equal(response.status, 200, path);
      const page = text(await response.text());
      assert.match(page, /No prices to show\. Prices cannot be shown on this site right now\. Reload/, path);
      assert.doesNotMatch(page, /Updated|not receiving|add-on|order|owlets/i, path);
    }
    const line = '[poller] No Owls data on this server: the data service says this server was ordered without the data add-on, which is chosen when a server is ordered at owlets.app. The site shows no prices until it has data.';
    assert.equal(site.logs.filter((l) => l === line).length, 1);
    assert.equal(site.logs.filter((l) => l.includes('add-on')).length, 1, 'six feeds, one line');
    const health = await (await site.get('/healthz')).json();
    assert.equal(health.sports.nba.odds.error, 'no_owls_data');
    assert.equal(health.sports.nba.props.error, 'no_owls_data');
  } finally {
    await site.stop();
  }
});

test('the data add-on ends while the site runs: the last prices stay, marked as not updating', async () => {
  const routes = recorded();
  const site = await startSite({ routes });
  try {
    assert.match(text(await site.page('/nba')), /Updated 11:57:27 PM EST/);
    for (const path of Object.keys(routes)) routes[path] = NO_DATA;
    for (let i = 0; i < 8; i++) {
      site.clock.t += 30_000;
      await site.poll();
    }
    const page = text(await site.page('/nba'));
    assert.match(page, /Prices are not updating\. The last update was Mon, Dec 14 at 11:57:27 PM EST, 4 min ago\./);
    assert.match(page, /Denver Nuggets/);
  } finally {
    await site.stop();
  }
});

test('a plan without player props: the props page says they are not available, the rest of the site works', async () => {
  const routes = recorded();
  for (const path of Object.keys(routes)) if (path.endsWith('/props')) routes[path] = REFUSAL;
  const site = await startSite({ routes });
  try {
    const props = await site.get('/nba/props');
    assert.equal(props.status, 200);
    const html = await props.text();
    assert.match(text(html), /Player props are not available on this site\. Go to the NBA odds/);
    assert.doesNotMatch(text(html), /Rookie|plan/, 'visitors are not told about the owner\'s data plan');
    assert.ok(!html.includes('<table'));
    // the odds board and the game page are untouched
    const board = await site.page('/nba');
    assert.match(gameBlock(board, NUGGETS), /Denver Nuggets \u2212115 Novig/);
    assert.ok(!board.includes('>Player props</a>'), 'no Player props tab');
    const game = await site.page(`/nba/game/${SPURS}`);
    assert.match(row(game, 'Novig'), /^Novig best \u2212186/);
    assert.match(text(game), /Prices here refresh about every 30 seconds\./);
    assert.match(text(game), /Player props Player props are not part of this site’s data\./);
    assert.equal((await (await site.get('/healthz')).json()).sports.nba.props.state, 'not in data plan');
    assert.equal((await site.get('/nba/props?fragment=1')).status, 200);
  } finally {
    await site.stop();
  }
});

test('hostile names from the feed and from settings are shown as text, never run', async () => {
  const routes = recorded();
  const odds = copy(fixture('nba-odds'));
  for (const events of Object.values(odds.data)) {
    for (const event of events) {
      if (!event.eventId.includes('Denver Nuggets')) continue;
      event.home_team = '<script>alert("home")</script>';
      event.away_team = '"><img src=x onerror=alert(1)>';
      event.league = '<svg onload=alert(2)>';
      event.bookmakers[0].title = `<b onclick="alert(3)">${event.bookmakers[0].title}</b>`;
    }
  }
  odds.data['<script>'] = odds.data.pinnacle; // a book key that is not a key
  const props = copy(fixture('nba-props'));
  const entry = props.data.find((g) => g.gameId.includes('San Antonio Spurs'));
  entry.homeTeam = '</h2><script>alert("props")</script>';
  for (const book of entry.books) {
    book.title = `<i>${book.title}</i>`;
    for (const prop of book.props) if (prop.playerName === 'Tobias Harris') prop.playerName = 'Tobias "><script>alert(4)</script> Harris';
  }
  entry.books[0].props.push({ ...entry.books[0].props[0], category: '<script>alert(5)</script>' });
  routes['/api/v1/nba/odds'] = { body: odds };
  routes['/api/v1/nba/props'] = { body: props };
  const site = await startSite({
    routes,
    env: {
      SITE_NAME: '<script>alert("name")</script>',
      FOOTER_NOTE: '</p><script>alert("note")</script>',
      SITE_URL: 'https://example.com/"><script>alert(6)</script>',
      ACCENT: '#fff;}</style><script>alert(7)</script>',
      BOOK_LINKS: JSON.stringify({ novig: 'https://example.com/?a="><script>alert(8)</script>', fanduel: 'javascript:alert(9)', caesars: 'JaVaScRiPt:alert(10)', draftkings: 'data:text/html,<script>alert(11)</script>' }),
    },
  });
  try {
    const paths = ['/nba', `/nba/game/${NUGGETS}`, `/nba/game/${SPURS}`, '/nba/props', '/nba/props?q=%3Cscript%3Ealert(12)%3C%2Fscript%3E&game=%22%3E%3Csvg%20onload%3Dalert(13)%3E&category=%3Cx%3E', '/nba?fragment=1', '/nope/%3Cscript%3Ealert(14)%3C/script%3E', '/sitemap.xml', '/robots.txt'];
    // Everything hostile must arrive as text. So: every tag in the page is one the site itself
    // writes, no tag has an event handler, and every link is local or https.
    const known = new Set('html head meta title link script body a header div nav ul li main h1 h2 h3 p strong time span table caption colgroup col thead tbody tr th td abbr b form label select option input button section footer urlset url loc'.split(' '));
    for (const path of paths) {
      const html = await site.page(path);
      for (const tag of html.match(/<[a-zA-Z][^>]*>/g) ?? []) {
        assert.ok(known.has(tag.match(/^<([a-zA-Z0-9]+)/)[1]), `${path}: unexpected tag ${tag}`);
        assert.ok(!/\son\w+\s*=/i.test(tag.replace(/"[^"]*"/g, '""')), `${path}: event handler in ${tag}`);
        for (const [, address] of tag.matchAll(/\s(?:href|src|action)="([^"]*)"/g)) assert.match(address, /^(\/|#|https:\/\/)/, `${path}: ${tag}`);
      }
      assert.deepEqual(html.match(/<script[^>]*>/g) ?? [], html.includes('<head>') ? [html.match(/<script src="\/site\.js\?v=[0-9a-f]+" defer>/)[0]] : [], `${path}: only the site's own script`);
      assert.ok(!/javascript:|data:text/i.test(html), `${path}: no script link`);
      assert.ok(!/alert\(1[234]/.test(html), `${path}: nothing hostile echoed from the address`);
    }
    const board = await site.page('/nba');
    assert.ok(board.includes('&lt;script&gt;alert(&quot;home&quot;)&lt;/script&gt;'), 'the team name is shown as text');
    assert.ok(board.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(board.includes('<title>NBA odds · &lt;script&gt;alert(&quot;name&quot;)&lt;/script&gt;</title>'));
    assert.ok(board.includes('<p>&lt;/p&gt;&lt;script&gt;alert(&quot;note&quot;)&lt;/script&gt;</p>'));
    assert.ok(board.includes('<link rel="canonical" href="https://example.com/nba">'), 'SITE_URL keeps only the origin');
    assert.ok(!board.includes('accent.css'), 'a bad ACCENT is not used');
    // the one https link is kept, with its odd characters escaped by the URL parser and the page
    assert.ok(board.includes('href="https://example.com/?a=%22%3E%3Cscript%3Ealert(8)%3C/script%3E" rel="sponsored noopener"'));
    const propsPage = await site.page('/nba/props');
    assert.ok(propsPage.includes('Tobias &quot;&gt;&lt;script&gt;alert(4)&lt;/script&gt; Harris'));
    assert.ok(propsPage.includes('&lt;i&gt;FanDuel&lt;/i&gt;'));
  } finally {
    await site.stop();
  }
});

test('security headers on every answer; no inline script or style anywhere', async () => {
  const site = await startSite({ env: { ACCENT: '#0a5c8a' } });
  try {
    for (const path of ['/', '/nba', `/nba/game/${SPURS}`, '/nba/props', '/nope', '/healthz', '/robots.txt', '/sitemap.xml', '/site.css', '/site.js', '/accent.css', '/fonts/figtree-latin.woff2', '/nba?fragment=1']) {
      const response = await site.get(path);
      const csp = response.headers.get('content-security-policy');
      assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", path);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
      assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', path);
      assert.equal(response.headers.get('x-frame-options'), 'DENY', path);
      const body = await response.text();
      if (response.headers.get('content-type').startsWith('text/html')) {
        assert.ok(!/<style|\sstyle=/i.test(body), `${path}: no inline style`);
        assert.deepEqual(body.match(/<script[^>]*>/g) ?? [], path.includes('fragment') ? [] : [body.match(/<script src="\/site\.js\?v=[0-9a-f]{10}" defer>/)[0]], `${path}: only the site's script file`);
        assert.ok(!/\son[a-z]+="/i.test(body), `${path}: no event handler attributes`);
        assert.equal(response.headers.get('cache-control'), 'no-store', path);
      }
    }
  } finally {
    await site.stop();
  }
});

test('addresses that are not pages answer 404 with the site\'s own page', async () => {
  const site = await startSite();
  try {
    const missing = ['/nope', '/nfl', '/NBA', '/nba/nope', '/nba/props/more', '/nba/game', '/nba/game/', '/nba/game/no-such-game', `/nba/game/${SPURS}/extra`, '/nba/game/..%2F..%2Fetc%2Fpasswd', '/nba/game/UPPER', `/nba/game/${'a'.repeat(121)}`, '/fonts', '/package.json', '/src/site.js', '/.env', '/..%2Fserver.js'];
    for (const path of missing) {
      const response = await site.get(path);
      assert.equal(response.status, 404, path);
      const html = await response.text();
      assert.match(html, /<h1>Page not found<\/h1>/, path);
      assert.match(html, /<a href="\/">Go to the odds board<\/a>/);
      assert.match(html, /Odds data by <a href="https:\/\/owlsinsight\.com"/);
    }
    assert.equal((await site.get(`/nba/game/${SPURS}`)).status, 200);
    assert.equal((await site.get('/nope?fragment=1')).status, 404);
  } finally {
    await site.stop();
  }
});

test('only GET and HEAD are answered; a very long address is refused', async () => {
  const site = await startSite();
  try {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const response = await site.get('/nba', {}, { method });
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.get('allow'), 'GET, HEAD');
    }
    const head = await site.get('/nba', {}, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal((await site.get('/nba?q=' + 'x'.repeat(2100))).status, 414);
  } finally {
    await site.stop();
  }
});

test('the site serves boards, not the feed: no JSON of odds or props at any address', async () => {
  const site = await startSite();
  try {
    for (const path of ['/api/v1/nba/odds', '/api/v1/nba/props', '/api/odds', '/nba.json', '/nba/odds.json', '/nba/props.json', '/odds', '/props', '/data', '/feed', '/download', '/nba/download', '/nba.csv']) {
      assert.equal((await site.get(path)).status, 404, path);
    }
    for (const path of ['/nba?format=json', '/nba/props?format=json', `/nba/game/${SPURS}?fragment=1`, '/nba?fragment=1']) {
      const response = await site.get(path, { accept: 'application/json' });
      assert.match(response.headers.get('content-type'), /^text\/html/, path);
    }
    // /healthz is the only JSON, and it holds ages and counts, no teams and no prices
    const health = await site.get('/healthz');
    assert.match(health.headers.get('content-type'), /^application\/json/);
    const body = await health.json();
    assert.deepEqual(body.sports.nba, {
      name: 'NBA',
      odds: { state: 'fresh', ageSeconds: 3, everySeconds: 30, games: 3, error: null },
      props: { state: 'fresh', ageSeconds: 0, everySeconds: 90, games: 2, error: null },
    });
    // no address of the data service: nothing a visitor needs
    assert.deepEqual(Object.keys(body), ['ok', 'paused', 'sports']);
    assert.equal(body.paused, null);
    assert.ok(!JSON.stringify(body).includes(site.source.url.replace('http://', '')));
    assert.ok(!/Nuggets|Novig|-115|price/i.test(JSON.stringify(body)));
  } finally {
    await site.stop();
  }
});

test('fragment: only the board, for the script to swap in', async () => {
  const site = await startSite();
  try {
    for (const path of ['/nba?fragment=1', `/nba/game/${SPURS}?fragment=1`, '/nba/props?fragment=1&category=points']) {
      const response = await site.get(path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('x-robots-tag'), 'noindex');
      const html = await response.text();
      assert.match(html, /^<div id="board" data-at="\d+" data-now="\d+">/, path);
      assert.ok(html.endsWith('</div>'), path);
      assert.ok(!/<html|<head|<footer|<h1/.test(html), path);
    }
    // the full page holds exactly the same board
    const full = await site.page('/nba');
    const fragment = await site.page('/nba?fragment=1');
    assert.ok(full.includes(fragment));
    assert.match(full, /<a id="reload" href="\/nba">Reload<\/a>/, 'a normal reload link for visitors without the script');
  } finally {
    await site.stop();
  }
});

test('request limit: a burst from one address gets 429 with Retry-After; files and /healthz are exempt', async () => {
  const site = await startSite({ env: { RATE_LIMIT_PER_MINUTE: '5' } });
  try {
    const from = (address) => ({ 'x-forwarded-for': address });
    for (let i = 0; i < 5; i++) assert.equal((await site.get('/nba', from('203.0.113.9'))).status, 200, `request ${i + 1}`);
    const refused = await site.get('/nba', from('203.0.113.9'));
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get('retry-after'), '12');
    assert.match(await refused.text(), /Too many requests from your address\. Try again in 12 seconds\./);
    // another visitor is not affected
    assert.equal((await site.get('/nba', from('198.51.100.7'))).status, 200);
    // the proxy appends the real address last: what the visitor wrote before it changes nothing
    assert.equal((await site.get('/nba', from('1.2.3.4, 203.0.113.9'))).status, 429);
    assert.equal((await site.get('/nba/props?fragment=1', from('8.8.8.8,203.0.113.9'))).status, 429);
    // the limit is on pages, not on the files a page needs, nor on the health check
    for (const path of ['/site.css', '/site.js', '/fonts/figtree-latin.woff2', '/healthz']) {
      assert.equal((await site.get(path, from('203.0.113.9'))).status, 200, path);
    }
    // and it is earned back with time
    site.clock.t += 12_000;
    assert.equal((await site.get('/nba', from('203.0.113.9'))).status, 200);
    assert.equal((await site.get('/nba', from('203.0.113.9'))).status, 429);
  } finally {
    await site.stop();
  }
});

test('request limit: CLIENT_IP_HEADER names the header a second proxy puts the visitor in', async () => {
  const site = await startSite({ env: { RATE_LIMIT_PER_MINUTE: '5', CLIENT_IP_HEADER: 'CF-Connecting-IP' } });
  try {
    const from = (address) => ({ 'cf-connecting-ip': address, 'x-forwarded-for': '172.64.0.1' });
    for (let i = 0; i < 5; i++) assert.equal((await site.get('/nba', from('203.0.113.9'))).status, 200);
    assert.equal((await site.get('/nba', from('203.0.113.9'))).status, 429);
    assert.equal((await site.get('/nba', from('198.51.100.7'))).status, 200);
  } finally {
    await site.stop();
  }
});

test('healthz, robots.txt and the sitemap', async () => {
  const site = await startSite({ env: { SITE_URL: 'https://odds.example.com' } });
  try {
    const robots = await site.get('/robots.txt');
    assert.match(robots.headers.get('content-type'), /^text\/plain/);
    assert.equal(await robots.text(), 'User-agent: *\nAllow: /\nDisallow: /*fragment=\n\nSitemap: https://odds.example.com/sitemap.xml\n');
    const sitemap = await site.get('/sitemap.xml');
    assert.match(sitemap.headers.get('content-type'), /^application\/xml/);
    const xml = await sitemap.text();
    assert.deepEqual([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]), ['https://odds.example.com/', 'https://odds.example.com/nba', 'https://odds.example.com/nba/props', 'https://odds.example.com/nhl', 'https://odds.example.com/nhl/props', 'https://odds.example.com/mlb', 'https://odds.example.com/mlb/props']);
    assert.match(await site.page('/nba/props'), /<link rel="canonical" href="https:\/\/odds\.example\.com\/nba\/props">/);
    const health = await site.get('/healthz');
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
  } finally {
    await site.stop();
  }
});

test('without SITE_URL the sitemap uses the address the proxy forwarded, and no canonical link is written', async () => {
  const site = await startSite();
  try {
    const viaProxy = await site.get('/sitemap.xml', { 'x-forwarded-proto': 'https' });
    assert.match(await viaProxy.text(), new RegExp(`<loc>https://${site.base.slice(7)}/nba</loc>`));
    const direct = await site.get('/sitemap.xml');
    assert.match(await direct.text(), new RegExp(`<loc>${site.base}/nba</loc>`));
    assert.ok(!(await site.page('/nba')).includes('rel="canonical"'));
  } finally {
    await site.stop();
  }
});

test('files: fonts, styles and the script are served from this site, compressed, and cached by version', async () => {
  const site = await startSite();
  try {
    const html = await site.page('/nba');
    const assets = [...html.matchAll(/(?:href|src)="(\/[^"]+\.(?:css|js|svg|woff2)[^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(assets.map((a) => a.replace(/\?v=[0-9a-f]{10}$/, '?v=')), ['/fonts/figtree-latin.woff2', '/fonts/dmmono-400-latin.woff2', '/site.css?v=', '/dark.css?v=', '/favicon.svg?v=', '/site.js?v=']);
    assert.ok(!/https?:\/\/(?!owlsinsight\.com)/.test(html.replace(/https:\/\/owlsinsight\.com/g, '')), 'nothing is loaded from another site');
    for (const asset of assets) {
      const response = await site.get(asset);
      assert.equal(response.status, 200, asset);
      if (asset.includes('?v=')) assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable', asset);
    }
    const css = await site.get('/site.css');
    assert.match(css.headers.get('content-type'), /^text\/css/);
    assert.equal(css.headers.get('content-encoding'), 'gzip');
    assert.equal(css.headers.get('cache-control'), 'public, max-age=300');
    assert.match((await site.get('/fonts/dmmono-500-latin.woff2')).headers.get('content-type'), /^font\/woff2/);
    assert.equal((await site.get('/nba')).headers.get('content-encoding'), 'gzip');
    // the font licences travel with the fonts
    assert.match(await site.page('/fonts/OFL-Figtree.txt'), /SIL OPEN FONT LICENSE/i);
    assert.match(await site.page('/fonts/OFL-DMMono.txt'), /SIL OPEN FONT LICENSE/i);
  } finally {
    await site.stop();
  }
});

test('themes: auto follows the device, light and dark are fixed; ACCENT adds its stylesheet', async () => {
  const head = async (env) => {
    const site = await startSite({ env });
    try {
      const html = await site.page('/nba');
      const accent = env.ACCENT ? await site.page('/accent.css') : null;
      return { html, accent };
    } finally {
      await site.stop();
    }
  };
  const auto = await head({});
  assert.match(auto.html, /<link rel="stylesheet" href="\/dark\.css\?v=[0-9a-f]+" media="\(prefers-color-scheme: dark\)">/);
  assert.match(auto.html, /<meta name="color-scheme" content="light dark">/);
  const light = await head({ THEME: 'light' });
  assert.ok(!light.html.includes('dark.css'));
  const dark = await head({ THEME: 'dark', ACCENT: '#f60' });
  assert.match(dark.html, /<link rel="stylesheet" href="\/dark\.css\?v=[0-9a-f]+">/);
  assert.match(dark.html, /<link rel="stylesheet" href="\/accent\.css\?v=[0-9a-f]+">/);
  assert.match(dark.accent, /^:root\{--accent:#[0-9a-f]{6};--accent-tint:#[0-9a-f]{6}\}$/);
});

test('BOOK_LINKS: that book\'s prices link out as sponsored links, other books stay plain', async () => {
  const site = await startSite({ env: { BOOK_LINKS: '{"novig":"https://example.com/go/novig","fanduel":"https://example.com/go/fd"}' } });
  try {
    const board = await site.page('/nba');
    const block = board.slice(board.indexOf(`id="g-${NUGGETS}"`), board.indexOf('</tbody>', board.indexOf(`id="g-${NUGGETS}"`)));
    assert.equal(block.match(/<a class="offer" href="https:\/\/example\.com\/go\/novig" rel="sponsored noopener">/g).length, 6);
    const game = await site.page(`/nba/game/${SPURS}`);
    assert.match(game, /<th scope="row" class="pin"><a href="https:\/\/example\.com\/go\/novig" rel="sponsored noopener">Novig<\/a><\/th><td class="best"><span class="mark">best<\/span><a href="https:\/\/example\.com\/go\/novig" rel="sponsored noopener"><b>\u2212186<\/b><\/a><\/td>/);
    assert.match(game, /<th scope="row" class="pin">Caesars<\/th><td>\u2212197<\/td>/);
    // every outside link on the site is one of the builder's, or the data credit
    const outside = [...new Set([...(board + game).matchAll(/href="(https?:[^"]+)"/g)].map((m) => m[1]))].sort();
    assert.deepEqual(outside, ['https://example.com/go/fd', 'https://example.com/go/novig', 'https://owlsinsight.com']);
  } finally {
    await site.stop();
  }
});

test('when books tie, the one the builder has a link for is the one named', async () => {
  const site = await startSite({ env: { BOOKS: 'pinnacle,betmgm,draftkings,caesars,fanduel', BOOK_LINKS: '{"betmgm":"https://example.com/go/mgm"}' } });
  try {
    assert.match(gameBlock(await site.page('/nba'), NUGGETS), /Denver Nuggets \u2212116 Pinnacle \u22121\.5 \u2212105 BetMGM, 1 more /);
  } finally {
    await site.stop();
  }
});

test('visitors never cause a request to the data source', async () => {
  // This one runs the site as `npm start` does: real clock, the poller on its own timer.
  const source = await fakeSource();
  const { createApp } = await import('../src/app.js');
  const { loadConfig } = await import('../src/config.js');
  const config = loadConfig({ SPORTS: 'nba,nhl,mlb', RATE_LIMIT_PER_MINUTE: '6000', OWLS_INSIGHT_BASE_URL: source.url }, () => {});
  config.port = 0;
  const app = createApp({ config, log: () => {}, gate: Infinity }); // the first round at once, so the test is quick
  const port = await app.listen();
  try {
    // wait for the first round: odds and props for three sports
    for (let i = 0; i < 200 && source.calls.length < 6; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(source.calls.length, 6);
    const paths = ['/', '/nba', '/nhl', '/mlb', '/nba/props', '/nhl/props', `/nba/game/${SPURS}`, `/nba/game/${NUGGETS}`, '/nba?fragment=1', '/healthz', '/sitemap.xml', '/nope'];
    let served = 0;
    for (let i = 0; i < 200; i++) {
      // a different address every time, so nothing is answered from the page cache alone
      const path = paths[i % paths.length];
      const response = await fetch(`http://127.0.0.1:${port}${path}${path.includes('?') ? '&' : '?'}q=visitor${i}`);
      await response.arrayBuffer();
      if (response.status === 200) served += 1;
    }
    assert.ok(served >= 180, `${served} pages served`);
    assert.equal(source.calls.length, 6, 'the 200 page requests reached the data source 0 times');
  } finally {
    app.server.closeAllConnections();
    await app.close();
    await source.close();
  }
});

test('what is sent to the data source: no key (even with one in the environment) and nothing a browser would add', async () => {
  const site = await startSite({ env: { OWLS_API_KEY: 'k'.repeat(40) } });
  try {
    assert.equal(site.source.calls.length, 6);
    assert.deepEqual(site.source.calls.map((c) => c.path).sort(), ['/api/v1/mlb/odds', '/api/v1/mlb/props', '/api/v1/nba/odds', '/api/v1/nba/props', '/api/v1/nhl/odds', '/api/v1/nhl/props']);
    for (const call of site.source.calls) {
      assert.deepEqual(Object.keys(call.headers).sort(), ['accept', 'accept-encoding', 'connection', 'host', 'user-agent']);
      assert.equal(call.headers.host, site.source.url.slice(7));
      assert.equal(call.headers.authorization, undefined);
      assert.ok(!JSON.stringify(call).includes('kkkk'));
    }
  } finally {
    await site.stop();
  }
});

test('the data client: a compressed answer, error statuses, Retry-After, a dead port and junk are all handled', async () => {
  const zlib = await import('node:zlib');
  const source = await fakeSource({
    '/gzip': { headers: { 'content-encoding': 'gzip' }, body: zlib.gzipSync(JSON.stringify({ success: true, data: {} })) },
    '/limited': { status: 429, headers: { 'retry-after': '17' }, body: { error: 'Rate limit exceeded' } },
    '/html': { headers: { 'content-type': 'text/html' }, body: '<html>Bad gateway</html>' },
  });
  const get = createUpstream({ baseUrl: source.url });
  try {
    // it asked for plain bytes: a compressed answer is not decoded, and reads as no JSON
    const zipped = await get('/gzip');
    assert.equal(zipped.status, 200);
    assert.equal(zipped.json, null);
    assert.equal(source.calls[0].headers['accept-encoding'], 'identity');
    assert.deepEqual((await get('/limited')).retryAfter, 17);
    assert.equal((await get('/limited')).status, 429);
    const html = await get('/html');
    assert.equal(html.status, 200);
    assert.equal(html.json, null);
    assert.equal((await get('/missing')).status, 404);
  } finally {
    get.close();
    await source.close();
  }
  const dead = createUpstream({ baseUrl: source.url });
  const answer = await dead('/api/v1/nba/odds');
  dead.close();
  assert.equal(answer.status, 0);
  assert.equal(answer.reason, 'ECONNREFUSED');
});

test('npm run demo: the site on sample data, and every page says it is sample data', async () => {
  const { spawn } = await import('node:child_process');
  const probe = await fakeSource({});
  const port = probe.url.split(':').pop(); // a port that is free: the pretend source just had it
  await probe.close();
  const child = spawn(process.execPath, ['demo.js'], { cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: port, HOST: '127.0.0.1' } });
  const gone = new Promise((resolve) => child.on('exit', resolve));
  try {
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    let page = '';
    for (let i = 0; i < 100 && !page.includes('San Antonio Spurs'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (!out.includes('[demo]')) continue;
      page = text(await (await fetch(`http://127.0.0.1:${port}/`)).text());
    }
    assert.match(out, /\[demo\] Sample data, not current prices\. Open http:\/\/127\.0\.0\.1:\d+/);
    assert.match(page, /San Antonio Spurs/);
    assert.match(page, /Sample data recorded on 2026-12-15\. These are not current prices\./);
    assert.match(page, /Sample data NBA NHL MLB Soccer/);
    // its answers' Date is the demo's clock, not this machine's: the sample reads as current
    // (until 32 days after the recording; after that a Date of this machine's would be set aside)
    const board = text(await (await fetch(`http://127.0.0.1:${port}/nba`)).text());
    assert.match(board, /Updated \d+:\d\d:\d\d [AP]M EST/);
    assert.ok(!board.includes('not updating'));
  } finally {
    child.kill('SIGTERM');
    await gone;
  }
});

test('npm start runs the site under Node\'s permission model (it may read its own folder, nothing else), and it serves pages and reads the data service', async () => {
  const { spawn } = await import('node:child_process');
  const start = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.start;
  assert.equal(start, 'node --permission --allow-fs-read=. server.js');
  const source = await fakeSource(demoRoutes(Date.now() - RECORDED_AT)); // current times, so the prices are shown
  const probe = await fakeSource({});
  const port = probe.url.split(':').pop();
  await probe.close();
  const env = { ...process.env, OWLS_INSIGHT_BASE_URL: source.url, PORT: port, HOST: '127.0.0.1', SPORTS: 'nba', PLAYER_PROPS: 'off', RATE_LIMIT_PER_MINUTE: '6000' };
  const child = spawn(process.execPath, start.split(' ').slice(1), { cwd: new URL('..', import.meta.url), env });
  const gone = new Promise((resolve) => child.on('exit', resolve));
  try {
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    let page = '';
    for (let i = 0; i < 100 && !page.includes('San Antonio Spurs'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (!out.includes('is listening')) continue;
      page = text(await (await fetch(`http://127.0.0.1:${port}/nba`)).text());
    }
    assert.match(page, /San Antonio Spurs/);
    assert.equal(source.calls[0].path, '/api/v1/nba/odds');
    assert.equal((await fetch(`http://127.0.0.1:${port}/site.css`)).status, 200);
    assert.ok(!/ERR_ACCESS_DENIED/.test(out), out);
  } finally {
    child.kill('SIGTERM');
    await gone;
    await source.close();
  }
});

test('every page carries the footer lines, and the words the site must not use appear nowhere', async () => {
  const site = await startSite({ env: { FOOTER_NOTE: 'Picks are opinions, not advice.' } });
  try {
    for (const path of ['/', '/nba', `/nba/game/${SPURS}`, '/nba/props', '/mlb', '/nope']) {
      const html = await site.page(path);
      const footer = html.slice(html.indexOf('<footer'));
      assert.equal(text(footer), 'Picks are opinions, not advice. 21+. Odds are shown for information. Nothing on this site places a bet. Odds data by Owls Insight', path);
      assert.match(footer, /<a href="https:\/\/owlsinsight\.com" rel="noopener">Owls Insight<\/a>/);
      assert.ok(!/real[- ]?time/i.test(html), path);
    }
  } finally {
    await site.stop();
  }
  // and in no file a builder receives
  const root = new URL('..', import.meta.url);
  const files = fs.readdirSync(root, { recursive: true }).filter((name) => /\.(js|css|md|json|svg)$/.test(name) && !name.includes('node_modules') && !name.startsWith('test/fixtures'));
  assert.ok(files.length > 20);
  for (const name of files) {
    const content = fs.readFileSync(new URL(name, root), 'utf8');
    if (name === 'test/site.test.js') continue; // this file names the phrase in order to forbid it
    assert.ok(!/real[- ]?time/i.test(content), `${name} uses the reserved phrase`);
  }
});

test('accessible structure: a skip link, one h1, labelled regions and filters, table headers with scope', async () => {
  const site = await startSite();
  try {
    for (const path of ['/nba', `/nba/game/${SPURS}`, '/nba/props']) {
      const html = await site.page(path);
      assert.match(html, /<html lang="en">/);
      assert.match(html, /<a class="skip" href="#main">Skip to content<\/a>/);
      assert.match(html, /<main id="main"/);
      assert.equal(html.match(/<h1>/g).length, 1, path);
      for (const th of html.match(/<th\b[^>]*>/g)) assert.match(th, / scope="(col|row|colgroup|rowgroup)"/, `${path}: ${th}`);
      for (const region of html.match(/<div class="scroll"[^>]*>/g) ?? []) assert.match(region, /role="region" aria-label="[^"]+" tabindex="0"/);
      // every comparison table has a caption, and a column group for every header that spans one
      for (const table of html.match(/<table class="prices[^"]*">.*?<\/table>/gs) ?? []) {
        assert.match(table, /^<table[^>]*>\n<caption class="sr">[^<]+<\/caption>/, path);
        const spans = [...table.matchAll(/<th scope="colgroup" colspan="(\d)"/g)].map((m) => m[1]);
        const groups = [...table.matchAll(/<colgroup span="(\d)">/g)].map((m) => m[1]);
        assert.deepEqual(groups, spans, `${path}: column groups`);
      }
    }
    assert.match(await site.page(`/nba/game/${SPURS}`), /<caption class="sr">Odds at each sportsbook for San Antonio Spurs at Cleveland Cavaliers<\/caption>/);
    const props = await site.page('/nba/props');
    assert.match(props, /<label class="wide">Game <select name="game">/);
    assert.match(props, /<label>Category <select name="category">/);
    assert.match(props, /<label>Player <input type="search" name="q"/);
    assert.match(props, /<abbr title="Over">O<\/abbr> 8\.5/);
  } finally {
    await site.stop();
  }
});

// --- Fixes from the first reviews (2026-12-15) ---

// The recordings with the Spurs game moved to have started at 04:30 UTC (27 minutes before the
// recording), without any book calling it live; or, with `live`, called live by the props feed.
function spursStarted({ live = false } = {}) {
  const routes = recorded();
  const odds = copy(fixture('nba-odds'));
  for (const events of Object.values(odds.data)) for (const event of events) if (event.eventId.includes('San Antonio')) event.commence_time = '2026-12-15T04:30:00Z';
  const props = copy(fixture('nba-props'));
  const game = props.data.find((g) => g.gameId.includes('San Antonio'));
  game.commenceTime = '2026-12-15T04:30:00Z';
  game.isLive = live;
  routes['/api/v1/nba/odds'] = { body: odds };
  routes['/api/v1/nba/props'] = { body: props };
  return routes;
}

test('a game that has started: no "best" and no common line on its game page, and one sentence says why', async () => {
  for (const [slug, routes, mark] of [[PELICANS, recorded(), 'Live'], ['san-antonio-spurs-at-cleveland-cavaliers-20261216', spursStarted(), 'Started']]) {
    const site = await startSite({ routes });
    try {
      const html = await site.page(`/nba/game/${slug}`);
      assert.match(html, new RegExp(`<span class="live">${mark}</span>`), slug);
      assert.ok(!html.includes('class="best"'), `${slug}: nothing marked best`);
      assert.ok(!html.includes('compared at the line most books offer'), `${slug}: no common line`);
      assert.match(text(html), /This game has started, so prices are not compared: some books keep showing their prices from before the start\./);
      // every book's price is still listed (BetMGM's row on the Pelicans, as recorded)
      if (slug === PELICANS) assert.match(text(html), /BetMGM \+165 −220 \+3\.5 −110/);
      else assert.match(row(html.slice(html.indexOf('<h2>Player props</h2>')), 'Tobias Harris O 8.5'), /^Tobias Harris O 8\.5 \+102 −116/, 'props listed, with no "Best" column');
    } finally {
      await site.stop();
    }
  }
});

test('a game that has started: the props board marks it and compares nothing', async () => {
  for (const [routes, mark] of [[spursStarted(), 'Started'], [spursStarted({ live: true }), 'Live']]) {
    const site = await startSite({ routes });
    try {
      const html = await site.page(`/nba/props?game=${SPURS}`);
      assert.match(html, new RegExp(`<span class="live">${mark}</span>`));
      assert.ok(!html.includes('class="best"'));
      assert.ok(!html.includes('>Best</th>'));
      assert.match(text(html), /This game has started, so prices are not compared/);
      const points = html.slice(html.indexOf('<h3>Points</h3>'), html.indexOf('<h3>Rebounds</h3>'));
      assert.equal(row(points, 'Tobias Harris O 8.5'), 'Tobias Harris O 8.5 +102 −116 −108 – −107');
      // a game that has not started is compared as before
      assert.match(await site.page(`/nba/props?game=${NUGGETS}`), /class="best"/);
    } finally {
      await site.stop();
    }
  }
});

test('game page: player props that stopped updating are not shown, while the odds are', async () => {
  const site = await startSite();
  try {
    const good = recorded();
    for (let i = 0; i < 14; i++) {
      site.clock.t += 30_000;
      const now = later(good, site.clock.t - RECORDED_AT);
      site.source.routes = Object.fromEntries(Object.entries(now).filter(([path]) => path.endsWith('/odds'))); // props fail
      await site.poll();
    }
    const html = await site.page(`/nba/game/${SPURS}`);
    assert.match(text(html), /Updated \d+:\d\d:\d\d [AP]M EST\. Prices here refresh about every 30 seconds\./, 'the odds are current');
    assert.match(text(html), /Player props Player props are not updating right now, so they are not shown\./);
    assert.ok(!html.includes('Tobias Harris'));
  } finally {
    await site.stop();
  }
});

test('prices more than an hour past "not updating" are no longer shown', async () => {
  const site = await startSite();
  try {
    site.source.routes = {}; // every request fails from now on
    for (const [minutes, shown] of [[30, true], [60, true], [64, false], [24 * 60, false]]) {
      while (site.clock.t < RECORDED_AT + minutes * 60_000) {
        site.clock.t += 30_000;
        await site.poll();
      }
      const html = await site.page('/nba');
      assert.match(text(html), /Prices are not updating\./, `${minutes} min`);
      assert.equal(gameBlock(html, NUGGETS) !== null, shown, `${minutes} min: prices ${shown ? 'shown' : 'hidden'}`);
      assert.match(text(html), shown ? /The prices below may have changed since then\./ : /They are too old to show\./);
      const game = await site.page(`/nba/game/${SPURS}`);
      assert.equal(game.includes('Novig'), shown, `${minutes} min: game page`);
    }
  } finally {
    await site.stop();
  }
});

test('the monthly allowance used up: the boards say prices are paused and why, in plain words; /healthz names it', async () => {
  const site = await startSite();
  try {
    const month = { status: 429, headers: { 'x-ratelimit-remaining-month': '0', 'x-ratelimit-reset-month': '2027-01-01T00:00:00.000Z' }, body: { error: 'Rate limit exceeded', limit: 'per-month', resetAt: '2027-01-01T00:00:00.000Z', message: 'Monthly limit reached' } };
    site.source.routes = Object.fromEntries(Object.keys(recorded()).map((path) => [path, month]));
    site.clock.t += 30_000;
    await site.poll();
    const html = await site.page('/nba');
    const notice = text(html.slice(html.indexOf('<p class="notice" role="status" id="stale">'), html.indexOf('</p>', html.indexOf('id="stale"'))));
    assert.match(notice, /^Prices are paused\. This site has used its data allowance for the month\. The last update was Mon, Dec 14 at 11:57:27 PM EST, 1 min ago\. The prices below may have changed since then\. Reload$/);
    for (const word of ['Bench', 'Rookie', 'MVP', 'Hall of Fame', 'Owls', 'owlets', 'plan', 'upgrade']) assert.ok(!notice.includes(word), word);
    const health = await (await site.get('/healthz')).json();
    assert.equal(health.paused, 'monthly_allowance_used');
    assert.match(site.logs.join('\n'), /\[poller\] The data plan's monthly request allowance is used up \(this site sent 7 requests since it started\)\. It starts again at 2027-01-01 00:00 UTC\./); // 6 answers and the refusal
    // a site that never had prices says only that they are paused
    const fresh = await startSite({ routes: site.source.routes });
    try {
      assert.match(text(await fresh.page('/nba')), /No prices to show\. Prices are paused because this site has used its data allowance for the month\./);
    } finally {
      await fresh.stop();
    }
  } finally {
    await site.stop();
  }
});

test('PLAYER_PROPS=off: no props requests, no props page, link, sitemap entry or game-page section', async () => {
  const site = await startSite({ env: { PLAYER_PROPS: 'off', SITE_URL: 'https://odds.example.com' } });
  try {
    assert.ok(site.source.calls.some((c) => c.path.endsWith('/nba/odds')), 'odds were asked for');
    assert.equal(site.source.calls.filter((c) => c.path.includes('/props')).length, 0);
    assert.equal((await site.get('/nba/props')).status, 404);
    const board = await site.page('/nba');
    assert.ok(!board.includes('href="/nba/props"'), 'no link to a props page');
    const game = await site.page(`/nba/game/${SPURS}`);
    assert.doesNotMatch(text(game), /Player props/);
    const xml = await (await site.get('/sitemap.xml')).text();
    assert.ok(!xml.includes('/props'), 'no props page in the sitemap');
  } finally {
    await site.stop();
  }
});

test('the refresh sentence gives the pace the site keeps now, not the one the shown prices were fetched at', async () => {
  const site = await startSite();
  try {
    const entry = site.app.poller.cache.nba.odds;
    assert.equal(entry.fetchedEvery, 30_000);
    entry.every = 120_000; // the allowance has just slowed the pace
    assert.match(text(await site.page('/nba')), /Prices here refresh about every 2 minutes\./);
  } finally {
    await site.stop();
  }
});

test('game page: a game the player props feed calls live is not compared, even while the odds feed has not caught up', async () => {
  const routes = recorded();
  const props = copy(fixture('nba-props'));
  props.data.find((g) => g.gameId.includes('San Antonio Spurs')).isLive = true;
  routes['/api/v1/nba/props'] = { body: props };
  const site = await startSite({ routes });
  try {
    const html = await site.page(`/nba/game/${SPURS}`);
    assert.match(text(html), /This game has started, so prices are not compared/);
    assert.match(html, /<span class="live">Live<\/span>/);
  } finally {
    await site.stop();
  }
});

test('props page: a category only one book prices has no Best column', async () => {
  const routes = recorded();
  const props = copy(fixture('nba-props'));
  for (const game of props.data) game.books = game.books.slice(0, 1);
  routes['/api/v1/nba/props'] = { body: props };
  const site = await startSite({ routes });
  try {
    const html = await site.page(`/nba/props?game=${SPURS}`);
    assert.ok(html.includes('<thead>'), 'the table is shown');
    assert.ok(!html.includes('>Best</th>'));
  } finally {
    await site.stop();
  }
});

test('the answers\' Date header is the data source\'s clock: with this server\'s clock 10 minutes fast the boards are current; without a Date they say "not updating"; a replay through a cache (old Date, Age) says it too', async () => {
  const withHeaders = (headers) => Object.fromEntries(Object.entries(recorded()).map(([path, answer]) => [path, { ...answer, headers: { ...(answer.headers ?? {}), ...headers } }]));
  const sentAt = new Date(RECORDED_AT).toUTCString(); // when the recordings were answered
  const cases = [
    ['Date, clock 10 min fast', withHeaders({ date: sentAt }), RECORDED_AT + 600_000, false],
    ['no Date, clock 10 min fast', withHeaders({}), RECORDED_AT + 600_000, true],
    ['replayed 2 h later through a cache', withHeaders({ date: sentAt, age: '7200' }), RECORDED_AT + 7200_000, true],
  ];
  for (const [label, routes, at, notUpdating] of cases) {
    const site = await startSite({ routes, load: false });
    try {
      site.clock.t = at;
      await site.poll();
      for (const path of ['/nba', '/nba/props']) {
        const page = text(await site.page(path));
        assert.equal(page.includes('Prices are not updating'), notUpdating, `${label}: ${path}`);
      }
    } finally {
      await site.stop();
    }
  }
});

test('npm run demo\'s sample data stays current while the demo runs: never "not updating", never hidden', async () => {
  const site = await startSite({ env: { SPORTS: 'nba,nhl,mlb,soccer' }, routes: demoRoutes(0) });
  try {
    for (let s = 30; s <= 2 * 3600; s += 30) {
      site.clock.t = RECORDED_AT + s * 1000;
      site.source.routes = demoRoutes(s * 1000);
      await site.poll();
      if (s % 600 !== 0 && s !== 150) continue;
      const page = text(await site.page('/nba'));
      assert.match(page, /Updated \d+:\d\d:\d\d [AP]M EST\. Prices here refresh/, `${s} s`);
      assert.ok(!page.includes('not updating'), `${s} s`);
    }
  } finally {
    await site.stop();
  }
});

test('a feed time at the very edge of what a date can hold: the boards still render', async () => {
  const routes = recorded();
  const body = copy(fixture('nba-odds'));
  body.meta = { ...body.meta, timestamp: '-271821-04-20T00:00:00.000Z', freshness: { ageSeconds: 1, stale: false } };
  routes['/api/v1/nba/odds'] = { body };
  const site = await startSite({ routes });
  try {
    for (const path of ['/nba', '/nba?fragment=1', `/nba/game/${NUGGETS}`, '/healthz']) assert.equal((await site.get(path)).status, 200, path);
  } finally {
    await site.stop();
  }
});

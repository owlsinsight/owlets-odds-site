// The player props board: one game at a time, by category, every book's price for each line.

import { html } from '../html.js';
import { SPORTS } from '../config.js';
import { searchKey } from '../normalize.js';
import { layout, heading } from './layout.js';
import { board, priceCell, offer, matchup, started, startedMark } from './parts.js';

const MOST_LINES = 250; // lines on one page; the filters narrow it down

// Names for the categories the feed uses, in the order they are shown. A category that is
// not listed still appears, after these, under its feed name ("rush_attempts" -> "Rush attempts").
const CATEGORIES = {
  points: 'Points', rebounds: 'Rebounds', assists: 'Assists', threes_made: 'Threes made',
  pts_rebs_asts: 'Points + rebounds + assists', pts_rebs: 'Points + rebounds', pts_asts: 'Points + assists', rebs_asts: 'Rebounds + assists',
  steals: 'Steals', blocks: 'Blocks', double_double: 'Double-double', triple_double: 'Triple-double', first_basket_scorer: 'First basket',
  passing_yards: 'Passing yards', passing_tds: 'Passing touchdowns', pass_completions: 'Pass completions', pass_attempts: 'Pass attempts', interceptions: 'Interceptions',
  rushing_yards: 'Rushing yards', rush_attempts: 'Rush attempts', receiving_yards: 'Receiving yards', receptions: 'Receptions',
  rush_rec_yards: 'Rushing + receiving yards', pass_rush_yards: 'Passing + rushing yards',
  touchdowns: 'Touchdowns', first_touchdown_scorer: 'First touchdown', last_touchdown_scorer: 'Last touchdown',
  goals: 'Goals', shots_on_goal: 'Shots on goal', shots_on_target: 'Shots on target', saves: 'Saves', first_goal_scorer: 'First goal',
  combos: 'Combined players',
};
const ORDER = Object.keys(CATEGORIES);
export const label = (category) => (Object.hasOwn(CATEGORIES, category) ? CATEGORIES[category] : category.charAt(0).toUpperCase() + category.slice(1).replace(/_/g, ' '));
const rank = (category) => (ORDER.includes(category) ? ORDER.indexOf(category) : ORDER.length);
const byCategory = (a, b) => rank(a) - rank(b) || (a < b ? -1 : 1);

// Each player's main line in each category: the one most books price. Rows arrive sorted by
// player with that line first, so it is the first row of each player and category.
export function mainLines(rows) {
  const seen = new Set();
  const first = rows.filter((row) => {
    const key = `${row.key}|${row.category}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return first.sort((a, b) => byCategory(a.category, b.category)); // a stable sort: players stay in order
}

// query: { game, category, q } straight from the address; anything unknown falls back to a default.
function choose(site, sport, query) {
  const entry = site.cache[sport].props;
  const games = entry.data?.games ?? [];
  // Default game: the next one to start (one that is on the odds board, if any), or the last one listed.
  const onBoard = new Map((site.cache[sport].odds.data?.games ?? []).map((g) => [g.id, g]));
  const next = games.filter((g) => g.start > site.now());
  const game = games.find((g) => g.slug === query.game) ?? next.find((g) => onBoard.has(g.id)) ?? next[0] ?? games.at(-1) ?? null;
  // The two feeds can disagree on a start time by a minute: show the odds board's, so the pages agree.
  const start = (g) => onBoard.get(g.id)?.start ?? g.start;
  // Started or live by either feed, and by the start time the page shows.
  const when = (g) => ({ live: g.live || Boolean(onBoard.get(g.id)?.live), start: start(g) });
  const categories = game ? [...new Set(game.rows.map((row) => row.category))].sort(byCategory) : [];
  const category = categories.includes(query.category) ? query.category : '';
  const q = searchKey(String(query.q ?? '').slice(0, 40));
  return { entry, games, game, categories, category, q, start, when };
}

// The games with player props that have not started by either feed, the next one first.
export function upcoming(site, sport) {
  const { games, when } = choose(site, sport, {});
  return games.filter((game) => !started(when(game), site.now()));
}

export function propsPage(site, sport, query) {
  const info = SPORTS[sport];
  const pick = choose(site, sport, query);
  const { clock } = site;
  const path = propsPath(sport, pick);
  const form = pick.game
    ? html`<form class="filters" method="get" action="/${sport}/props">
<label class="wide">Game <select name="game">${pick.games.map((g) => html`<option value="${g.slug}"${g === pick.game ? html` selected` : ''}>${matchup(info, g)}, ${clock.shortDay(pick.start(g))} ${clock.time(pick.start(g))}</option>`)}</select></label>
<label>Category <select name="category"><option value="">All categories</option>${pick.categories.map((c) => html`<option value="${c}"${c === pick.category ? html` selected` : ''}>${label(c)}</option>`)}</select></label>
<label>Player <input type="search" name="q" value="${pick.q}" maxlength="40" autocomplete="off" spellcheck="false" placeholder="Name…"></label>
<button type="submit">Show</button>
</form>`
    : '';
  const main = html`${heading(site, sport, 'props', `${info.label} player props`)}
<p class="intro">Every book’s price for each player line. Times are ${clock.zoneName()}.</p>
${form}
<p class="notice" id="offline" hidden>This page has stopped updating. <a href="${path}">Reload</a> to see current prices.</p>
${propsFragment(site, sport, query)}`;
  return layout(site, { title: `${info.label} player props`, description: `${info.label} player props: the line and the over and under price at every sportsbook.`, path: `/${sport}/props`, sport, view: 'props', main });
}

export function propsFragment(site, sport, query) {
  const pick = choose(site, sport, query);
  const path = propsPath(sport, pick);
  if (pick.entry.refused) {
    return html`<div id="board" data-at="0" data-now="${site.now()}"><p class="notice" role="status" id="no-props"><strong>Player props are not available on this site.</strong> <a href="/${sport}">Go to the ${SPORTS[sport].label} odds</a></p></div>`;
  }
  if (!pick.game) return board(site, pick.entry, path, html`<p class="empty">No player props listed right now.</p>`);

  const { game } = pick;
  const compare = !started(pick.when(game), site.now());
  const wanted = game.rows.filter((row) => (!pick.category || row.category === pick.category) && (!pick.q || row.search.includes(pick.q)));
  const rows = wanted.slice(0, MOST_LINES);
  const info = SPORTS[sport];
  const { clock } = site;
  const content = html`<h2>${matchup(info, game)}</h2>
<p class="intro"><time datetime="${new Date(pick.start(game)).toISOString()}">${clock.day(pick.start(game))}, ${clock.time(pick.start(game))}</time>${startedMark(pick.when(game), site.now())}. <a href="/${sport}/game/${game.slug}">Odds for this game</a></p>
${rows.length ? propsTables(site, game, rows, compare) : html`<p class="empty">No lines match. <a href="/${sport}/props?game=${game.slug}">Show every line for this game</a></p>`}
<p class="empty" id="nomatch" hidden>No player on this page matches that name.</p>
${wanted.length > rows.length ? html`<p class="note">Showing ${rows.length} of ${wanted.length} lines. Choose a category or type a player’s name to see the rest.</p>` : ''}
${game.old ? html`<p class="note">${game.old} ${game.old === 1 ? 'price is' : 'prices are'} left out because the book has not updated ${game.old === 1 ? 'it' : 'them'} in the last 3 minutes.</p>` : ''}
${compare
    ? html`<p class="note">“Best” marks the highest price on each side of a line. Books are compared only on the same line.</p>`
    : html`<p class="note">This game has started, so prices are not compared: some books keep showing their prices from before the start.</p>`}`;
  return board(site, pick.entry, path, content);
}

function propsPath(sport, pick) {
  const params = new URLSearchParams();
  if (pick.game) params.set('game', pick.game.slug);
  if (pick.category) params.set('category', pick.category);
  if (pick.q) params.set('q', pick.q);
  const query = params.toString();
  return `/${sport}/props${query ? `?${query}` : ''}`;
}

// One table per category. `rows` are a game's rows (see normalize.js), already filtered.
// `compare` is false once the game has started: then no "Best" column and no marks.
export function propsTables(site, game, rows, compare = true) {
  const categories = [...new Set(rows.map((row) => row.category))].sort(byCategory);
  return categories.map((category) => {
    const mine = rows.filter((row) => row.category === category);
    // Only the books that price this category get a column.
    const books = game.books.filter((book) => mine.some((row) => row.prices[book.key]));
    const titles = new Map(books.map((book) => [book.key, book.title]));
    const best = compare && books.length > 1; // with one book there is nothing to compare
    // A player's lines stay together: the rows arrive sorted by player.
    const players = [];
    for (const row of mine) {
      if (players.at(-1)?.[0].key === row.key) players.at(-1).push(row);
      else players.push([row]);
    }
    return html`<section class="category">
<h3>${label(category)}</h3>
<div class="scroll" role="region" aria-label="${label(category)} by sportsbook" tabindex="0">
<table class="prices props">
<caption class="sr">${label(category)}: each sportsbook’s price for every player line</caption>
<thead><tr><th scope="col" class="pin">Player</th><th scope="col" class="line">Line</th>${best ? html`<th scope="col" class="lead">Best</th>` : ''}${books.map((book) => html`<th scope="col">${book.title}</th>`)}</tr></thead>
${players.map((lines) => playerRows(site, lines, books, titles, best))}
</table>
</div>
</section>`;
  });
}

// One player in one category: the name once, then each line as one or two table rows:
// the over (or "20+", or "Yes"), then the under if any book prices it.
function playerRows(site, lines, books, titles, compare) {
  const rows = [];
  for (const row of lines) {
    const names =
      row.kind === 'pick' ? ['Yes', 'No']
      : row.kind === 'plus' ? [`${row.line}+`, '']
      : row.kind === 'unsure' ? [String(row.line), '']
      : [html`<abbr title="Over">O</abbr> ${row.line}`, html`<abbr title="Under">U</abbr> ${row.line}`];
    const lead = (side) => (compare ? html`<td class="lead">${offer(site, row.best[side], titles)}</td>` : '');
    const cells = (side, name) => html`<th scope="row" class="line">${name}</th>${lead(side)}${books.map((book) => priceCell(site, book.key, row.prices[book.key]?.[side], compare ? row.best[side] : null))}`;
    const both = Boolean(row.best.under);
    rows.push({ pair: both, cells: cells('over', names[0]) });
    if (both) rows.push({ pair: false, cells: cells('under', names[1]) });
  }
  const who = html`<th scope="rowgroup" class="who pin" rowspan="${rows.length}">${lines[0].player}</th>`;
  return html`<tbody data-player="${lines[0].search}">
${rows.map((row, i) => html`<tr${row.pair ? html` class="pair"` : ''}>${i === 0 ? who : ''}${row.cells}</tr>
`)}</tbody>`;
}

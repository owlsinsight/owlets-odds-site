// One game: every book's price for each market, and the game's player props.

import { html } from '../html.js';
import { SPORTS } from '../config.js';
import { spread } from '../format.js';
import { layout } from './layout.js';
import { board, priceCell, matchup, freshness, started, startedMark } from './parts.js';
import { sideColours } from './hero.js';
import { propsTables, mainLines } from './props.js';

const MOST_PROP_LINES = 60; // the game page shows each player's main line; the props board has every line

// Returns null when no game has this address (the site then answers 404).
export function findGame(site, sport, slug) {
  const odds = site.cache[sport].odds.data?.games.find((game) => game.slug === slug) ?? null;
  const props = site.cache[sport].props.data?.games.find((game) => game.slug === slug) ?? null;
  return odds || props ? { odds, props } : null;
}

export function gamePage(site, sport, slug, found) {
  const info = SPORTS[sport];
  const game = found.odds ?? found.props;
  const name = matchup(info, game);
  const path = `/${sport}/game/${slug}`;
  const { clock } = site;
  const title = html`<div class="head"><h1>${name}</h1></div>
<p class="intro"><time datetime="${new Date(game.start).toISOString()}">${clock.day(game.start)}, ${clock.time(game.start)} ${clock.zone(game.start)}</time>${startedMark(when(found), site.now())}</p>`;
  const main = html`<p class="crumb"><a href="/${sport}">${info.label} odds</a></p>
${site.config.look ? html`<div class="versus card ${sideColours(sport, game)}">${title}</div>` : title}
<p class="notice" id="offline" hidden>This page has stopped updating. <a href="${path}">Reload</a> to see current prices.</p>
${gameFragment(site, sport, slug, found)}`;
  return layout(site, { title: `${name} odds`, description: `${name}: moneyline, spread and total at every sportsbook, with the best price marked.`, path, sport, view: 'odds', main });
}

// Live by either feed; the start time is the odds board's when it has the game.
const when = (found) => ({ live: Boolean(found.odds?.live || found.props?.live), start: (found.odds ?? found.props).start });

export function gameFragment(site, sport, slug, found) {
  // Once the game has started nothing is compared (see started() in parts.js).
  const compare = !started(when(found), site.now());
  const content = html`<h2>Odds</h2>
${found.odds ? oddsTable(site, sport, found.odds, compare) : html`<p class="empty">No odds listed for this game right now.</p>`}
${gameProps(site, sport, slug, found.props, compare)}`;
  const props = site.config.props && !site.cache[sport].props.refused ? site.cache[sport].props : null;
  return board(site, site.cache[sport].odds, `/${sport}/game/${slug}`, content, props);
}

function oddsTable(site, sport, game, compare) {
  if (!game.books.length) return html`<p class="empty">No current prices for this game.</p>${oldBooks(site, game)}`;
  const info = SPORTS[sport];
  const [first, second] = info.homeFirst ? ['home', 'away'] : ['away', 'home'];
  const { ml, spread: sp, total } = compare ? game.best : { ml: {}, spread: null, total: null };
  const draw = game.books.some((book) => book.ml?.draw !== null && book.ml?.draw !== undefined);
  const point = (book, side) => spread(side === 'home' ? book.spread.point : -book.spread.point);
  // A spread or total can only be the best when it is at the line most books offer (see best.js).
  const spreadCell = (book, side) => (book.spread ? priceCell(site, book.key, book.spread[side], book.spread.point === sp?.point ? sp[side] : null, point(book, side)) : priceCell(site, book.key, null));
  const totalCell = (book, side) => (book.total ? priceCell(site, book.key, book.total[side], book.total.point === total?.point ? total[side] : null, String(book.total.point)) : priceCell(site, book.key, null));
  const link = (book) => (Object.hasOwn(site.config.bookLinks, book.key) ? site.config.bookLinks[book.key] : null);
  const lines = [sp && `${game.home} ${spread(sp.point)}`, total && `total ${total.point}`].filter(Boolean).join(', ');
  return html`<div class="scroll" role="region" aria-label="Odds by sportsbook" tabindex="0">
<table class="prices odds">
<caption class="sr">Odds at each sportsbook for ${matchup(info, game)}</caption>
<colgroup><col></colgroup><colgroup span="${draw ? 3 : 2}"></colgroup><colgroup span="2"></colgroup><colgroup span="2"></colgroup>
<thead>
<tr><th scope="col" rowspan="2" class="pin">Sportsbook</th><th scope="colgroup" colspan="${draw ? 3 : 2}">Moneyline</th><th scope="colgroup" colspan="2">Spread</th><th scope="colgroup" colspan="2">Total</th></tr>
<tr><th scope="col">${game[first]}</th><th scope="col">${game[second]}</th>${draw ? html`<th scope="col">Draw</th>` : ''}<th scope="col">${game[first]}</th><th scope="col">${game[second]}</th><th scope="col">Over</th><th scope="col">Under</th></tr>
</thead>
<tbody>
${game.books.map((book) => html`<tr><th scope="row" class="pin">${link(book) ? html`<a href="${link(book)}" rel="sponsored noopener">${book.title}</a>` : book.title}</th>${priceCell(site, book.key, book.ml?.[first], ml[first])}${priceCell(site, book.key, book.ml?.[second], ml[second])}${draw ? priceCell(site, book.key, book.ml?.draw, ml.draw) : ''}${spreadCell(book, first)}${spreadCell(book, second)}${totalCell(book, 'over')}${totalCell(book, 'under')}</tr>`)}
</tbody>
</table>
</div>
${compare
    ? html`<p class="note">“Best” marks the highest price on each side. Books do not all offer the same spread and total, so those are compared at the line most books offer${lines ? ` (${lines})` : ''}.</p>`
    : html`<p class="note">This game has started, so prices are not compared: some books keep showing their prices from before the start.</p>`}
${oldBooks(site, game)}`;
}

// Books whose prices were left out because the book has not confirmed them lately.
function oldBooks(site, game) {
  if (!game.old.length) return '';
  const { clock } = site;
  return html`<p class="note">Not shown, because their prices for this game are more than 3 minutes old: ${game.old.map((book, i) => html`${i ? ', ' : ''}${book.title} (last update ${clock.time(book.at)})`)}.</p>`;
}

function gameProps(site, sport, slug, game, compare) {
  if (!site.config.props) return '';
  // While sign-ups are on, the props are for members here too (src/members.js).
  if (site.members?.on && !site.viewer?.allowed) return html`<h2>Player props</h2><p class="note">The player props are for members. <a href="/${sport}/props?game=${slug}">See this game’s player props</a></p>`;
  const entry = site.cache[sport].props;
  if (entry.refused) return html`<h2>Player props</h2><p class="note">Player props are not part of this site’s data.</p>`;
  const state = freshness(entry, site.now()).state;
  if (state === 'loading' || state === 'none') return '';
  if (state === 'stale') return html`<h2>Player props</h2><p class="note">Player props are not updating right now, so they are not shown.</p>`;
  if (!game) return html`<h2>Player props</h2><p class="empty">No player props listed for this game right now.</p>`;
  const main = mainLines(game.rows);
  const rows = main.slice(0, MOST_PROP_LINES);
  const which = main.length > rows.length ? 'the line most books offer for each player, in the first categories' : 'the line most books offer for each player';
  return html`<h2>Player props</h2>
${propsTables(site, game, rows, compare)}
${game.rows.length > rows.length ? html`<p class="note">Showing ${rows.length} of ${game.rows.length} lines: ${which}. <a href="/${sport}/props?game=${slug}">All player props for this game</a></p>` : ''}`;
}

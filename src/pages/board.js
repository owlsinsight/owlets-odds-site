// The odds board: every game of a sport with the best moneyline, spread and total on each side.

import { html } from '../html.js';
import { SPORTS } from '../config.js';
import { spread } from '../format.js';
import { layout, heading } from './layout.js';
import { hero, sideColours, strip } from './hero.js';
import { board, offer, matchup, started, startedMark } from './parts.js';

const MOST_GAMES = 60; // a soccer feed can hold hundreds of games: the board shows the next 60

// `home`: the page at /, which opens with the photo and the big name when the site has a LOOK.
export function boardPage(site, sport, home = false) {
  const info = SPORTS[sport];
  const path = `/${sport}`;
  const entry = site.cache[sport].odds;
  const games = entry.data?.games ?? [];
  const bookCount = new Set(games.flatMap((game) => game.books.map((book) => book.key))).size;
  const top = home && site.config.look; // the top of the page says "the best price on each side" already
  const intro = html`<p class="intro">${top ? (bookCount ? `Prices from ${bookCount} ${bookCount === 1 ? 'sportsbook' : 'sportsbooks'}` : 'Prices from the sportsbooks') : html`The best price on each side${bookCount ? ` across ${bookCount} ${bookCount === 1 ? 'sportsbook' : 'sportsbooks'}` : ''}`}. Times are ${site.clock.zoneName()}.</p>`;
  const main = html`${heading(site, sport, 'odds', `${info.label} odds`)}
${intro}
<p class="notice" id="offline" hidden>This page has stopped updating. <a href="${path}">Reload</a> to see current prices.</p>
${boardFragment(site, sport)}`;
  return layout(site, { title: `${info.label} odds`, description: `${info.label} moneylines, spreads and totals with the best price on each side.`, path, sport, view: 'odds', main, hero: top ? hero(site, sport) : null });
}

// Only the part that changes: what the browser script fetches every 15 seconds. On the home page of
// a LOOK it brings the strip under the name too (public/looks/strip.js puts it there).
export function boardFragment(site, sport, home = false) {
  const entry = site.cache[sport].odds;
  const games = entry.data?.games ?? [];
  const shown = games.slice(0, MOST_GAMES);
  const content = !games.length
    ? html`<p class="empty">No games listed right now.</p>`
    : html`${games.length > shown.length ? html`<p class="note">Showing the next ${shown.length} of ${games.length} games.</p>` : ''}
<table class="board" role="table">
<caption class="sr">${SPORTS[sport].label} odds: the best price on each side of every game</caption>
<thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Game</th><th role="columnheader" scope="col">Moneyline</th><th role="columnheader" scope="col">Spread</th><th role="columnheader" scope="col">Total</th></tr></thead>
${rows(site, sport, shown)}
</table>`;
  const after = home && site.config.look ? html`<div id="strip-next" hidden>${strip(site, sport)}</div>` : '';
  return board(site, entry, `/${sport}`, content, null, after);
}

function rows(site, sport, games) {
  const info = SPORTS[sport];
  const { clock } = site;
  const now = site.now();
  const out = [];
  let day = '';
  for (const game of games) {
    if (clock.dayKey(game.start) !== day) {
      day = clock.dayKey(game.start);
      out.push(html`<tbody role="rowgroup" class="day"><tr role="row"><th role="columnheader" scope="colgroup" colspan="4">${clock.day(game.start)}</th></tr></tbody>`);
    }
    const titles = new Map(game.books.map((book) => [book.key, book.title]));
    const { ml, spread: sp, total } = game.best;
    const [first, second] = info.homeFirst ? ['home', 'away'] : ['away', 'home'];
    const books = game.books.length;
    const look = site.config.look ? ` card ${sideColours(sport, game)}` : '';
    const head = html`<tr role="row" class="game-head"><th role="rowheader" scope="rowgroup" colspan="4"><time datetime="${new Date(game.start).toISOString()}">${clock.time(game.start)}</time>${startedMark(game, now)}${info.joiner === 'vs' && game.league ? html` <span class="league">${game.league}</span>` : ''} <a class="more" id="m-${game.slug}" href="/${sport}/game/${game.slug}">${books > 1 && !started(game, now) ? `Compare ${books} books` : 'Game page'}<span class="sr">: ${matchup(info, game)}</span></a></th></tr>`;
    if (started(game, now)) {
      const sides = [game[first], game[second], ...(ml.draw ? ['Draw'] : [])];
      out.push(html`<tbody role="rowgroup" class="game${look}" id="g-${game.slug}">
${head}
${sides.map((name, i) => html`<tr role="row"><th role="rowheader" scope="row">${name}</th>${i === 0 ? html`<td role="cell" class="started" colspan="3" rowspan="${sides.length}">Prices are not compared once a game has started.</td>` : ''}</tr>`)}
</tbody>`);
      continue;
    }
    const side = (name, key, over) => html`<tr role="row">
<th role="rowheader" scope="row">${name}</th>
<td role="cell">${offer(site, ml[key], titles)}</td>
<td role="cell">${sp ? offer(site, sp[key], titles, spread(key === 'home' ? sp.point : -sp.point)) : offer(site, null)}</td>
<td role="cell">${total ? offer(site, total[over ? 'over' : 'under'], titles, html`<abbr title="${over ? 'Over' : 'Under'}">${over ? 'O' : 'U'}</abbr> ${total.point}`) : offer(site, null)}</td>
</tr>`;
    out.push(html`<tbody role="rowgroup" class="game${look}" id="g-${game.slug}">
${head}
${side(game[first], first, true)}
${side(game[second], second, false)}
${ml.draw ? html`<tr role="row"><th role="rowheader" scope="row">Draw</th><td role="cell">${offer(site, ml.draw, titles)}</td><td role="cell"></td><td role="cell"></td></tr>` : ''}
</tbody>`);
  }
  return out;
}

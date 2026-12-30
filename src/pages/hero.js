// The top of a look's home page: the photo, the site's name set large, and the strip under it
// with a few of the site's own prices. Only for a site with a LOOK (src/looks.js).

import { html } from '../html.js';
import { SPORTS } from '../config.js';
import { LOOKS } from '../looks.js';
import { price } from '../format.js';
import { freshness, matchup, started } from './parts.js';
import { label, mainLines, upcoming } from './props.js';

export function hero(site, sport) {
  const { lines, w, l } = site.config.bigName;
  return html`<div class="hero">
<div class="wrap"><p class="hero-name w${w} l${l}" translate="no">${lines.map((line, i) => html`${i ? ' ' : ''}<span>${line}</span>`)}</p></div>
<div id="strip">${strip(site, sport)}</div>
</div>`;
}

// What stands under the name, or nothing. The same rules as the boards: no price that has stopped
// updating, none of a game that has started, and no player props for someone who may not see them.
export function strip(site, sport) {
  const { strip: kind } = LOOKS[site.config.look];
  if (kind === 'button') return html`<p class="wrap"><a class="see" href="#main">See the odds</a></p>`;
  const props = kind === 'props' ? threeProps(site, sport) : null;
  if (props) return list('cells', `${SPORTS[sport].label} player props, best prices`, props.map((row) => propCell(site, sport, row)));
  const entry = site.cache[sport].odds;
  if (freshness(entry, site.now()).state !== 'fresh') return '';
  const games = entry.data.games.filter((game) => !started(game, site.now()) && game.best.ml.home && game.best.ml.away);
  if (!games.length) return '';
  const name = `${SPORTS[sport].label} moneylines, best prices`;
  // Two games of two teams; in soccer one game, with its draw.
  if (kind === 'rows') return list('rows', name, games.slice(0, SPORTS[sport].homeFirst ? 1 : 2).flatMap((game) => sides(sport, game).map((side) => teamRow(site, sport, game, side))));
  return list('cells', name, games.slice(0, 3).map((game) => gameCell(site, sport, game)));
}

const list = (kind, name, items) => html`<ul class="wrap ${kind}" aria-label="${name}">${items}</ul>`;

// Three players in one category, each with a price on both sides: the highest lines of the next
// game, or of the next few when it has fewer than three. Null when there is none to show this visitor.
function threeProps(site, sport) {
  const entry = site.cache[sport].props;
  if (!site.config.props || entry.refused) return null;
  if (site.members?.on && !site.viewer?.allowed) return null; // for members (src/members.js)
  if (freshness(entry, site.now()).state !== 'fresh') return null;
  const byCategory = new Map();
  for (const game of upcoming(site, sport)) {
    for (const row of mainLines(game.rows)) {
      if (row.kind !== 'ou' || !row.best.over || !row.best.under) continue;
      const found = byCategory.get(row.category) ?? [];
      if (found.some((other) => other.key === row.key)) continue; // both games of a doubleheader
      byCategory.set(row.category, [...found, { ...row, game }]);
    }
    const rows = [...byCategory.values()].find((found) => found.length >= 3);
    if (rows) return rows.sort((a, b) => b.line - a.line).slice(0, 3);
  }
  return null;
}

function propCell(site, sport, row) {
  const shown = (best) => price(best.price, site.config.oddsFormat);
  return html`<li><a href="/${sport}/props?game=${row.game.slug}"><span class="who">${row.player}</span> <span class="what">${label(row.category)}</span> <span class="line">${row.line}</span> <span class="prices-two"><span>Over ${shown(row.best.over)}</span> <span>Under ${shown(row.best.under)}</span></span></a></li>`;
}

// A game's sides in the order its board shows them; soccer has the draw between the two. A US sport
// has two sides even where a book prices the draw after regulation.
function sides(sport, game) {
  const names = shortNames(sport, game);
  const { home, away, draw } = game.best.ml;
  if (!SPORTS[sport].homeFirst) return [{ name: names.away, best: away }, { name: names.home, best: home }];
  return [{ name: names.home, best: home }, ...(draw ? [{ name: 'Draw', best: draw }] : []), { name: names.away, best: away }];
}

// Both teams' short names, or their full ones where the short ones are the same (an All-Star game).
function shortNames(sport, game) {
  const short = { home: shortName(sport, game.home), away: shortName(sport, game.away) };
  return short.home === short.away ? { home: game.home, away: game.away } : short;
}

function gameCell(site, sport, game) {
  const all = sides(sport, game);
  const three = all.length === 3;
  const prices = all.map(({ name, best }, i) => [three ? ['1', 'X', '2'][i] : name, best]);
  return html`<li><a href="/${sport}/game/${game.slug}"><span class="who">${matchup(SPORTS[sport], shortNames(sport, game))}</span> <span class="${three ? 'three' : 'two'}">${prices.map(([name, best]) => html`<span><span class="side">${name}</span> <b>${price(best.price, site.config.oddsFormat)}</b></span> `)}</span></a></li>`;
}

// `up`: a price of even money or longer, which a look may set apart.
function teamRow(site, sport, game, { name, best }) {
  return html`<li><a href="/${sport}/game/${game.slug}"><span class="who">${name}</span> <b${best.price > 0 ? html` class="up"` : ''}>${price(best.price, site.config.oddsFormat)}</b></a></li>`;
}

// "Portland Trail Blazers" -> "Trail Blazers": the strip has little room. Only in the leagues
// where a team's last word is its name; anywhere else the whole name is shown.
const TWO_WORDS = /(?:Trail Blazers|Red Sox|White Sox|Blue Jays|Maple Leafs|Red Wings|Blue Jackets|Golden Knights|Hockey Club)$/;
export function shortName(sport, name) {
  if (!['nba', 'nfl', 'nhl', 'mlb'].includes(sport)) return name;
  return name.match(TWO_WORDS)?.[0] ?? name.split(' ').at(-1);
}

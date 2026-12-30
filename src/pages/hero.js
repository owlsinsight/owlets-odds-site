// The top of a look's home page: the site's name set large and, beside or under it, a few of the
// site's own prices on cards in the teams' colours. Only for a site with a LOOK (src/looks.js).

import { html } from '../html.js';
import { SPORTS } from '../config.js';
import { LOOKS } from '../looks.js';
import { colours } from '../teams.js';
import { price } from '../format.js';
import { freshness, matchup, started } from './parts.js';
import { label, mainLines, upcoming } from './props.js';

export function hero(site, sport) {
  const { lines, w, l } = site.config.bigName;
  const { top } = LOOKS[site.config.look];
  const props = LOOKS[site.config.look].cards === 'props' && seesProps(site, sport);
  return html`<div class="hero top-${top}">
<div class="wrap">
<div class="hero-words">
<p class="hero-name w${w} l${l}" translate="no">${lines.map((line, i) => html`${i ? ' ' : ''}<span>${line}</span>`)}</p>
<p class="hero-line">${sports(site)} odds${site.config.props && !site.cache[sport].props.refused ? ' and player props' : ''}. <b>The best price on each side.</b></p>
${top === 'board' || top === 'row' ? '' : html`<p><a class="see" href="${props ? `/${sport}/props` : '#main'}">See the ${props ? 'props' : 'odds'}</a></p>`}
</div>
<div id="strip">${strip(site, sport)}</div>
</div>
</div>`;
}

// "NBA", "NBA and NHL", "NBA, NHL and MLB". "Soccer" only starts a sentence.
function sports({ config }) {
  const names = config.sports.map((key, i) => (i && ['soccer', 'tennis'].includes(key) ? key : SPORTS[key].label));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
}

// The cards beside the name, or nothing. The same rules as the boards: no price that has stopped
// updating, none of a game that has started, and no player props for someone who may not see them.
export function strip(site, sport) {
  const { top, cards } = LOOKS[site.config.look];
  if (top === 'board') return ''; // the board itself is right under the name
  const mine = (cards === 'props' && propCards(site, sport)) || gameCards(site, sport);
  if (!mine) return '';
  if (top === 'phone') return phone(site, sport, mine);
  if (top === 'phones') {
    // The second phone: the next sport that has games, or this one's player props.
    const other = site.config.sports.filter((key) => key !== sport).map((key) => [key, gameCards(site, key)]).find(([, found]) => found);
    const [second, theirs] = other ?? [sport, propCards(site, sport)];
    return html`${phone(site, sport, mine)}${theirs ? phone(site, second, theirs) : ''}`;
  }
  return mine;
}

// A drawing of a phone with this site on it. The frame, the name and the menu are only a picture.
function phone(site, sport, cards) {
  return html`<div class="phone"><div class="screen">
<div class="phone-top" aria-hidden="true"><b translate="no">${site.config.siteName}</b><p>${site.config.sports.slice(0, 5).map((key) => html`<span${key === sport ? html` class="on"` : ''}>${SPORTS[key].label}</span>`)}</p></div>
${cards}
</div></div>`;
}

const list = (name, items) => html`<ul class="cards" aria-label="${name}">${items}</ul>`;

const seesProps = (site, sport) => site.config.props && !site.cache[sport].props.refused && (!site.members?.on || Boolean(site.viewer?.allowed)); // for members (src/members.js)

// Three players in one category, each with a price on both sides: the highest lines of the next
// game, or of the next few when it has fewer than three. Null when there is none to show this visitor.
function propCards(site, sport) {
  const rows = threeProps(site, sport);
  return rows && list(`${SPORTS[sport].label} player props, best prices`, rows.map((row) => propCard(site, sport, row)));
}

function threeProps(site, sport) {
  if (!seesProps(site, sport) || freshness(site.cache[sport].props, site.now()).state !== 'fresh') return null;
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

// The next three games with a price on both sides, or null.
function gameCards(site, sport) {
  const entry = site.cache[sport].odds;
  if (freshness(entry, site.now()).state !== 'fresh') return null;
  const games = entry.data.games.filter((game) => !started(game, site.now()) && game.best.ml.home && game.best.ml.away);
  return games.length ? list(`${SPORTS[sport].label} moneylines, best prices`, games.slice(0, 3).map((game) => gameCard(site, sport, game))) : null;
}

const card = (sport, game) => html`class="card ${sideColours(sport, game)}"`;

// The colours of a game's two sides, in the order its board shows them.
export const sideColours = (sport, game) => (SPORTS[sport].homeFirst ? colours(game.home, game.away) : colours(game.away, game.home));

function propCard(site, sport, row) {
  const side = (name, best) => html`<span class="px"><small>${name}</small> ${figure(site, best)}</span>`;
  return html`<li><a ${card(sport, row.game)} href="/${sport}/props?game=${row.game.slug}"><span class="who">${row.player}</span> <span class="what">${label(row.category)}</span> <span class="line">${row.line}</span> <span class="two">${side('Over', row.best.over)} ${side('Under', row.best.under)}</span></a></li>`;
}

// `up`: a price of even money or longer, which is set apart.
const figure = (site, best) => html`<b${best.price > 0 && site.config.oddsFormat === 'american' ? html` class="up"` : ''}>${price(best.price, site.config.oddsFormat)}</b>`;

// A game's sides in the order its board shows them; soccer has the draw between the two. A US sport
// has two sides even where a book prices the draw after regulation.
function gameCard(site, sport, game) {
  const names = shortNames(sport, game);
  const { home, away, draw } = game.best.ml;
  const start = html`<time class="when" datetime="${new Date(game.start).toISOString()}">${site.clock.shortDay(game.start)}, ${site.clock.time(game.start)}</time>`;
  if (SPORTS[sport].homeFirst && draw) {
    const three = [['1', home], ['X', draw], ['2', away]];
    return html`<li><a ${card(sport, game)} href="/${sport}/game/${game.slug}">${start} <span class="who">${matchup(SPORTS[sport], names)}</span> <span class="three">${three.map(([name, best]) => html`<span class="px"><small>${name}</small> ${figure(site, best)}</span> `)}</span></a></li>`;
  }
  const two = SPORTS[sport].homeFirst ? [[names.home, home], [names.away, away]] : [[names.away, away], [names.home, home]];
  return html`<li><a ${card(sport, game)} href="/${sport}/game/${game.slug}">${start} ${two.map(([name, best]) => html`<span class="side"><span class="who">${name}</span> <span class="px">${figure(site, best)}</span></span> `)}</a></li>`;
}

// Both teams' short names, or their full ones where the short ones are the same (an All-Star game).
function shortNames(sport, game) {
  const short = { home: shortName(sport, game.home), away: shortName(sport, game.away) };
  return short.home === short.away ? { home: game.home, away: game.away } : short;
}

// "Portland Trail Blazers" -> "Trail Blazers": a card has little room. Only in the leagues
// where a team's last word is its name; anywhere else the whole name is shown.
const TWO_WORDS = /(?:Trail Blazers|Red Sox|White Sox|Blue Jays|Maple Leafs|Red Wings|Blue Jackets|Golden Knights|Hockey Club)$/;
export function shortName(sport, name) {
  if (!['nba', 'nfl', 'nhl', 'mlb'].includes(sport)) return name;
  return name.match(TWO_WORDS)?.[0] ?? name.split(' ').at(-1);
}

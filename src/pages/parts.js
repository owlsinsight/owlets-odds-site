// Pieces every page shares: the "updated" line, the notices, and how one price is drawn.

import { html } from '../html.js';
import { ago, price } from '../format.js';
import { every } from '../pace.js';
import { NO_ADD_ON, MONTH_USED } from '../poller.js';

export const STALE_FLOOR_MS = 180_000; // a page never says "not updating" sooner than this...
export const STALE_TIMES = 2.5; // ...nor before a fetch is this many intervals late
export const SHOWN_FOR_MS = 60 * 60_000; // prices that stopped updating stay listed this much longer, then go

// Is this data current? entry is cache[sport].odds or cache[sport].props (see poller.js).
//   loading  nothing fetched yet (the site has just started)
//   none     never received, and the last request failed
//   stale    received, but a fetch is overdue for the current pace, the feed itself says it
//            is stale, or requests are paused; `gone` when too old to show at all
//   fresh    received and current
export function freshness(entry, now) {
  if (!entry.at) return { state: entry.triedAt ? 'none' : 'loading' };
  const at = Math.min(entry.at, now); // never a time to come, whatever the clock did
  const age = now - at;
  // Late against the slower of the pace now and the pace it was fetched at: when the pace
  // speeds up, data fetched at the old pace is not late yet.
  // While nothing is fetched (every is Infinity) the pace it was fetched at counts; data fetched
  // while nothing more was to be fetched is late from the floor on.
  const late = (pace) => Math.max(STALE_FLOOR_MS, STALE_TIMES * pace);
  const pace = Number.isFinite(entry.every) ? entry.every : 0;
  const fetched = Number.isFinite(entry.fetchedEvery) ? entry.fetchedEvery : 0;
  const stale = age > late(Math.max(pace, fetched)) || entry.data.feedStale || Boolean(entry.paused);
  return { state: stale ? 'stale' : 'fresh', at, age, gone: stale && age > late(fetched) + SHOWN_FOR_MS };
}

// The wrapper the browser script refreshes. data-at is when the prices were current and
// data-now the server's clock, so "updated 12 s ago" is right even if the visitor's clock is not.
// `props`: the player props entry, on a page that also shows them (the game page).
// `after`: something the script carries elsewhere on the page (the strip of a look's home page).
export function board(site, entry, path, content, props = null, after = '') {
  const now = site.now();
  const fresh = freshness(entry, now);
  const shown = fresh.state === 'fresh' || (fresh.state === 'stale' && !fresh.gone);
  return html`<div id="board" data-at="${fresh.at ?? 0}" data-now="${now}">${status(site, entry, fresh, path, props)}${shown ? content : ''}${after}</div>`;
}

function status(site, entry, fresh, path, props) {
  const { clock } = site;
  if (fresh.state === 'loading') {
    return html`<p class="notice" role="status"><strong>Loading the first prices.</strong> They appear here as soon as they arrive. <a href="${path}">Reload</a></p>`;
  }
  // No Owls data on this server: the log tells the owner why; visitors only learn there are no prices.
  if (fresh.state === 'none' && entry.error?.code === NO_ADD_ON) {
    return html`<p class="notice" role="status" id="no-data"><strong>No prices to show.</strong> Prices cannot be shown on this site right now. <a href="${path}">Reload</a></p>`;
  }
  if (fresh.state === 'none' && entry.paused === MONTH_USED) {
    return html`<p class="notice" role="status" id="paused"><strong>No prices to show.</strong> Prices are paused because this site has used its data allowance for the month. <a href="${path}">Reload</a></p>`;
  }
  if (fresh.state === 'none') {
    return html`<p class="notice" role="status"><strong>No prices to show yet.</strong> This site is not receiving odds data right now. Prices appear here as soon as it does. <a href="${path}">Reload</a></p>`;
  }
  const at = fresh.at;
  const stamp = html`<time datetime="${new Date(at).toISOString()}">${clock.seconds(at)} ${clock.zone(at)}</time>`;
  if (fresh.state === 'stale') {
    const why = entry.paused === MONTH_USED ? html`<strong>Prices are paused.</strong> This site has used its data allowance for the month.` : html`<strong>Prices are not updating.</strong>`;
    const after = fresh.gone ? 'They are too old to show.' : 'The prices below may have changed since then.';
    return html`<p class="notice" role="status" id="stale">${why} The last update was ${clock.shortDay(at)} at ${stamp}, ${ago(fresh.age)} ago. ${after} <a href="${path}">Reload</a></p>`;
  }
  const pace = every(entry.every);
  const propsPace = props && freshness(props, site.now()).state === 'fresh' ? every(props.every) : null;
  const sentence = pace && propsPace ? `Odds here refresh ${pace} and player props ${propsPace}.` : pace ? `Prices here refresh ${pace}.` : '';
  return html`<p class="status"><span>Updated <span id="updated">${stamp}</span>.</span>${sentence ? html` <span>${sentence}</span>` : ''} <a id="reload" href="${path}">Reload</a></p>`;
}

// Which of several tied books to name: one the site has a link for, if any.
export const lead = (site, keys) => keys.find((key) => Object.hasOwn(site.config.bookLinks, key)) ?? keys[0];

// One price in a comparison table: the cell of one book. `mine` is that book's price,
// `best` the { price, books, priced } to beat (see best.js), `point` an optional line shown before it.
// A price nobody else is offering is not marked: "best" of one says nothing.
export function priceCell(site, book, mine, best, point = null) {
  if (mine === null || mine === undefined) return html`<td class="none">–</td>`;
  const isBest = Boolean(best && best.priced > 1 && best.books.includes(book));
  const figure = html`${point === null ? '' : html`<span class="pt">${point}</span> `}${isBest ? html`<b>${price(mine, site.config.oddsFormat)}</b>` : price(mine, site.config.oddsFormat)}`;
  const link = Object.hasOwn(site.config.bookLinks, book) ? site.config.bookLinks[book] : null;
  const inner = link ? html`<a href="${link}" rel="sponsored noopener">${figure}</a>` : figure;
  return isBest ? html`<td class="best"><span class="mark">best</span>${inner}</td>` : html`<td>${inner}</td>`;
}

// The best price with the name of the book that has it: a cell of the odds board and of the
// "Best" column. `titles` is a Map from book keys to names; `point` is an optional line ("−1.5", "O 232").
export function offer(site, best, titles, point = null) {
  if (!best) return html`<span class="offer none"><span class="px">–</span></span>`;
  const book = lead(site, best.books);
  const others = best.books.length - 1;
  const inner = html`${point === null ? '' : html`<span class="pt">${point}</span>`}<b class="px">${price(best.price, site.config.oddsFormat)}</b><span class="bk">${titles.get(book) ?? book}${others ? `, ${others} more` : ''}</span>`;
  const link = Object.hasOwn(site.config.bookLinks, book) ? site.config.bookLinks[book] : null;
  return link ? html`<a class="offer" href="${link}" rel="sponsored noopener">${inner}</a>` : html`<span class="offer">${inner}</span>`;
}

// "Denver Nuggets at Portland Trail Blazers", or "Arsenal vs Chelsea" where the home side goes first.
export function matchup(sportInfo, game) {
  const [first, second] = sportInfo.homeFirst ? [game.home, game.away] : [game.away, game.home];
  return `${first} ${sportInfo.joiner} ${second}`;
}

// A game that has started is not compared: some books keep showing their prices from before
// the start, which would look like the best price. `live` is set by a book with current prices.
export const started = (game, now) => game.live || game.start <= now;
export const startedMark = (game, now) => (game.live ? html` <span class="live">Live</span>` : started(game, now) ? html` <span class="live">Started</span>` : '');

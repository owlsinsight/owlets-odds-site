// The LOOK setting: the pages it changes, the strip of prices under the name, and the name's size.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { startSite, recorded, fixture, copy, text, demoRoutes, REFUSAL } from './helpers.js';
import { loadConfig } from '../src/config.js';
import { LOOKS, fitName, lookFile } from '../src/looks.js';
import { COLOURS, QUIET, colours } from '../src/teams.js';
import { accentCss, contrast } from '../src/theme.js';
import { signValue } from '../src/members.js';

const KEYS = Object.keys(LOOKS);
const PAGES = ['/', '/?fragment=1', '/nba', '/nba/props', '/nba/game/denver-nuggets-at-portland-trail-blazers-20261216', '/nope'];
const css = (key) => fs.readFileSync(new URL(`../public/looks/${key}.css`, import.meta.url), 'utf8');
const stripOf = (html) => html.match(/<div id="strip">(.*?)<\/div>\n<\/div>\n<\/div>/s)[1];
const stripText = async (site, path = '/') => text(stripOf(await site.page(path)));
const without = (html, base) => html.replaceAll(base, '').replaceAll(new URL(base).host, '');

const PROPS = 'Donovan Mitchell Points 24.5 Over \u2212100 Under \u2212104 Jamal Murray Points 24.5 Over \u2212106 Under \u2212114 Tobias Harris Points 8.5 Over +102 Under \u2212110';
const LATE = 'Tue, Dec 15, 11:10 PM Nuggets \u2212115 Trail Blazers +113';
const MONEYLINES = `Tue, Dec 15, 8:10 PM Spurs \u2212186 Cavaliers +182 ${LATE}`;

test('LOOK: a known one is taken, an unknown one is the plain site with a log line, unset is silent', () => {
  const read = (env) => {
    const logs = [];
    const { look, theme } = loadConfig(env, (line) => logs.push(line));
    return { look, theme, logs };
  };
  assert.deepEqual(read({}), { look: null, theme: 'auto', logs: [] });
  assert.deepEqual(read({ LOOK: ' Blue-Line ' }), { look: 'blue-line', theme: 'dark', logs: [] });
  assert.deepEqual(read({ LOOK: 'neon', THEME: 'dark' }), { look: null, theme: 'dark', logs: [`[settings] LOOK="neon" is not one of ${KEYS.join(', ')}. Using the plain look.`] });
  assert.equal(read({ LOOK: 'constructor' }).look, null);
  assert.deepEqual(read({ LOOK: 'sundown', THEME: 'light' }), { look: 'sundown', theme: 'dark', logs: ['[settings] THEME is not used with a LOOK: Sundown has one theme of its own.'] });
});

test('without a LOOK nothing of a look is on any page or served; an unknown one gives the same pages', async () => {
  const [plain, unknown] = [await startSite(), await startSite({ env: { LOOK: 'neon' } })];
  try {
    for (const path of PAGES) {
      const html = without(await plain.page(path), plain.base);
      assert.equal(without(await unknown.page(path), unknown.base), html, path);
      assert.doesNotMatch(html, /looks\/|hero|strip|card|versus/, path);
    }
    for (const file of fs.readdirSync(new URL('../public/looks/', import.meta.url))) assert.equal((await plain.get(`/looks/${file}`)).status, 404, file);
  } finally {
    await plain.stop();
    await unknown.stop();
  }
});

test('each look: its own files and no other look\'s, on every page; the big name and the strip only at /', async () => {
  for (const key of KEYS) {
    const site = await startSite({ env: { LOOK: key, SITE_NAME: 'Courtside' } });
    try {
      for (const path of PAGES) {
        const html = await site.page(path);
        for (const other of KEYS) if (other !== key) assert.ok(!html.includes(`${other}.`), `${key} ${path} names ${other}`);
        if (path.includes('fragment')) continue;
        assert.ok(html.includes(`/looks/${key}.css`) && html.includes('/looks/teams.css') && html.includes('/looks/looks.woff2'), `${key} ${path}`);
        assert.ok(html.indexOf('/site.css') < html.indexOf('/looks/looks.css') && html.indexOf('/looks/looks.css') < html.indexOf(`/looks/${key}.css`));
        assert.doesNotMatch(html, /dark\.css|\/fonts\/|<style|style=|<script(?! src=)/, `${key} ${path}`);
        assert.ok(html.includes(`<meta name="color-scheme" content="${LOOKS[key].tone}">`), key);
        assert.equal(html.includes('class="hero '), path === '/', `${key} ${path}`);
        assert.equal((html.match(/<h1>/g) ?? []).length, 1);
      }
      for (const file of fs.readdirSync(new URL('../public/looks/', import.meta.url))) assert.equal((await site.get(`/looks/${file}`)).status, lookFile(file, key) ? 200 : 404, `${key}: ${file}`);
      // everything its stylesheets name is served, and nothing else is named
      const named = [...(await site.page('/looks/looks.css')).matchAll(/url\(([^)]+)\)/g), ...css(key).matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
      assert.deepEqual([...new Set(named)].sort(), LOOKS[key].top === 'field' ? [`${key}.svg`, 'looks.woff2'].sort() : ['looks.woff2']);
    } finally {
      await site.stop();
    }
  }
});

test('the colours of every look keep text at AA contrast, and an ACCENT is measured against its page', () => {
  for (const key of KEYS) {
    const variable = (name) => (css(key) + css('looks')).match(new RegExp(`--${name}: (#[0-9a-f]{6});`))[1];
    assert.equal(variable('bg'), LOOKS[key].page, key);
    assert.match(css('looks'), new RegExp(`color-scheme: ${LOOKS[key].tone};`));
    const pairs = [['ink', 'bg'], ['muted', 'bg'], ['accent', 'bg'], ['muted', 'band'], ['ink', 'band'], ['ink', 'accent-tint'], ['muted', 'accent-tint'], ['accent', 'accent-tint'], ['on-button', 'button'], ['notice-ink', 'notice-bg']];
    for (const [front, back] of pairs) assert.ok(contrast(variable(front), variable(back)) >= 4.5, `${key}: ${front} on ${back} is ${contrast(variable(front), variable(back)).toFixed(2)}`);
    for (const accent of ['#ffee00', '#ffffff', '#000000', '#0c7a57', '#ff0066', '#808080']) {
      const sheet = accentCss(accent, 'auto', LOOKS[key]);
      const [shown, tint, , on] = [...sheet.matchAll(/#[0-9a-f]{6}/g)].map((m) => m[0]);
      assert.doesNotMatch(sheet, /@media/);
      assert.ok(contrast(shown, LOOKS[key].page) >= 4.5 && contrast(shown, tint) >= 4.5 && contrast(shown, on) >= 4.5, `${key} with ${accent}: ${sheet}`);
    }
  }
});

test('one sport: the header has its two boards; more than one: the sports', async () => {
  const menu = (html) => text(html.match(/<nav aria-label="Sports">.*?<\/nav>/s)[0]);
  const one = await startSite({ env: { LOOK: 'blacktop', SPORTS: 'nba' } });
  const two = await startSite({ env: { LOOK: 'blacktop', SPORTS: 'nba,nhl' } });
  const none = await startSite({ env: { LOOK: 'blacktop', SPORTS: 'nba', PLAYER_PROPS: 'off' } });
  try {
    const html = await one.page('/nba/props');
    assert.equal(menu(html), 'Odds Player props');
    assert.match(html, /<a href="\/nba\/props" aria-current="page">Player props<\/a>/);
    assert.equal((html.match(/aria-current/g) ?? []).length, 1);
    assert.doesNotMatch(await one.page('/nope'), /aria-current/);
    assert.equal(menu(await two.page('/')), 'NBA NHL');
    assert.equal(menu(await none.page('/')), 'Odds');
  } finally {
    await Promise.all([one, two, none].map((site) => site.stop()));
  }
});

test('the strip of each look, from the site\'s own prices', async () => {
  const strips = {
    sundown: `Odds board NBA NHL MLB ${PROPS}`,
    'blue-line': PROPS,
    halfcourt: `Odds board NBA NHL MLB ${MONEYLINES} Odds board NBA NHL MLB ${PROPS}`, // no games in the other two: this sport's props
    blacktop: '', // the board itself is there
    'ninth-inning': MONEYLINES,
    matchday: MONEYLINES,
  };
  for (const [key, wanted] of Object.entries(strips)) {
    const site = await startSite({ env: { LOOK: key } });
    try {
      assert.equal(await stripText(site), wanted, key);
      // the refresh brings the same strip along, hidden, and only at /
      const fragment = await site.page('/?fragment=1');
      assert.equal(text(fragment.match(/<div id="strip-next" hidden>(.*)<\/div><\/div>/s)[1]), wanted, key);
      assert.ok(!(await site.page('/nba?fragment=1')).includes('strip-next'));
      assert.ok(!(await site.page('/')).includes('strip-next'), 'the page itself carries it once');
    } finally {
      await site.stop();
    }
  }
  const soccer = await startSite({ env: { LOOK: 'matchday', SPORTS: 'soccer', ODDS_FORMAT: 'decimal' } });
  try {
    assert.equal(await stripText(soccer), 'Fri, Dec 18, 12:30 PM Frosinone vs Lazio 1 3.04 X 4.00 2 2.24 Sat, Dec 19, 10:00 AM Manchester City vs Hull City 1 1.27 X 7.17 2 12.00 Wed, Jan 20, 3:00 PM Sporting CP vs Barcelona 1 5.00 X 4.90 2 1.56');
  } finally {
    await soccer.stop();
  }
});

test('the strip never shows a game that has started, or a price that is not updating', async () => {
  // the odds feed calls one game live, the props feed the other: neither is in the strip
  const routes = recorded();
  const [odds, props] = [copy(fixture('nba-odds')), copy(fixture('nba-props'))];
  for (const events of Object.values(odds.data)) for (const event of events) if (event.home_team === 'Cleveland Cavaliers') event.status = 'live';
  for (const game of props.data) if (game.homeTeam === 'Portland Trail Blazers') game.isLive = true;
  routes['/api/v1/nba/odds'] = { body: odds };
  const rows = await startSite({ env: { LOOK: 'matchday' }, routes });
  const both = await startSite({ env: { LOOK: 'blue-line' }, routes: { ...routes, '/api/v1/nba/props': { body: props } } });
  const site = await startSite({ env: { LOOK: 'blue-line' } });
  try {
    assert.equal(await stripText(rows), LATE);
    assert.equal(await stripText(both), LATE, 'no props of either: the moneylines of the game the odds feed has not started');

    // past the start of the first game by the clock, prices fresh
    const evening = Date.parse('2026-12-16T01:30:00Z') - site.clock.t;
    site.clock.t += evening;
    site.source.routes = demoRoutes(evening); // the feed's times move on, the games' starts do not
    await site.poll();
    assert.equal(await stripText(site), LATE);
  } finally {
    await Promise.all([rows, both, site].map((s) => s.stop()));
  }

  for (const key of KEYS.filter((k) => LOOKS[k].top !== 'board')) {
    const stale = await startSite({ env: { LOOK: key } });
    try {
      assert.notEqual(await stripText(stale), '', key);
      stale.source.routes = {};
      stale.clock.t += 10 * 60_000;
      const html = await stale.page('/');
      assert.match(html, /not updating/, key);
      assert.equal(stripOf(html), '', `${key}: no strip of old prices`);
    } finally {
      await stale.stop();
    }
  }
});

test('nothing to show: no strip, before the first prices and in a sport without games', async () => {
  for (const key of KEYS) {
    const [starting, empty] = [await startSite({ env: { LOOK: key }, load: false }), await startSite({ env: { LOOK: key, SPORTS: 'mlb' } })];
    try {
      for (const site of [starting, empty]) {
        const html = await site.page('/');
        assert.equal(stripOf(html), '', key);
        assert.match(html, /class="hero-name/);
      }
    } finally {
      await starting.stop();
      await empty.stop();
    }
  }
});

test('player props in the strip are only for someone who may see them; anyone else gets moneylines', async () => {
  const secret = 'x'.repeat(40);
  const signUps = { LOOK: 'blue-line', MEMBERS_SECRET: secret, DISCORD_CLIENT_ID: 'a', DISCORD_CLIENT_SECRET: 'b' };
  const refused = { ...recorded(), '/api/v1/nba/props': REFUSAL };
  const cookie = (site) => ({ cookie: `members=${signValue(secret, { p: 'session', sub: 'discord:80351110224678912', name: 'Nelly', email: 'nelly@example.com', exp: site.clock.t + 86_400_000 })}` });
  const read = async (site, headers) => {
    const [page, fragment] = await Promise.all(['/', '/?fragment=1'].map(async (path) => (await site.get(path, headers)).text()));
    return { strip: text(stripOf(page)), all: page + fragment };
  };
  const [free, paid, plan, off] = await Promise.all([
    startSite({ env: signUps }),
    startSite({ env: { ...signUps, MEMBERS_STRIPE_KEY: 'sk_test_abcdefghijklmnop', MEMBERS_PRICE: '9.99' }, fetchImpl: async () => new Response('{"data":[]}') }),
    startSite({ env: { LOOK: 'blue-line' }, routes: refused }),
    startSite({ env: { LOOK: 'blue-line', PLAYER_PROPS: 'off' } }),
  ]);
  try {
    // the member first, then the visitor: a page kept for one is never given to the other
    assert.equal((await read(free, cookie(free))).strip, PROPS, 'logged in, and logging in is all it takes');
    for (const [site, headers, who] of [[free, {}, 'logged out'], [paid, {}, 'logged out, payments on'], [paid, cookie(paid), 'logged in, not known to have paid'], [plan, {}, 'a plan without props'], [off, {}, 'PLAYER_PROPS=off']]) {
      const { strip, all } = await read(site, headers);
      assert.equal(strip, MONEYLINES, who);
      assert.match(all, /class="see" href="#main">See the odds</, who);
      assert.doesNotMatch(all, /Mitchell|Murray|Harris/, who);
    }
  } finally {
    await Promise.all([free, paid, plan, off].map((site) => site.stop()));
  }
});

test('the big name: every name from 1 to 60 letters gets lines and classes the stylesheet knows', () => {
  const sheet = css('looks');
  const names = ['A', 'Courtside', 'Second City Sports', 'W'.repeat(60), 'The Very Long Name of a Sports Odds Website for Everyone Xyz', 'a b c d e f g h i j k l m n o p q r s t u v w x y z 1 2 3 4', '日本スポーツ速報'];
  for (let i = 1; i <= 60; i++) names.push('Sharpshooter Odds and Player Props for Everyone in the Valley'.slice(0, i).trim(), 'x'.repeat(i));
  for (const { wrapAt } of Object.values(LOOKS)) {
    for (const name of names) {
      const { lines, w, l } = fitName(name, wrapAt);
      assert.ok(sheet.includes(`.w${w} {`) && sheet.includes(`.l${l} {`), `${name}: w${w} l${l}`);
      assert.equal(l, lines.length);
      assert.equal(lines.join('').replaceAll(' ', ''), name.replaceAll(' ', ''), 'no letter is lost');
    }
  }
  assert.deepEqual(fitName('Courtside', 1), { lines: ['Courtside'], w: 9, l: 1 });
  assert.deepEqual(fitName('Full Court Press', 1).lines, ['Full', 'Court', 'Press']);
  assert.deepEqual(fitName('Rink Report', 13).lines, ['Rink Report'], 'short enough for one line');
  assert.deepEqual(fitName('Matchday Money Lines', 13).lines.length, 2);
});

test('the big name: no letter is wider than the width it is given, so a name never breaks inside a word', () => {
  // Measured in Chrome at weight 800 and letter-spacing -0.055em, in parts of the type size.
  const face = 'W1.003 M.909 m.874 w.853 O.736 Q.736 N.728 A.721 X.718 H.712 U.698 D.697 G.697 K.696 T.69 V.687 C.669 R.659 B.645 &.644 P.641 S.628 Y.624 4.614 Z.614 0.606 8.598 5.591 b.589 p.589 q.589 9.588 d.588 6.586 y.583 x.58 n.577 u.577 h.576 3.574 v.571 k.57 o.566 2.564 E.564 a.56 +.558 7.557 e.554 J.553 F.539 c.539 L.537 g.529 s.503 z.503 I.414 r.409 -.388 1.374 t.341 f.326 l.257 j.256 !.256 i.239 ..234 \'.174';
  const unit = Number(css('looks').match(/--letter: ([\d.]+);/)[1]);
  for (const entry of face.split(' ')) {
    const [c, wide] = [entry[0], Number(entry.slice(1))];
    const { lines, w } = fitName(c.repeat(9), 99);
    assert.equal(lines.length, 1);
    assert.ok(w * unit >= 9 * wide, `${c}: ${(w * unit / 9).toFixed(3)} given, ${wide} needed`);
  }
});

test('the big name is text, whatever is in it', async () => {
  const site = await startSite({ env: { LOOK: 'sundown', SITE_NAME: '<b>Odds</b> & "Lines"' } });
  try {
    const html = await site.page('/');
    const name = html.match(/<p class="hero-name[^>]*>(.*?)<\/p>/s)[1];
    assert.equal(text(name), '<b>Odds</b> & "Lines"');
    assert.ok(!html.includes('<b>Odds'));
  } finally {
    await site.stop();
  }
});

test('strip.js: a refresh of the board moves the new strip into place, and leaves an unchanged one alone', () => {
  const node = (id, inner) => ({ id, innerHTML: inner, childNodes: [inner], moved: 0, removed: 0, querySelectorAll: () => [], replaceChildren(next) { this.innerHTML = next; this.moved += 1; }, remove() { this.removed += 1; } });
  const nodes = { board: node('board', ''), strip: node('strip', 'old') };
  let changed;
  const context = { document: { getElementById: (id) => nodes[id] ?? null, activeElement: null }, MutationObserver: class { constructor(run) { changed = run; } observe() {} } };
  vm.runInNewContext(fs.readFileSync(new URL('../public/looks/strip.js', import.meta.url), 'utf8'), context);
  changed(); // a change that brings no strip
  assert.equal(nodes.strip.moved, 0);
  nodes['strip-next'] = node('strip-next', 'old');
  changed();
  assert.deepEqual([nodes.strip.moved, nodes['strip-next'].removed], [0, 1]);
  nodes['strip-next'] = node('strip-next', 'new');
  changed();
  assert.deepEqual([nodes.strip.innerHTML, nodes.strip.moved, nodes['strip-next'].removed], ['new', 1, 1]);
});

test('the strip where a feed is unusual: a draw priced in a US sport, two sides with one short name, a doubleheader', async () => {
  const odds = copy(fixture('nba-odds'));
  const rename = { 'Cleveland Cavaliers': 'Eastern Conference', 'San Antonio Spurs': 'Western Conference' };
  for (const events of Object.values(odds.data)) {
    for (const event of events) {
      for (const book of event.bookmakers) {
        for (const market of book.markets) {
          for (const o of market.outcomes) o.name = rename[o.name] ?? o.name;
          if (market.key === 'h2h') market.outcomes.push({ name: 'Draw', price: 1500 });
        }
      }
      event.home_team = rename[event.home_team] ?? event.home_team;
      event.away_team = rename[event.away_team] ?? event.away_team;
    }
  }
  const routes = { ...recorded(), '/api/v1/nba/odds': { body: odds } };
  const [cells, rows, soccer] = await Promise.all([
    startSite({ env: { LOOK: 'matchday' }, routes }),
    startSite({ env: { LOOK: 'ninth-inning' }, routes }),
    startSite({ env: { LOOK: 'matchday', SPORTS: 'soccer' } }),
  ]);
  try {
    const named = 'Tue, Dec 15, 8:10 PM Western Conference \u2212186 Eastern Conference +182';
    assert.equal(await stripText(cells), `${named} ${LATE}`, 'teams by name, never 1 X 2 the wrong way round');
    assert.equal(await stripText(rows), `${named} ${LATE}`);
    assert.match(await stripText(soccer), /^Fri, Dec 18, 12:30 PM Frosinone vs Lazio 1 \+204 X \+300 2 \+124 /, 'soccer: with its draw');
  } finally {
    await Promise.all([cells, rows, soccer].map((s) => s.stop()));
  }

  // Both games of a doubleheader price the same two players: each is there once, and the game after has the third.
  const props = copy(fixture('nba-props'));
  const first = props.data.find((game) => game.homeTeam === 'Cleveland Cavaliers');
  const again = copy([first]);
  for (const game of again) {
    game.gameId = `${game.gameId}-G2`;
    game.commenceTime = new Date(Date.parse(game.commenceTime) + 3_600_000).toISOString();
    // and a book may add the team to a name in one of them
    for (const book of game.books) for (const p of book.props) if (p.playerName === 'Donovan Mitchell') p.playerName = 'Donovan Mitchell (CLE)';
  }
  props.data.push(...again);
  const twice = await startSite({ env: { LOOK: 'sundown' }, routes: { ...recorded(), '/api/v1/nba/props': { body: props } } });
  try {
    const who = (await stripText(twice)).match(/[A-Z][a-z]+ [A-Z][a-z]+(?=(?: \(CLE\))? Points)/g);
    assert.equal(who.length, 3);
    assert.equal(new Set(who).size, 3, who.join(', '));
  } finally {
    await twice.stop();
  }
});

test('the big name: one long word has no space put in it', () => {
  for (const { wrapAt } of Object.values(LOOKS)) {
    const { lines } = fitName('W'.repeat(60), wrapAt);
    assert.equal(lines.join('').length, 60);
    assert.doesNotMatch(fitName(`Al ${'x'.repeat(40)}`, wrapAt).lines.join('|').replace('Al ', 'Al|'), / /);
  }
});

test('team colours: white text and every look\'s own colour read on all of them; two teams never share one', () => {
  const sheet = css('teams');
  const value = (name, side) => sheet.match(new RegExp(`\\.${side}-${name} \\{\\n  --${side}: (#[0-9a-f]{6});`))[1];
  const dim = (hex, by) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - by)).toString(16).padStart(2, '0')).join('');
  const lit = (hex, by) => '#' + [1, 3, 5].map((i) => { const n = parseInt(hex.slice(i, i + 2), 16); return Math.round(n + (255 - n) * by).toString(16).padStart(2, '0'); }).join('');
  const over = (back, by) => '#' + [1, 3, 5].map((i) => Math.round(255 * by + parseInt(back.slice(i, i + 2), 16) * (1 - by)).toString(16).padStart(2, '0')).join('');
  const faded = [...css('looks').matchAll(/([^{}]+)\{[^{}]*?opacity: ([\d.]+);/g)].map((m) => [m[1].trim().split('\n').at(-1), Number(m[2])]);
  assert.ok(faded.length >= 3 && faded.every(([, by]) => by >= 0.86), JSON.stringify(faded));
  assert.doesNotMatch(css('looks'), /\.league \{[^}]*opacity/, 'the league stands on the bare card');
  for (const name of [...COLOURS, ...QUIET]) {
    const box = dim(value(name, 'a'), 0.32);
    assert.ok(contrast(over(box, 0.86), box) >= 4.5, `a faded word on a price of ${name}`);
    assert.equal(value(name, 'a'), value(name, 'b'));
    const colour = value(name, 'a');
    // the card is a little lighter at its first corner (0.12 white, and the fine lines), a price stands on 0.32 black
    assert.ok(contrast('#ffffff', lit(colour, 0.12)) >= 4.5, `white on ${name}: ${contrast('#ffffff', lit(colour, 0.12)).toFixed(2)}`);
    for (const key of KEYS) {
      const up = css(key).match(/--up: (#[0-9a-f]{6});/)[1];
      assert.ok(contrast(up, dim(colour, 0.32)) >= 4.5, `${key} on ${name}: ${contrast(up, dim(colour, 0.32)).toFixed(2)}`);
    }
  }
  assert.equal(colours('San Antonio Spurs', 'Cleveland Cavaliers'), 'a-silver b-maroon');
  assert.equal(colours('Arsenal', 'Liverpool'), 'a-red b-black', 'one colour twice');
  assert.equal(colours('Brooklyn Nets', 'Los Angeles Kings'), 'a-black b-silver');
  const unknown = colours('Nowhere Rovers', 'Boston Celtics');
  assert.match(unknown, /^a-(slate|stone|moss|plum) b-green$/, 'a team that is not listed is never given another team\'s colour');
  assert.equal(colours('Nowhere Rovers', 'Boston Celtics'), unknown);
});

test('each game has its colours on the board and on its own page, and a sport without a look has none', async () => {
  const site = await startSite({ env: { LOOK: 'blacktop' } });
  try {
    assert.match(await site.page('/nba'), /class="game card a-silver b-maroon" id="g-san-antonio-spurs-at-cleveland-cavaliers/);
    assert.match(await site.page(PAGES[4]), /<div class="versus card a-navy b-red">/);
  } finally {
    await site.stop();
  }
});

test('the top of the home page says what the site has, and leads to it', async () => {
  const line = async (env, routes) => {
    const site = await startSite({ env, ...(routes ? { routes } : {}) });
    try {
      const html = await site.page('/');
      return [text(html.match(/<p class="hero-line">(.*?)<\/p>/s)[1]), html.match(/class="see" href="([^"]+)">([^<]+)</)?.slice(1) ?? null];
    } finally {
      await site.stop();
    }
  };
  assert.deepEqual(await line({ LOOK: 'sundown', SPORTS: 'nba' }), ['NBA odds and player props. The best price on each side.', ['/nba/props', 'See the props']]);
  assert.deepEqual(await line({ LOOK: 'halfcourt', SPORTS: 'nba,nhl,mlb,soccer' }), ['NBA, NHL, MLB and soccer odds and player props. The best price on each side.', ['#main', 'See the odds']]);
  assert.deepEqual(await line({ LOOK: 'sundown', SPORTS: 'nba', PLAYER_PROPS: 'off' }), ['NBA odds. The best price on each side.', ['#main', 'See the odds']]);
  assert.deepEqual(await line({ LOOK: 'blacktop', SPORTS: 'soccer,nba' }), ['Soccer and NBA odds and player props. The best price on each side.', null]);
});

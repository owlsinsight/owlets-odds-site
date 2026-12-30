// The LOOK setting: a finished design for the whole site, in place of the plain one.
//
// The looks are one family: a black page, the site's name set large, and every game on a card in
// its two teams' colours (src/teams.js). What is the same in all of them is in public/looks/looks.css.
// One line here and one file, public/looks/<key>.css, make a look: its colours, and what is special
// about the top of its home page. A look may have a drawing too, public/looks/<key>.svg.
//
//   label   the look's name
//   tone    'light' or 'dark': what the browser's own parts (scrollbars, menus) follow
//   page    the page colour, the same as --bg in the stylesheet (ACCENT is measured against it)
//   top     the top of the home page (src/pages/hero.js): 'phones' two phones with the site on them,
//           'phone' one, 'field' the cards on a drawing of the field, 'row' a row of cards under
//           the name, 'board' the board itself right under the name
//   cards   what the cards there are: 'games', or 'props' for three player props
//   wrapAt  a name longer than this many letters is broken into lines (1: one word a line)

const look = (label, top, cards, wrapAt) => ({ label, tone: 'dark', page: '#000000', top, cards, wrapAt });

export const LOOKS = {
  sundown: look('Sundown', 'phone', 'props', 10),
  matchday: look('Matchday', 'row', 'games', 18),
  halfcourt: look('Halfcourt', 'phones', 'games', 10),
  'blue-line': look('Blue Line', 'field', 'props', 10),
  blacktop: look('Blacktop', 'board', 'games', 18),
  'ninth-inning': look('Ninth Inning', 'field', 'games', 10),
};

// The files of public/looks/ a site serves: the shared ones and its own look's. Without a look, none.
export const lookFile = (name, key) => Boolean(key) && ['looks', 'teams', 'strip', 'OFL-looks', key].includes(name.replace(/\.[^.]*$/, ''));

// ---- The big name, sized without an inline style (the site allows none) ----
//
// The lines are chosen here, and two classes say how long the longest one is (w1 to w40) and how
// many there are (l1 to l4). The stylesheet turns those into the size that fits.

const MOST_LINES = 4;
const LONGEST_WORD = 21; // a longer word is cut into pieces of this width

// How wide a letter is, in units of 0.55 of the type size (--letter in looks.css): never less than the face's own width.
const letter = (c) => (/[ilj.,'’!|:;()[\] ]/.test(c) ? 0.55 : /[Ifrt\-·]/.test(c) ? 0.76 : /[mwMW@%&]/.test(c) ? 1.85 : c.charCodeAt(0) > 0x24f ? 1.9 : /\p{Lu}/u.test(c) ? 1.35 : /[0-9]/.test(c) ? 1.15 : 1.1);
const width = (text) => [...text].reduce((sum, c) => sum + letter(c), 0);

// "Sharpshooters Hub", 1 -> { lines: ['Sharpshooters', 'Hub'], w: 13, l: 2 }
export function fitName(name, wrapAt) {
  const words = name.split(/\s+/).filter(Boolean).flatMap(pieces);
  let best = [join(words)];
  for (let lines = 2; lines <= Math.min(MOST_LINES, words.length) && longest(best) > wrapAt; lines++) {
    const next = split(words, lines);
    if (longest(next) < longest(best)) best = next;
  }
  return { lines: best, w: Math.min(40, Math.max(1, Math.ceil(longest(best)))), l: best.length };
}

const longest = (lines) => Math.max(...lines.map(width));

// The pieces of one long word: the second and later ones start with a mark, so that two on one line are not given a space.
const MARK = '\0';
const join = (words) => words.join(' ').replace(/ ?\0/g, '');
function pieces(word) {
  const out = [''];
  for (const c of word) {
    if (out.at(-1) && width(out.at(-1) + c) > LONGEST_WORD) out.push('');
    out[out.length - 1] += c;
  }
  return out.map((piece, i) => (i ? MARK + piece : piece));
}

// The words in `count` lines, in order, with the longest line as short as it can be.
function split(words, count) {
  if (count === 1 || words.length <= 1) return [join(words)];
  let best = null;
  for (let first = 1; first <= words.length - count + 1; first++) {
    const lines = [join(words.slice(0, first)), ...split(words.slice(first), count - 1)];
    if (!best || longest(lines) < longest(best)) best = lines;
  }
  return best;
}

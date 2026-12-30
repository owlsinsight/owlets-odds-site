// The LOOK setting: a finished design for the whole site, in place of the plain one.
//
// One line here and four files in public/looks/ make a look:
//   <key>.css         its colours (the names from public/site.css) and the drawing of its home page
//   <key>.jpg         the photo at the top of the home page
//   <key>.woff2       the face of the big name (its licence beside it, OFL-<key>.txt)
//   looks.css, looks.woff2 and strip.js are shared by all of them.
//
//   label   the look's name
//   tone    'light' or 'dark': what the browser's own parts (scrollbars, menus) follow
//   page    the page colour, the same as --bg in its stylesheet (ACCENT is measured against it)
//   strip   what stands on the photo under the name, from the site's own data (src/pages/hero.js):
//           'props' three player props, 'games' the next three games, 'rows' the teams of the
//           next two games, 'button' a button to the board
//   wrapAt  a name longer than this many letters is broken into lines (1: one word a line)

export const LOOKS = {
  sundown: { label: 'Sundown', tone: 'dark', page: '#12323a', strip: 'props', wrapAt: 1 },
  matchday: { label: 'Matchday', tone: 'light', page: '#ffffff', strip: 'games', wrapAt: 13 },
  halfcourt: { label: 'Halfcourt', tone: 'light', page: '#f3efe2', strip: 'rows', wrapAt: 1 },
  'blue-line': { label: 'Blue Line', tone: 'light', page: '#f4f8fb', strip: 'props', wrapAt: 14 },
  blacktop: { label: 'Blacktop', tone: 'dark', page: '#1b1917', strip: 'rows', wrapAt: 1 },
  'ninth-inning': { label: 'Ninth Inning', tone: 'dark', page: '#12372a', strip: 'button', wrapAt: 1 },
};

// The files of public/looks/ a site serves: the shared ones and its own look's. Without a look, none.
export const lookFile = (name, key) => Boolean(key) && ['looks', 'strip', 'CREDITS', 'OFL-looks', key, `OFL-${key}`].includes(name.replace(/\.[^.]*$/, ''));

// ---- The big name, sized without an inline style (the site allows none) ----
//
// The lines are chosen here, and two classes say how long the longest one is (w1 to w40) and how
// many there are (l1 to l4). Each look's stylesheet turns those into the size that fits.

const MOST_LINES = 4;
const LONGEST_WORD = 18; // a longer word is cut into pieces of this width

// About how wide a letter is, in ordinary small letters: W counts for more than i.
const letter = (c) => (/[ilj.,'’!|:;()[\]\-· ]/.test(c) ? 0.55 : /[mwMW@%&]/.test(c) ? 1.55 : /[A-Z0-9]/.test(c) ? 1.2 : c.charCodeAt(0) > 0x24f ? 1.9 : 1);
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

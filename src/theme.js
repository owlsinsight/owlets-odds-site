// The ACCENT setting. A builder gives one colour; this turns it into the two shades each theme
// needs (see --accent and --accent-tint in public/site.css) and keeps text in it readable:
// the colour is darkened in the light theme, or lightened in the dark one, until it has a
// contrast of 4.5 to 1 with the tint behind a best price (and so with the page as well).
// The page colours here must match --bg in the two CSS files.

const LIGHT_PAGE = '#fbfaf7';
const DARK_PAGE = '#121416';

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (parts) => '#' + parts.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
const mix = (a, b, share) => hex(rgb(a).map((n, i) => n + (rgb(b)[i] - n) * share)); // share of b in a

function luminance(colour) {
  const [r, g, b] = rgb(colour).map((n) => (n / 255 <= 0.03928 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// One theme's two shades: the tint is the page with a little of the accent in it, and the
// accent itself is moved toward black (or white) until text in it reads on that tint.
function shades(accent, page, share, toward) {
  const tint = mix(page, accent, share);
  let colour = accent;
  for (let step = 1; step <= 20 && (contrast(colour, tint) < 4.5 || contrast(colour, page) < 4.5); step++) colour = mix(accent, toward, step / 20);
  return `:root{--accent:${colour};--accent-tint:${tint}}`;
}

// The stylesheet served as /accent.css. theme is 'auto', 'light' or 'dark'; `look` is the site's
// look (src/looks.js), whose own page colour and tone then count.
export function accentCss(accent, theme, look = null) {
  if (look) {
    const dark = look.tone === 'dark';
    const css = shades(accent, look.page, dark ? 0.22 : 0.13, dark ? '#ffffff' : '#000000');
    const shown = css.match(/--accent:(#[0-9a-f]{6})/)[1];
    return `${css}:root{--button:${shown};--on-button:${contrast(shown, '#ffffff') >= contrast(shown, '#101010') ? '#ffffff' : '#101010'}}`;
  }
  const light = shades(accent, LIGHT_PAGE, 0.13, '#000000');
  const dark = shades(accent, DARK_PAGE, 0.22, '#ffffff');
  if (theme === 'light') return light;
  if (theme === 'dark') return dark;
  return `${light}@media (prefers-color-scheme:dark){${dark}}`;
}

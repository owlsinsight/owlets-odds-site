import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { accentCss, contrast } from '../src/theme.js';

const css = (name) => fs.readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
const variable = (sheet, name) => sheet.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`))[1];

test('an accent that is too pale or too dark is adjusted until text in it is readable', () => {
  const shades = (sheet) => sheet.match(/--accent:(#[0-9a-f]{6});--accent-tint:(#[0-9a-f]{6})/).slice(1);
  for (const accent of ['#ffee00', '#ffffff', '#000000', '#0c7a57', '#ff0066', '#7799ff', '#808080']) {
    const [light, lightTint] = shades(accentCss(accent, 'light'));
    const [dark, darkTint] = shades(accentCss(accent, 'dark'));
    assert.ok(contrast(light, '#fbfaf7') >= 4.5, `${accent} on the light page: ${light}`);
    assert.ok(contrast(light, lightTint) >= 4.5, `${accent} on the light tint: ${light} on ${lightTint}`);
    assert.ok(contrast(dark, '#121416') >= 4.5, `${accent} on the dark page: ${dark}`);
    assert.ok(contrast(dark, darkTint) >= 4.5, `${accent} on the dark tint: ${dark} on ${darkTint}`);
    assert.ok(contrast('#17191c', lightTint) >= 7 && contrast('#ecebe7', darkTint) >= 7, `${accent}: prices on the tint`);
  }
});

test('an accent that already reads well is kept as given', () => {
  assert.match(accentCss('#0a5c8a', 'light'), /--accent:#0a5c8a;/);
  assert.match(accentCss('#7fd1ff', 'dark'), /--accent:#7fd1ff;/);
});

test('auto theme carries both shades, the dark one behind the device setting', () => {
  const sheet = accentCss('#0a5c8a', 'auto');
  assert.match(sheet, /^:root\{--accent:#0a5c8a;--accent-tint:#[0-9a-f]{6}\}@media \(prefers-color-scheme:dark\)\{:root\{--accent:#[0-9a-f]{6};--accent-tint:#[0-9a-f]{6}\}\}$/);
});

test('the page colours the accent is measured against are the ones in the stylesheets', () => {
  assert.equal(variable(css('site.css'), 'bg'), '#fbfaf7');
  assert.equal(variable(css('dark.css'), 'bg'), '#121416');
});

test('both themes keep text, labels and the accent at AA contrast', () => {
  for (const sheet of [css('site.css'), css('dark.css')]) {
    const bg = variable(sheet, 'bg');
    for (const name of ['ink', 'muted', 'accent']) assert.ok(contrast(variable(sheet, name), bg) >= 4.5, `${name} on bg`);
    assert.ok(contrast(variable(sheet, 'muted'), variable(sheet, 'band')) >= 4.5, 'muted on band');
    assert.ok(contrast(variable(sheet, 'ink'), variable(sheet, 'accent-tint')) >= 4.5, 'ink on the best-price tint');
    assert.ok(contrast(variable(sheet, 'accent'), variable(sheet, 'accent-tint')) >= 4.5, 'the word "best" on the tint');
    assert.ok(contrast(variable(sheet, 'notice-ink'), variable(sheet, 'notice-bg')) >= 4.5, 'notice');
  }
});

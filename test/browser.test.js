// public/site.js in a pretend browser: only what the refresh needs, run with node:vm.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SCRIPT = fs.readFileSync(new URL('../public/site.js', import.meta.url), 'utf8');

// Runs the script; returns { refresh() (one 15-second timer tick), fetches, select(text) }.
function browser() {
  const element = () => ({ dataset: { at: '0', now: '0' }, hidden: false, textContent: '', contains: () => false, querySelectorAll: () => [], replaceChildren() {}, classList: { add() {} } });
  const board = element();
  const timers = [];
  let selection = '';
  const state = { fetches: 0 };
  const context = {
    document: { documentElement: element(), hidden: false, getElementById: (id) => (id === 'board' ? board : null), querySelector: () => null, addEventListener() {}, activeElement: null },
    getSelection: () => selection,
    fetch: async () => {
      state.fetches += 1;
      return { ok: false, status: 500 };
    },
    setInterval: (fn, ms) => timers.push({ fn, ms }),
    location: { href: 'http://odds.example/nba' },
    URL,
    Date,
    Number,
    String,
  };
  vm.runInNewContext(SCRIPT, context);
  const every15 = timers.find((t) => t.ms === 15000).fn;
  return {
    state,
    select: (text) => (selection = text),
    refresh: async () => {
      await every15();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test('the page refreshes every 15 seconds; with text selected it waits, but at most a minute', async () => {
  const page = browser();
  await page.refresh();
  assert.equal(page.state.fetches, 1);
  page.select('Denver Nuggets');
  for (let i = 0; i < 4; i++) await page.refresh();
  assert.equal(page.state.fetches, 1, 'four refreshes skipped: the selection is kept for a minute');
  await page.refresh();
  assert.equal(page.state.fetches, 2, 'the fifth refreshes anyway');
  for (let i = 0; i < 5; i++) await page.refresh();
  assert.equal(page.state.fetches, 3, 'then once a minute while the text stays selected');
  page.select('');
  await page.refresh();
  await page.refresh();
  assert.equal(page.state.fetches, 5, 'and every 15 seconds again once it is not');
});

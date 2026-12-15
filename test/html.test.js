import { test } from 'node:test';
import assert from 'node:assert/strict';
import { html, esc } from '../src/html.js';

test('every value put into a page is escaped', () => {
  const name = '<script>alert("x")</script>';
  assert.equal(String(html`<td>${name}</td>`), '<td>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</td>');
  assert.equal(String(html`<a title="${'" onmouseover="steal()'}">x</a>`), '<a title="&quot; onmouseover=&quot;steal()">x</a>');
  assert.equal(esc("O'Neal & Sons"), 'O&#39;Neal &amp; Sons');
});

test('only html`...` results go in as markup, also inside arrays', () => {
  const cell = html`<b>${'<i>'}</b>`;
  assert.equal(String(html`<p>${cell}</p>`), '<p><b>&lt;i&gt;</b></p>');
  assert.equal(String(html`<p>${[cell, '<u>', cell]}</p>`), '<p><b>&lt;i&gt;</b>&lt;u&gt;<b>&lt;i&gt;</b></p>');
  // a plain object pretending to be safe markup is still escaped
  assert.equal(String(html`<p>${{ text: '<b>', toString: () => '<b>' }}</p>`), '<p>&lt;b&gt;</p>');
});

test('nothing, false and null print nothing; numbers print', () => {
  assert.equal(String(html`a${null}b${undefined}c${false}d${0}e${-1.5}`), 'abcd0e-1.5');
});

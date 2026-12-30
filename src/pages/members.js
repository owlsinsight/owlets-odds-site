// The members pages: Log in, Account, and what a members-only page shows to someone who
// cannot open it yet. Only drawn when sign-ups are on (src/members.js).

import { html } from '../html.js';
import { SPORTS } from '../config.js';
import { PROVIDERS, money } from '../members.js';
import { layout, heading } from './layout.js';

const what = (site) => (site.members.payments ? `Members pay ${money(site.members.payments.cents)} a month` : 'Members log in for free');

export function loginPage(site, { next, note }) {
  const back = encodeURIComponent(next);
  const main = html`<div class="head"><h1>Log in</h1></div>
${note ? html`<p class="notice" role="alert">${note}</p>` : ''}
<p class="intro">${what(site)} and see the player props.</p>
<ul class="members-buttons">
${site.members.providers.map((key) => html`<li><a class="button via-${key}" href="/auth/${key}?next=${back}">Log in with ${PROVIDERS[key].label}</a></li>`)}
</ul>
<p class="note">Logging in keeps a cookie in your browser for 30 days. ${site.members.payments ? 'Payments are handled by Stripe.' : ''}</p>`;
  return layout(site, { title: 'Log in', description: 'Log in.', path: null, sport: null, view: 'odds', main, noindex: true });
}

export function accountPage(site, { login, paid, joined, note }) {
  const payments = site.members.payments;
  const via = PROVIDERS[login.provider]?.label ?? 'your account';
  const first = site.config.sports[0];
  const props = site.config.props ? html`<p><a href="/${first}/props">See the player props</a></p>` : '';
  let membership;
  if (!payments) membership = html`<p>You are a member.</p>${props}`;
  else if (paid?.paid) {
    membership = html`${joined ? html`<p class="notice" role="status">Thanks, your membership is active.</p>` : ''}
<p>Your membership is active.</p>
${props}
<form method="post" action="/members/manage"><button class="button" type="submit">Change or cancel your membership</button></form>`;
  } else if (paid?.failed) {
    // No Join while Stripe cannot say whether they have paid: never a second membership.
    membership = html`<p class="notice" role="status">We could not check your membership just now. If you have paid, reload in a minute.</p>`;
  } else {
    membership = html`<p>A membership is ${money(payments.cents)} a month. Members see the player props. Cancel any time.</p>
<form method="post" action="/members/join"><button class="button" type="submit">Join for ${money(payments.cents)} a month</button></form>
${payments.test ? html`<p class="note">This site takes test payments only: no real money moves.</p>` : ''}`;
  }
  const main = html`<div class="head"><h1>Your account</h1></div>
${note ? html`<p class="notice" role="alert">${note}</p>` : ''}
<p class="intro">Logged in as <strong>${login.name}</strong> with ${via}.</p>
${membership}
<form method="post" action="/logout" class="members-logout"><button class="link-button" type="submit">Log out</button></form>`;
  return layout(site, { title: 'Your account', description: 'Your account.', path: null, sport: null, view: 'odds', main, noindex: true });
}

// What a members-only page shows to a visitor who cannot open it yet.
export function membersOnlyPage(site, sport, path) {
  const viewer = site.viewer;
  const label = SPORTS[sport].label;
  let ask;
  if (viewer.kind === 'out') ask = html`<p class="intro">${what(site)} and see the player props.</p>
<p><a class="button" href="/login?next=${encodeURIComponent(path)}">Log in to see them</a></p>`;
  else if (viewer.failed) ask = html`<p class="notice" role="status">We could not check your membership just now. If you have paid, reload in a minute.</p>`;
  else
    ask = html`<p class="intro">Members pay ${money(site.members.payments.cents)} a month and see the player props.</p>
<form method="post" action="/members/join"><button class="button" type="submit">Join for ${money(site.members.payments.cents)} a month</button></form>`;
  const main = html`${heading(site, sport, 'props', `${label} player props`)}
<p class="empty">The player props are for members.</p>
${ask}`;
  return layout(site, { title: `${label} player props`, description: `${label} player props, for members.`, path: null, back: path, sport, view: 'props', main, noindex: true });
}

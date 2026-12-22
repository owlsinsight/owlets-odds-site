// The frame around every page: <head>, the sport switcher, the footer.

import { html } from '../html.js';
import { SPORTS } from '../config.js';

// page: { title, description, path, sport, view, main }
//   path   the page's own address (for the canonical link)
//   sport  the sport this page belongs to, or null
//   view   'odds' or 'props': which of the two boards is showing
//   noindex  true for pages no search engine should list (the members pages)
export function layout(site, page) {
  const { config, asset } = site;
  const dark = config.theme === 'dark' ? html`<link rel="stylesheet" href="${asset('/dark.css')}">` : config.theme === 'auto' ? html`<link rel="stylesheet" href="${asset('/dark.css')}" media="(prefers-color-scheme: dark)">` : '';
  const scheme = config.theme === 'auto' ? 'light dark' : config.theme;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title} · ${config.siteName}</title>
<meta name="description" content="${page.description}">
<meta name="color-scheme" content="${scheme}">
${page.noindex ? html`<meta name="robots" content="noindex">` : ''}
${config.siteUrl && page.path ? html`<link rel="canonical" href="${config.siteUrl}${page.path}">` : ''}
<link rel="preload" href="/fonts/figtree-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/dmmono-400-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset('/site.css')}">
${dark}
${config.accent ? html`<link rel="stylesheet" href="${asset('/accent.css')}">` : ''}
<link rel="icon" href="${asset('/favicon.svg')}" type="image/svg+xml">
<script src="${asset('/site.js')}" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<div class="wrap">
<a class="name" href="/" translate="no">${config.siteName}</a>
<nav aria-label="Sports">
<ul>
${config.sports.map((key) => html`<li><a href="/${key}${page.view === 'props' ? '/props' : ''}"${key === page.sport ? html` aria-current="page"` : ''}>${SPORTS[key].label}</a></li>`)}
</ul>
</nav>
${account(site, page)}
</div>
</header>
<main id="main" class="wrap">
${page.main}
</main>
<footer class="wrap">
${config.footerNote ? html`<p>${config.footerNote}</p>` : ''}
<p>21+. Odds are shown for information. Nothing on this site places a bet.</p>
<p>Odds data by <a href="https://owlsinsight.com" rel="noopener">Owls Insight</a></p>
</footer>
</body>
</html>
`;
}

// Log in or Account, at the end of the header, while sign-ups are on (src/members.js).
function account(site, page) {
  const viewer = site.viewer;
  if (!site.members?.on || !viewer || viewer.kind === 'off') return '';
  if (viewer.kind === 'out') return html`<a class="account" href="/login?next=${encodeURIComponent(page.back ?? page.path ?? '/')}">Log in</a>`;
  return html`<a class="account" href="/account">Account</a>`;
}

// The page title row: the heading and the switch between the two boards of a sport.
export function heading(site, sport, view, title) {
  return html`<div class="head">
<h1>${title}</h1>
<nav aria-label="${SPORTS[sport].label} boards">
<a href="/${sport}"${view === 'odds' ? html` aria-current="page"` : ''}>Odds</a>
${site.config.props && !site.cache[sport].props.refused ? html`<a href="/${sport}/props"${view === 'props' ? html` aria-current="page"` : ''}>Player props</a>` : ''}
</nav>
</div>`;
}

export function notFound(site) {
  const main = html`<div class="head"><h1>Page not found</h1></div>
<p>There is nothing at this address. A game leaves the site once it is over.</p>
<p><a href="/">Go to the odds board</a></p>`;
  return layout(site, { title: 'Page not found', description: 'Page not found.', path: null, sport: null, view: 'odds', main });
}

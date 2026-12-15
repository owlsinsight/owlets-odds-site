// The one script. The site works without it; with it, the page keeps itself current:
//   - the board is fetched again every 15 seconds and swapped in, keeping scroll and focus
//   - "Updated 12 s ago" counts up
//   - the player filter on the props board works as you type
// It only ever asks this site for the HTML of the page it is on.

(() => {
  const board = document.getElementById('board');
  if (!board) return;
  document.documentElement.classList.add('js');

  const REFRESH_MS = 15000;
  const HOLD_MOST = 4; // refreshes skipped in a row while text is selected (a minute), then it refreshes anyway
  const offline = document.getElementById('offline');
  const filter = document.querySelector('.filters input[name="q"]');
  let skew = Date.now() - Number(board.dataset.now); // this device's clock minus the site's
  let failures = 0;
  let held = 0;

  function tick() {
    const at = Number(board.dataset.at);
    const updated = document.getElementById('updated');
    if (at && updated) {
      const seconds = Math.max(0, Math.round((Date.now() - skew - at) / 1000));
      updated.textContent = seconds < 100 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`;
    }
    // Three refreshes in a row failed: say so rather than leave old prices looking current.
    if (offline) offline.hidden = failures < 3;
  }

  async function refresh() {
    if (document.hidden) return; // not while the tab is away
    // Not while text is selected (a refresh would drop the selection), but not for long either:
    // after a minute the prices matter more.
    if (String(getSelection()) && held < HOLD_MOST) {
      held += 1;
      return;
    }
    held = 0;
    const url = new URL(location.href);
    url.searchParams.set('fragment', '1');
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(String(response.status));
      const next = new DOMParser().parseFromString(await response.text(), 'text/html').getElementById('board');
      if (!next) throw new Error('no board');
      swap(next);
      failures = 0;
    } catch {
      failures += 1;
    }
    tick();
  }

  function swap(next) {
    // Remember what the visitor is looking at...
    const links = () => [...board.querySelectorAll('a[href], [tabindex]')];
    const focused = board.contains(document.activeElement) ? document.activeElement : null;
    const focusAt = focused ? { id: focused.id, index: links().indexOf(focused) } : null;
    const sideways = [...board.querySelectorAll('.scroll')].map((el) => el.scrollLeft);
    const anchor = [...board.querySelectorAll('[id]')].find((el) => el.getBoundingClientRect().top >= 0);
    const anchorTop = anchor ? anchor.getBoundingClientRect().top : 0;

    board.replaceChildren(...next.childNodes);
    board.dataset.at = next.dataset.at;
    board.dataset.now = next.dataset.now;
    skew = Date.now() - Number(next.dataset.now);

    // ...and put them back where they were.
    board.querySelectorAll('.scroll').forEach((el, i) => (el.scrollLeft = sideways[i] || 0));
    applyFilter();
    const same = anchor && anchor.id ? document.getElementById(anchor.id) : null;
    if (same) window.scrollBy(0, same.getBoundingClientRect().top - anchorTop);
    if (focusAt) {
      const target = (focusAt.id && document.getElementById(focusAt.id)) || links()[focusAt.index];
      if (target) target.focus({ preventScroll: true });
    }
  }

  // The same folding the server uses, so "Lekkerimaki" finds "Lekkerimäki".
  const fold = (text) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  function applyFilter() {
    if (!filter) return;
    const wanted = fold(filter.value);
    let shown = 0;
    for (const section of board.querySelectorAll('.category')) {
      let inSection = 0;
      for (const row of section.querySelectorAll('tbody[data-player]')) {
        row.hidden = !row.dataset.player.includes(wanted);
        if (!row.hidden) inSection += 1;
      }
      section.hidden = inSection === 0;
      shown += inSection;
    }
    const none = document.getElementById('nomatch');
    if (none) none.hidden = shown > 0 || !board.querySelector('.category');
  }

  if (filter) filter.addEventListener('input', applyFilter);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  setInterval(tick, 1000);
  setInterval(refresh, REFRESH_MS);
  applyFilter();
  tick();
})();

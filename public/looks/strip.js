// On a look's home page: the strip of prices under the name keeps up with the board. Every refresh
// of the board (site.js) brings the new strip along, hidden, and this puts it in its place.

(() => {
  const board = document.getElementById('board');
  const strip = document.getElementById('strip');
  if (!board || !strip) return;

  new MutationObserver(() => {
    const next = document.getElementById('strip-next');
    if (!next) return;
    if (next.innerHTML !== strip.innerHTML) {
      const at = [...strip.querySelectorAll('a')].indexOf(document.activeElement); // keep the keyboard where it is
      strip.replaceChildren(...next.childNodes);
      if (at >= 0) strip.querySelectorAll('a')[at]?.focus({ preventScroll: true });
    }
    next.remove();
  }).observe(board, { childList: true });
})();

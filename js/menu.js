/* v100 — phones: the side menu on the right (closed by default) with Screener, Stress test, Compare and the light / dark
   switch; plus the home headline sized so its longer line fills 90% of the screen width. */
(function () {
  const $ = (s) => document.querySelector(s);
  const btn = $('#menuBtn'), menu = $('#sideMenu'), scrim = $('#sideScrim'), close = $('#sideClose'), theme = $('#sideTheme');
  if (!btn || !menu) return;
  let lastFocus = null;
  function open() {
    lastFocus = document.activeElement;
    scrim.hidden = false; menu.removeAttribute('inert'); menu.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => document.body.classList.add('side-open'));
    btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-label', 'Close menu');
    syncTheme(); mark();
    setTimeout(() => { const a = menu.querySelector('.sm-links a'); if (a) a.focus({ preventScroll: true }); }, 60);
  }
  function shut(restore) {
    if (!document.body.classList.contains('side-open')) return;
    document.body.classList.remove('side-open');
    menu.setAttribute('inert', ''); menu.setAttribute('aria-hidden', 'true');
    btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-label', 'Open menu');
    setTimeout(() => { if (!document.body.classList.contains('side-open')) scrim.hidden = true; }, 260);
    if (restore && lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }
  btn.addEventListener('click', () => (document.body.classList.contains('side-open') ? shut(true) : open()));
  close.addEventListener('click', () => shut(true));
  scrim.addEventListener('click', () => shut(true));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') shut(true); });
  menu.querySelectorAll('.sm-links a').forEach((a) => a.addEventListener('click', () => shut(false)));
  window.addEventListener('hashchange', () => { shut(false); mark(); });
  // closes by itself if the screen gets wider than a phone (rotation, resized window)
  const mq = window.matchMedia('(max-width: 640px)');
  (mq.addEventListener ? mq.addEventListener('change', () => { if (!mq.matches) shut(false); fit(); }) : mq.addListener(() => { if (!mq.matches) shut(false); fit(); }));

  // the light / dark switch reuses the top bar's own button, so the saved choice and the animation stay the same
  const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark';
  function syncTheme() { theme.setAttribute('aria-checked', isDark() ? 'true' : 'false'); }
  theme.addEventListener('click', () => { const b = $('#themeBtn'); if (b) b.click(); setTimeout(syncTheme, 30); });
  window.addEventListener('plutus:theme', syncTheme);
  syncTheme();

  function mark() {
    const v = (location.hash.match(/^#\/(screen|stress|compare)/) || [])[1] || '';
    menu.querySelectorAll('.sm-links a').forEach((a) => { const on = a.dataset.v === v; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  }
  mark();

  // home headline on phones: two lines, the longer one exactly 90% of the screen width (works with whatever font the phone uses)
  const h = $('.hero-head');
  function fit() {
    if (!h) return;
    if (!mq.matches) { h.style.fontSize = ''; return; }
    h.style.fontSize = '100px';
    const em = h.querySelector('em');
    // measure each line on its own
    const measure = (node) => { const s = document.createElement('span'); s.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:inherit;letter-spacing:inherit'; s.textContent = node.textContent.trim(); h.appendChild(s); const w = s.getBoundingClientRect().width; s.remove(); return w; };
    const w1 = measure(h.firstChild), w2 = em ? measure(em) : 0;
    const longest = Math.max(w1, w2) || 1;
    h.style.fontSize = (100 * (window.innerWidth * 0.9) / longest).toFixed(2) + 'px';
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  fit(); window.addEventListener('resize', fit);
})();

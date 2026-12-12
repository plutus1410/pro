/* ============================================================
   PLUTUS — v109: anonymous visitor tracking (no sign-in)
   ------------------------------------------------------------
   The first time a browser opens PLUTUS it makes up a random visitor ID and keeps it (localStorage). Page views and a
   few actions go to the Worker (POST /t) in small batches, with that ID:
     visit       a new visit (once per browser tab session)
     home · stock (which company) · screen · stress · compare (which companies)   — page views
     screen_run (the query) · stress_run (how many holdings — not which or how much) ·
     ask_voice / ask_text (on which page — not what was asked)                      — actions
   The Worker adds the country, city and device type from the connection. No name, email or IP address is kept.
   Other files report actions with window.PlutusTrack(type, detail). The dashboard is admin.html.
   ============================================================ */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const W = String(CFG.WORKER_URL || '').replace(/\/+$/, '');
  if (!W || /admin\.html$/.test(location.pathname)) { window.PlutusTrack = function () {}; return; }   // the dashboard itself isn't counted
  const get = (s, k) => { try { return s.getItem(k); } catch (e) { return null; } };
  const put = (s, k, v) => { try { s.setItem(k, v); } catch (e) { /* private mode: counted as a new visitor each time */ } };
  let vid = get(localStorage, 'plutus.vid');
  if (!/^[a-z0-9]{16,40}$/.test(vid || '')) {
    const b = new Uint8Array(12); crypto.getRandomValues(b);
    vid = Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 24).padEnd(16, '0');
    put(localStorage, 'plutus.vid', vid);
  }

  const queue = []; let timer = null;
  function track(type, detail) {
    queue.push({ type, detail: String(detail || '').slice(0, 300), page: (location.hash || '#/').slice(0, 120), ts: Date.now() });
    if (queue.length >= 10) flush(); else if (!timer) timer = setTimeout(flush, 4000);
  }
  function flush(keepalive) {
    clearTimeout(timer); timer = null;
    if (!queue.length) return;
    const events = queue.splice(0, 25);
    fetch(W + '/t', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vid, events }), keepalive: !!keepalive }).catch(() => {});
  }
  let last = '';
  function pageView() {
    const h = location.hash || '#/';
    let type = 'home', detail = '', m;
    if ((m = /^#\/s\/([^/?]+)/.exec(h))) { type = 'stock'; detail = decodeURIComponent(m[1]).toUpperCase(); }
    else if (/^#\/screen/.test(h)) type = 'screen';
    else if (/^#\/stress/.test(h)) type = 'stress';
    else if ((m = /^#\/compare\/?(.*)$/.exec(h))) { type = 'compare'; detail = decodeURIComponent(m[1] || '').split(/[,/]/).filter(Boolean).slice(0, 6).join(', ').toUpperCase(); }
    const k = type + '|' + detail; if (k === last) return; last = k;
    track(type, detail);
  }
  window.PlutusTrack = track;
  if (!get(sessionStorage, 'plutus.visit')) { put(sessionStorage, 'plutus.visit', '1'); track('visit', document.referrer ? (() => { try { return new URL(document.referrer).hostname; } catch (e) { return ''; } })() : ''); }
  pageView();
  window.addEventListener('hashchange', pageView);
  window.addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });
})();

/* ============================================================
   PLUTUS — v108: Google sign-in and visitor tracking
   ------------------------------------------------------------
   • Every visitor signs in with Google before using the site, when the Worker has sign-in switched on (GET /caps says
     auth.required). The Google button comes from Google Identity Services; the Worker checks the Google token and
     answers with a 30-day PLUTUS session, kept in this browser (localStorage).
   • Every call to the Worker carries the session ("Authorization: Bearer …"): window.fetch is wrapped once, here, so no
     other file needs to know. If the Worker answers 401 sign_in_required, the sign-in screen comes back.
   • What is recorded (POST /t, in small batches): page views (home, a company page, Screener, Stress test, Compare) and
     actions (a screen run and its query, a stress test run and how many holdings — not which or how much, Ask Plutus by
     voice or typing and on which page — not what was asked). The Worker adds country, city and device.
   • The account button (top bar; the side menu on phones) has Sign out, Delete my data and, for admins, the dashboard.
   • If the Worker can't be reached, the site opens anyway (nothing is recorded) rather than locking everyone out.
   ============================================================ */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const W = String(CFG.WORKER_URL || '').replace(/\/+$/, '');
  const KEY = 'plutus.session.v1', REQ = 'plutus.auth.req', GIS = 'https://accounts.google.com/gsi/client';
  const root = document.documentElement;
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }, del: (k) => { try { localStorage.removeItem(k); } catch (e) { /* ok */ } } };

  let session = null;            // { token, exp, user: { name, email, picture, admin } }
  let required = store.get(REQ) === '1';
  let clientId = store.get('plutus.auth.cid') || '';
  function loadSession() { try { const s = JSON.parse(store.get(KEY) || 'null'); session = s && s.token && s.exp * 1000 > Date.now() ? s : null; } catch (e) { session = null; } if (!session) store.del(KEY); return session; }
  loadSession();

  /* ---------------------------------------------------------------- every Worker call carries the session */
  const realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input && input.url;
    if (!W || !url || url.indexOf(W) !== 0 || !session) return realFetch(input, init).then(watch(url));
    init = Object.assign({}, init || {});
    const h = new Headers(init.headers || (typeof input !== 'string' && input.headers) || {});
    if (!h.has('Authorization')) h.set('Authorization', 'Bearer ' + session.token);
    init.headers = h;
    return realFetch(input, init).then(watch(url));
  };
  function watch(url) {
    return (res) => {
      if (res && res.status === 401 && url && W && url.indexOf(W) === 0 && !/\/auth\/google$/.test(url)) {
        res.clone().json().then((j) => { if (j && j.error === 'sign_in_required') { required = true; store.set(REQ, '1'); signOut(true, 'Please sign in again to keep using Plutus.'); } }).catch(() => {});
      }
      return res;
    };
  }

  /* ---------------------------------------------------------------- the sign-in screen */
  let gate = null, gisLoading = null, rendered = false;
  function buildGate() {
    if (gate) return gate;
    gate = document.createElement('div');
    gate.id = 'authGate'; gate.className = 'auth-gate'; gate.setAttribute('role', 'dialog'); gate.setAttribute('aria-modal', 'true'); gate.setAttribute('aria-labelledby', 'authH');
    gate.innerHTML = `
      <div class="ag-card">
        <svg class="ag-logo pl-coin" viewBox="0 0 100 100" aria-hidden="true"><circle class="pl-dbg" cx="50" cy="50" r="46"/><path class="pl-d1" d="M16 67A34 34 0 0 1 84 67Z"/><path class="pl-d2" d="M38 67A23 23 0 0 1 84 67Z"/><path class="pl-d3" d="M60 67A12 12 0 0 1 84 67Z"/></svg>
        <p class="ag-brand">Plutus</p>
        <h1 id="authH">Sign in to continue</h1>
        <p class="ag-sub">Company research, the stock screener, the portfolio stress test and Ask Plutus — free, with your Google account.</p>
        <div class="ag-btn" id="agBtn" aria-live="polite"><span class="ag-wait">Loading Google sign-in…</span></div>
        <p class="ag-err hidden" id="agErr" role="alert"></p>
        <details class="ag-priv"><summary>What Plutus records</summary>
          <p>Your name, email address and Google profile photo; your approximate location (city and country, from your connection) and device type; and what you use on Plutus: the pages and companies you open, the screens you run, how many holdings you stress-test (not which ones or their value) and when you use Ask Plutus (not what you ask). It is used only to understand how Plutus is used. It is not sold or shared. You can delete all of it at any time from your account menu.</p>
        </details>
        <p class="ag-foot">Educational tool, not investment advice.</p>
      </div>`;
    document.body.appendChild(gate);
    return gate;
  }
  function lock(msg) {
    root.classList.add('auth-locked');
    buildGate().classList.remove('hidden');
    if (msg) showErr(msg, true);
    renderButton();
  }
  function unlock() {
    root.classList.remove('auth-locked');
    if (gate) gate.classList.add('hidden');
  }
  function showErr(msg, soft) { const e = $('#agErr'); if (!e) return; e.textContent = msg || ''; e.classList.toggle('hidden', !msg); e.classList.toggle('soft', !!soft); }
  function loadGis() {
    if (window.google && google.accounts && google.accounts.id) return Promise.resolve();
    if (gisLoading) return gisLoading;
    gisLoading = new Promise((ok, no) => {
      const s = document.createElement('script'); s.src = GIS; s.async = true; s.defer = true;
      s.onload = () => (window.google && google.accounts && google.accounts.id ? ok() : no(new Error('gis')));
      s.onerror = () => no(new Error('gis'));
      document.head.appendChild(s);
      setTimeout(() => no(new Error('timeout')), 12000);
    }).catch((e) => { gisLoading = null; throw e; });
    return gisLoading;
  }
  async function renderButton() {
    if (!clientId) return;
    const box = $('#agBtn'); if (!box) return;
    try { await loadGis(); } catch (e) {
      box.innerHTML = '<span class="ag-wait">Google sign-in couldn’t load.</span>';
      showErr('Google sign-in is blocked in this browser (an ad or tracker blocker can do this). Allow accounts.google.com, or try another browser.');
      return;
    }
    google.accounts.id.initialize({ client_id: clientId, callback: onCredential, auto_select: true, cancel_on_tap_outside: false, itp_support: true, use_fedcm_for_prompt: true, context: 'signin' });
    if (!rendered || !box.querySelector('iframe, div[role="button"]')) {
      box.innerHTML = '';
      const w = Math.min(320, Math.max(220, box.clientWidth || 300));
      google.accounts.id.renderButton(box, { type: 'standard', theme: root.getAttribute('data-theme') === 'dark' ? 'filled_black' : 'outline', size: 'large', text: 'continue_with', shape: 'pill', logo_alignment: 'left', width: w });
      rendered = true;
    }
    try { google.accounts.id.prompt(); } catch (e) { /* One Tap is optional */ }
  }
  async function onCredential(resp) {
    showErr('');
    const box = $('#agBtn'); if (box) box.classList.add('busy');
    try {
      const r = await realFetch(W + '/auth/google', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: resp && resp.credential, page: location.hash || '#/' }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.session) throw new Error(j.error === 'bad_credential' ? 'Google sign-in could not be checked. Please try again.' : 'Sign-in failed. Please try again in a moment.');
      session = { token: j.session, exp: Math.floor(Date.now() / 1000) + (j.days || 30) * 86400, user: j.user || {} };
      store.set(KEY, JSON.stringify(session));
      unlock(); paintAccount();
      track('visit', 'signed in'); lastPage = ''; pageView();
      try { window.dispatchEvent(new CustomEvent('plutus:signedin', { detail: session.user })); } catch (e) { /* old browser */ }
    } catch (e) { showErr(e.message || 'Sign-in failed.'); }
    finally { if (box) box.classList.remove('busy'); }
  }
  async function signOut(silent, msg) {
    if (session && !silent) { track('sign_out', ''); await flush(true); }
    session = null; store.del(KEY);
    try { if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect(); } catch (e) { /* ok */ }
    paintAccount();
    if (required) lock(msg); else unlock();
  }

  /* ---------------------------------------------------------------- is sign-in on? (the Worker decides) */
  async function check() {
    if (!W) { unlock(); return; }
    let caps = null;
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 6000);
      const r = await realFetch(W + '/caps', { signal: ctl.signal, cache: 'no-store' }); clearTimeout(t);
      caps = r.ok ? await r.json() : null;
    } catch (e) { caps = null; }
    if (!caps) { unlock(); return; }                                   // Worker unreachable: open the site, record nothing
    const a = caps.auth || { required: false };
    required = !!a.required; store.set(REQ, required ? '1' : '0');
    if (a.client_id) { clientId = a.client_id; store.set('plutus.auth.cid', clientId); }
    if (!required) { unlock(); paintAccount(); return; }
    if (session) { unlock(); paintAccount(); if (!sessionStorage.getItem('plutus.visit')) { try { sessionStorage.setItem('plutus.visit', '1'); } catch (e) { /* ok */ } track('visit', ''); } pageView(); return; }
    lock();
  }

  /* ---------------------------------------------------------------- the account button and menu */
  function avatar(u, cls) {
    const first = esc(((u && (u.name || u.email)) || '?').trim().charAt(0).toUpperCase());
    return u && u.picture ? `<img class="${cls}" src="${esc(u.picture)}" alt="" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'${cls} ini',textContent:'${first}'}))">` : `<span class="${cls} ini">${first}</span>`;
  }
  function menuHTML(u) {
    return `<div class="am-who">${avatar(u, 'am-pic')}<span><b>${esc(u.name || 'Signed in')}</b><small>${esc(u.email || '')}</small></span></div>
      ${u.admin ? '<a class="am-i" role="menuitem" href="admin.html">Visitor dashboard</a>' : ''}
      <button type="button" class="am-i" role="menuitem" data-acct="out">Sign out</button>
      <button type="button" class="am-i am-del" role="menuitem" data-acct="del">Delete my data</button>`;
  }
  function paintAccount() {
    const wrap = $('#acctWrap'), btn = $('#acctBtn'), menu = $('#acctMenu'), side = $('#smAcct');
    const u = session && session.user;
    if (wrap) wrap.classList.toggle('hidden', !u);
    if (side) side.classList.toggle('hidden', !u);
    if (!u) { if (menu) menu.classList.add('hidden'); return; }
    if (btn) { btn.innerHTML = avatar(u, 'acct-pic'); btn.setAttribute('aria-label', `Your account: ${u.name || u.email}`); btn.title = u.email || ''; }
    if (menu) menu.innerHTML = menuHTML(u);
    if (side) side.innerHTML = menuHTML(u);
  }
  let delArmed = 0;
  async function onAcct(e) {
    const b = e.target.closest('[data-acct]'); if (!b) return;
    if (b.dataset.acct === 'out') { closeMenu(); signOut(false); return; }
    if (b.dataset.acct === 'del') {
      if (Date.now() - delArmed > 5000) { delArmed = Date.now(); b.textContent = 'Tap again to delete everything'; b.classList.add('armed'); setTimeout(() => { if (b.isConnected) { b.textContent = 'Delete my data'; b.classList.remove('armed'); } }, 5000); return; }
      delArmed = 0; b.textContent = 'Deleting…'; b.disabled = true;
      try { const r = await window.fetch(W + '/auth/delete', { method: 'POST' }); if (!r.ok) throw new Error(); queue.length = 0; closeMenu(); await signOut(true, 'Your Plutus data has been deleted. Sign in again any time.'); }
      catch (x) { b.textContent = 'Couldn’t delete — try again'; b.disabled = false; }
    }
  }
  function closeMenu() { const m = $('#acctMenu'), b = $('#acctBtn'); if (m) m.classList.add('hidden'); if (b) b.setAttribute('aria-expanded', 'false'); }
  function wireAccount() {
    const btn = $('#acctBtn'), menu = $('#acctMenu'), side = $('#smAcct');
    if (btn && menu) {
      btn.addEventListener('click', (e) => { e.stopPropagation(); const open = menu.classList.toggle('hidden') === false; btn.setAttribute('aria-expanded', String(open)); });
      menu.addEventListener('click', onAcct);
      document.addEventListener('click', (e) => { if (!menu.classList.contains('hidden') && !e.target.closest('#acctWrap')) closeMenu(); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
    }
    if (side) side.addEventListener('click', onAcct);
  }

  /* ---------------------------------------------------------------- what is used: page views and actions */
  const queue = []; let timer = null;
  function track(type, detail) {
    if (!session || !W) return;
    queue.push({ type, detail: String(detail || '').slice(0, 300), page: (location.hash || '#/').slice(0, 120), ts: Date.now() });
    if (queue.length >= 10) flush(); else if (!timer) timer = setTimeout(flush, 4000);
  }
  function flush(keepalive) {
    clearTimeout(timer); timer = null;
    if (!queue.length || !session) return Promise.resolve();
    const events = queue.splice(0, 25);
    return window.fetch(W + '/t', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }), keepalive: !!keepalive }).catch(() => {});
  }
  let lastPage = '';
  function pageView() {
    if (/admin\.html$/.test(location.pathname)) return;              // the dashboard itself isn't counted
    const h = location.hash || '#/';
    let type = 'home', detail = '', m;
    if ((m = /^#\/s\/([^/?]+)/.exec(h))) { type = 'stock'; detail = decodeURIComponent(m[1]).toUpperCase(); }
    else if (/^#\/screen/.test(h)) type = 'screen';
    else if (/^#\/stress/.test(h)) type = 'stress';
    else if ((m = /^#\/compare\/?(.*)$/.exec(h))) { type = 'compare'; detail = decodeURIComponent(m[1] || '').split(/[,/]/).filter(Boolean).slice(0, 6).join(', ').toUpperCase(); }
    const k = type + '|' + detail; if (k === lastPage) return; lastPage = k;
    track(type, detail);
  }
  window.addEventListener('hashchange', pageView);
  window.addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });
  window.PlutusTrack = track;
  window.PlutusAuth = { user: () => (session && session.user) || null, signOut: () => signOut(false), required: () => required };

  /* ---------------------------------------------------------------- start */
  function start() { wireAccount(); paintAccount(); if (required && !session) lock(); check(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  // the theme can change while the sign-in screen is open: redraw Google's button to match
  new MutationObserver(() => { if (gate && !gate.classList.contains('hidden') && rendered) { rendered = false; renderButton(); } }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
})();

/* ============================================================
   PLUTUS — v108: visitor dashboard (admin.html)
   Reads GET /admin/stats from the Worker with the admin key (the Worker's ADMIN_KEY secret; asked for once and kept in
   this browser) and shows: totals, daily visitors, where they are, what they use, the most opened companies and
   screens, every visitor (by random ID — no names) and the latest activity.
   ============================================================ */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const W = String(CFG.WORKER_URL || '').replace(/\/+$/, '');
  const $ = (s, r) => (r || document).querySelector(s), $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n || 0).toLocaleString('en-IN');
  const root = document.documentElement;
  let days = 30, data = null, charts = [], filter = '';
  const KEY = 'plutus.adminkey';
  const getKey = () => { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } };
  const setKey = (k) => { try { if (k) localStorage.setItem(KEY, k); else localStorage.removeItem(KEY); } catch (e) { /* ok */ } $('#admForget').classList.toggle('hidden', !k); };
  const short = (vid) => 'Visitor ' + String(vid || '').slice(0, 6);
  const regionName = (() => { try { const d = new Intl.DisplayNames(['en'], { type: 'region' }); return (c) => { try { return c && c !== '?' ? d.of(c) : 'Unknown'; } catch (e) { return c; } }; } catch (e) { return (c) => c; } })();
  const flag = (c) => (/^[A-Z]{2}$/.test(c || '') ? String.fromCodePoint(...[...c].map((x) => 0x1f1a5 + x.charCodeAt(0))) : '🌐');
  const IST = { timeZone: 'Asia/Kolkata' };
  const when = (ts) => { if (!ts) return '—'; const d = new Date(ts); return d.toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + d.toLocaleTimeString('en-IN', { ...IST, hour: 'numeric', minute: '2-digit' }); };
  const ago = (ts) => { if (!ts) return '—'; const s = (Date.now() - ts) / 1000; if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`; return when(ts).split(',')[0]; };
  const WHAT = { visit: 'New visit', home: 'Home page', stock: 'Opened a company', screen: 'Screener', stress: 'Stress test page', compare: 'Compare', screen_run: 'Ran a screen', stress_run: 'Ran a stress test', ask_voice: 'Ask Plutus (voice)', ask_text: 'Ask Plutus (typed)', };
  const what = (t) => WHAT[t] || t;
  const where = (city, c) => [city && city !== '?' ? city : '', c && c !== '?' ? regionName(c) : ''].filter(Boolean).join(', ') || 'Unknown';

  function msg(html) { $('#adm').innerHTML = `<p class="adm-msg">${html}</p>`; }
  function askKey(note) {
    $('#adm').innerHTML = `<form class="adm-key" id="admKeyForm"><h2>Visitor dashboard</h2><p>Enter the admin key — the <code>ADMIN_KEY</code> secret you set on the Worker. It is kept in this browser until you press Lock.</p>
      <input type="password" id="admKey" autocomplete="current-password" placeholder="Admin key" aria-label="Admin key" required>
      <button type="submit" class="adm-btn adm-go">Open dashboard</button>${note ? `<p class="adm-bad" role="alert">${note}</p>` : ''}</form>`;
    $('#admKeyForm').addEventListener('submit', (e) => { e.preventDefault(); const k = $('#admKey').value.trim(); if (k) { setKey(k); load(); } });
    $('#admKey').focus();
  }
  async function load() {
    if (!W) { msg('The Worker address is missing in js/config.js.'); return; }
    const key = getKey();
    if (!key) { askKey(); return; }
    if (!data) msg('Loading…');
    $('#admRefresh').disabled = true;
    try {
      const r = await fetch(`${W}/admin/stats?days=${days}`, { cache: 'no-store', headers: { 'X-Admin-Key': key } });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { setKey(''); data = null; askKey('That key didn’t work. Check the <code>ADMIN_KEY</code> secret in Cloudflare.'); return; }
      if (j.error === 'no_admin_key') { msg('Set an <code>ADMIN_KEY</code> secret on the Worker first (a long random string), then reload.'); return; }
      if (j.error === 'no_database') { msg('No visitor database is connected yet. In Cloudflare, add a D1 database binding named <code>DB</code> to the Worker.'); return; }
      if (!r.ok) { msg(`Couldn't load the numbers (${esc(j.error || r.status)}). Try Refresh.`); return; }
      data = j; render();
    } catch (e) { msg('Couldn’t reach the Worker. Check your connection and try Refresh.'); }
    finally { $('#admRefresh').disabled = false; }
  }

  function tile(label, value, sub) { return `<div class="adm-t"><span>${label}</span><b>${value}</b>${sub ? `<em>${sub}</em>` : ''}</div>`; }
  function bars(rows, label, val, max) {
    if (!rows.length) return '<p class="adm-empty">Nothing yet.</p>';
    const top = Math.max(...rows.map(val), 1);
    return `<ul class="adm-bars">${rows.slice(0, max || 12).map((r) => `<li><span title="${esc(label(r).replace(/<[^>]+>/g, ''))}">${label(r)}</span><i><em style="width:${Math.max(3, (val(r) / top) * 100).toFixed(0)}%"></em></i><b>${num(val(r))}</b></li>`).join('')}</ul>`;
  }
  function render() {
    const d = data, t = d.totals || {}, period = days === 1 ? 'today' : `last ${days} days`;
    const feats = (d.features || []).filter((f) => f.type !== 'visit');
    $('#adm').innerHTML = `
      <section class="adm-tiles">
        ${tile('Visitors', num(t.active), period)}
        ${tile('New visitors', num(t.new_visitors), period)}
        ${tile('Visits', num(t.visits), period)}
        ${tile('Page views & actions', num(t.events), period)}
        ${tile('All visitors', num(t.visitors), 'since tracking began')}
      </section>
      <section class="adm-card adm-wide"><div class="adm-h"><h2>Visitors per day</h2><span>India time</span></div><div class="adm-chart"><canvas id="admDaily" aria-label="Visitors and visits per day"></canvas></div></section>
      <div class="adm-grid">
        <section class="adm-card"><div class="adm-h"><h2>Countries</h2><span>visitors</span></div>${bars(d.countries || [], (r) => `${flag(r.country)} ${esc(regionName(r.country))}`, (r) => r.visitors)}</section>
        <section class="adm-card"><div class="adm-h"><h2>Cities</h2><span>visitors</span></div>${bars(d.cities || [], (r) => esc(where(r.city, r.country)), (r) => r.visitors)}</section>
        <section class="adm-card"><div class="adm-h"><h2>Devices</h2><span>visitors</span></div>${bars(d.devices || [], (r) => esc(r.device || 'Unknown'), (r) => r.visitors)}</section>
        <section class="adm-card"><div class="adm-h"><h2>What they use</h2><span>times</span></div>${bars(feats, (r) => `${esc(what(r.type))} <small>${num(r.visitors)} visitor${r.visitors === 1 ? '' : 's'}</small>`, (r) => r.n)}</section>
        <section class="adm-card"><div class="adm-h"><h2>Most opened companies</h2><span>times</span></div>${bars(d.stocks || [], (r) => `<a href="./#/s/${encodeURIComponent(r.detail)}">${esc(r.detail)}</a>`, (r) => r.n, 15)}</section>
        <section class="adm-card"><div class="adm-h"><h2>Screens run</h2><span>times</span></div>${bars(d.screens || [], (r) => `<code>${esc(r.detail)}</code>`, (r) => r.n, 12)}</section>
      </div>
      <section class="adm-card adm-wide">
        <div class="adm-h"><h2>Visitors <small>${num((d.visitors || []).length)}</small></h2><div class="adm-h-r"><input type="search" id="admFind" placeholder="Find by place, device or ID" value="${esc(filter)}" aria-label="Find a visitor"><button type="button" class="adm-btn" id="admCsv">Download CSV</button></div></div>
        <div class="adm-scroll"><table class="adm-tbl"><thead><tr><th>Visitor</th><th>Last seen</th><th>First seen</th><th class="r">Visits</th><th class="r">All visits</th><th class="r">Actions</th><th>Where</th><th>Device</th></tr></thead><tbody id="admUsers"></tbody></table></div>
        <p class="adm-note">Each visitor is one browser, known only by a random ID (no names or emails are collected). Visits and actions are for the ${period}; “All visits” is since tracking began. Only visitors seen in the period are listed.</p>
      </section>
      <section class="adm-card adm-wide"><div class="adm-h"><h2>Latest activity</h2><span>newest first</span></div>
        <div class="adm-scroll"><table class="adm-tbl"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Where</th><th>Device</th></tr></thead><tbody>
          ${(d.recent || []).map((e) => `<tr><td title="${esc(when(e.ts))}">${esc(ago(e.ts))}</td><td><code>${esc(short(e.vid))}</code></td><td><b>${esc(what(e.type))}</b>${e.detail ? ` <span class="adm-d">${esc(e.detail)}</span>` : ''}</td><td>${flag(e.country)} ${esc(where(e.city, e.country))}</td><td>${esc(e.device || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="adm-empty">No activity yet.</td></tr>'}
        </tbody></table></div></section>`;
    paintUsers();
    $('#admFind').addEventListener('input', (e) => { filter = e.target.value; paintUsers(); });
    $('#admCsv').addEventListener('click', csv);
    drawDaily();
  }
  function shown() {
    const f = filter.trim().toLowerCase();
    return (data.visitors || []).filter((u) => !f || [u.vid, u.city, regionName(u.country), u.device].join(' ').toLowerCase().includes(f));
  }
  function paintUsers() {
    const rows = shown();
    $('#admUsers').innerHTML = rows.map((u) => `<tr><td><code title="${esc(u.vid)}">${esc(short(u.vid))}</code></td><td title="${esc(when(u.last_seen))}">${esc(ago(u.last_seen))}</td><td>${esc(when(u.first_seen).split(',')[0])}</td><td class="r">${num(u.visits)}</td><td class="r">${num(u.all_visits)}</td><td class="r">${num(u.events)}</td><td>${flag(u.country)} ${esc(where(u.city, u.country))}</td><td>${esc(u.device || '')}</td></tr>`).join('') || `<tr><td colspan="8" class="adm-empty">${filter ? 'No visitor matches.' : 'No visitors yet.'}</td></tr>`;
  }
  function csv() {
    const head = ['Visitor ID', 'First seen (IST)', 'Last seen (IST)', `Visits (${days} d)`, 'All visits', `Actions (${days} d)`, 'City', 'Country', 'Device'];
    const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [head.map(q).join(',')].concat(shown().map((u) => [u.vid, when(u.first_seen), when(u.last_seen), u.visits, u.all_visits, u.events, u.city, regionName(u.country), u.device].map(q).join(',')));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `plutus-visitors-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function drawDaily() {
    charts.forEach((c) => c.destroy()); charts = [];
    if (!window.Chart || !$('#admDaily')) return;
    const css = (v, f) => (getComputedStyle(root).getPropertyValue(v) || '').trim() || f;
    // every day of the period, also the quiet ones
    const byDay = new Map((data.daily || []).map((r) => [r.day, r])), labels = [], users = [], visits = [];
    const span = Math.min(days, 365), fmt = (dt) => dt.toLocaleDateString('en-CA', IST);
    for (let i = span - 1; i >= 0; i--) { const k = fmt(new Date(Date.now() - i * 86400e3)); const r = byDay.get(k) || {}; labels.push(k); users.push(r.visitors || 0); visits.push(r.visits || 0); }
    const acc = css('--accent', '#2447c4'), gold = css('--accent-2', '#b07a14'), txt = css('--muted', '#5e6574'), line = css('--line', 'rgba(0,0,0,.08)');
    charts.push(new Chart($('#admDaily'), {
      type: 'bar',
      data: { labels, datasets: [
        { type: 'bar', label: 'Visitors', data: users, backgroundColor: acc, borderRadius: 3, maxBarThickness: 26, order: 2 },
        { type: 'line', label: 'Visits', data: visits, borderColor: gold, backgroundColor: gold, borderWidth: 2, pointRadius: span > 60 ? 0 : 2.5, tension: 0.25, order: 1 }
      ] },
      options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { color: txt, boxWidth: 12, usePointStyle: true } }, tooltip: { callbacks: { title: (x) => new Date(x[0].label + 'T12:00:00+05:30').toLocaleDateString('en-IN', { ...IST, weekday: 'short', day: 'numeric', month: 'short' }) } } },
        scales: { x: { ticks: { color: txt, maxTicksLimit: 8, maxRotation: 0, callback(v) { const l = this.getLabelForValue(v); return new Date(l + 'T12:00:00+05:30').toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short' }); } }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { color: txt, precision: 0, maxTicksLimit: 5 }, grid: { color: line } } } }
    }));
  }

  $('#admDays').addEventListener('click', (e) => { const b = e.target.closest('[data-d]'); if (!b) return; days = +b.dataset.d; $$('#admDays button').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); }); load(); });
  $('#admRefresh').addEventListener('click', load);
  const themeBtn = $('#admTheme'), paintTheme = () => { themeBtn.textContent = root.getAttribute('data-theme') === 'dark' ? 'Light' : 'Dark'; };
  themeBtn.addEventListener('click', () => { const t = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'; root.setAttribute('data-theme', t); try { sessionStorage.setItem('plutus.theme.v2', t); } catch (e) { /* ok */ } paintTheme(); if (data) drawDaily(); });
  paintTheme();
  $('#admForget').addEventListener('click', () => { setKey(''); data = null; charts.forEach((c) => c.destroy()); charts = []; askKey(); });
  setKey(getKey());
  load();
})();

/* ============================================================
   PLUTUS — con-call reader (v70)
   Turns a prepared earnings-call transcript (the report's chunks) back into its parts, so a question like "list the
   questions asked on the call" gets every question, exactly, instead of a few search passages:
     PlutusConCall.calls(report)                         → [{ rank, label, date, title }]  newest first
     PlutusConCall.read(report, which, part)             → { call, date, part, … }
         which: 'latest' | 'previous' | a period ("Q2 FY27", "Q4 FY2026") | a number (1 = latest)
         part:  'questions'  → every analyst question, in order: { n, asked_by, firm, question }
                'opening_remarks' → management's prepared remarks
                'qa'         → the whole question-and-answer session (text)
                'all'        → the whole transcript (text)
   Pure functions (no DOM), so node tests can run them.
   ============================================================ */
(function (root) {
  'use strict';
  const MAX_TEXT = 15000, MAX_Q = 700;
  const isCall = (c) => c && (c.doc_type === 'conference_call' || /^call/.test(c.tag || ''));
  const order = (c) => { const m = String(c.id || '').match(/(\d+)$/); return m ? +m[1] : 0; };
  const fyNorm = (s) => String(s || '').toUpperCase().replace(/FY\s*20(\d\d)/g, 'FY$1').replace(/\s+/g, ' ').trim();

  // "period ended 30 June 2026" → "Q1 FY2027" (Indian financial year: April–March)
  const MON = { jan: 4, feb: 4, mar: 4, apr: 1, may: 1, jun: 1, jul: 2, aug: 2, sep: 2, oct: 3, nov: 3, dec: 3 };
  function qLabel(s) {
    s = String(s || '').trim(); if (!s) return '';
    if (!/period ended|quarter ended/i.test(s)) return s;
    const m = s.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(?:\d{1,2},?\s*)?(20\d\d)/i) || s.match(/\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s*(20\d\d)/i);
    if (!m) return s;
    const q = MON[m[1].toLowerCase()], y = +m[2], fy = q === 4 ? y : y + 1;
    return `Q${q} FY${fy}`;
  }
  function calls(report) {
    const chunks = (report && report.chunks) || [], meta = (report && report.transcripts) || [];
    const by = new Map();
    chunks.filter(isCall).forEach((c) => {
      const k = c.document_rank || 1;
      if (!by.has(k)) by.set(k, { rank: k, title: c.document || '', date: c.document_date || '', chunks: [] });
      by.get(k).chunks.push(c);
    });
    return [...by.values()].sort((a, b) => a.rank - b.rank).map((x) => {
      const m = meta.find((t) => t.title === x.title) || meta[x.rank - 1] || {};
      const label = qLabel(m.period_label) || qLabel(x.title.split('·').pop()) || `call ${x.rank}`;
      return { rank: x.rank, label: label.trim(), date: m.filed || x.date, title: x.title, chunks: x.chunks.sort((a, b) => order(a) - order(b)) };
    });
  }
  function pick(list, which) {
    if (!list.length) return null;
    const w = String(which == null ? 'latest' : which).trim().toLowerCase();
    if (!w || /latest|last|recent|newest|current/.test(w)) return list[0];
    if (/previous|prior|before|earlier/.test(w)) return list[1] || null;
    if (/^\d+$/.test(w)) return list[+w - 1] || null;
    const q = fyNorm(w);
    return list.find((c) => fyNorm(c.label).includes(q) || q.includes(fyNorm(c.label))) ||
      list.find((c) => { const qm = q.match(/Q([1-4])/), ym = q.match(/FY(\d\d)/); const L = fyNorm(c.label); return qm && ym && L.includes('Q' + qm[1]) && L.includes('FY' + ym[1]); }) || null;
  }
  // the transcript as clean lines: page headers / footers out, the overlap between chunks out
  function lines(call) {
    const out = [];
    call.chunks.forEach((c) => {
      String(c.text || '').split(/\n+/).forEach((raw) => {
        const l = raw.replace(/\s+/g, ' ').trim();
        if (!l || /^page \d+ of \d+$/i.test(l) || /^\d{1,3}$/.test(l)) return;
        if (out.length && (out[out.length - 1] === l || out.slice(-6).includes(l))) return;   // repeated by the chunk overlap
        out.push(l);
      });
    });
    // a running header (company name + date) repeats on every page
    const freq = new Map(); out.forEach((l) => { if (l.length < 90) freq.set(l, (freq.get(l) || 0) + 1); });
    return out.filter((l) => !(freq.get(l) >= 4 && !/:/.test(l)));
  }
  const SPEAKER = /^([A-Z][A-Za-z.'’\- ]{1,44}?)\s*:\s*(.*)$/;
  // some transcripts (Reliance's, for one) mark speakers inline: "Questioner (Name, Firm) …  Company Speaker (Name) …"
  const INLINE = /(Questioner|Question|Analyst|Participant|Company Speaker|Management|Moderator|Speaker)\s*\(([^)]{2,80})\)\s*/g;
  function inlineTurns(ls) {
    const all = ls.join(' '), marks = [...all.matchAll(INLINE)];
    if (marks.filter((m) => /question|analyst|participant/i.test(m[1])).length < 2) return null;
    const t = [{ who: '', text: all.slice(0, marks[0].index).trim() }];
    marks.forEach((m, i) => {
      const end = i + 1 < marks.length ? marks[i + 1].index : all.length, [name, ...firm] = m[2].split(',');
      t.push({ who: name.trim(), role: /question|analyst|participant/i.test(m[1]) ? 'q' : /moderator/i.test(m[1]) ? 'mod' : 'a', firm: firm.join(',').trim(), text: all.slice(m.index + m[0].length, end).trim() });
    });
    return t;
  }
  function turns(ls) {
    const it = inlineTurns(ls); if (it) return it;
    const t = [];
    ls.forEach((l) => {
      const m = l.match(SPEAKER);
      if (m && !/^(note|disclaimer|q[1-4]|fy\d+|page|tel|email|ref|sub)$/i.test(m[1].trim()) && m[1].split(' ').length <= 6) t.push({ who: m[1].trim(), text: m[2] });
      else if (t.length) t[t.length - 1].text += ' ' + l;
      else t.push({ who: '', text: l });
    });
    return t;
  }
  const INTRO = /question\s+(?:is\s+|comes\s+)?from\s+(?:the\s+line\s+of\s+)?(.+?)(?:\s+(?:from|of|with)\s+(.+?))?(?:\.\s|\.$|,\s*please|\s+please|$)/i;
  const same = (a, b) => { a = a.toLowerCase().replace(/^(mr|ms|mrs|dr)\.?\s+/, ''); b = b.toLowerCase().replace(/^(mr|ms|mrs|dr)\.?\s+/, ''); return a === b || a.split(' ')[0] === b.split(' ')[0]; };
  const thanks = (s) => s.length < 60 && !/\?/.test(s) && /^(thank|thanks|ok|okay|sure|got it|great|that'?s all|that is all|all the best)/i.test(s.trim());
  function questions(t) {
    const out = []; let cur = null;
    if (t.some((x) => x.role === 'q')) {                       // speakers are marked as questioners: group their turns
      t.forEach((x) => {
        if (x.role !== 'q') return;
        if (thanks(x.text)) return;
        if (cur && same(cur.asked_by, x.who)) { cur.parts.push(x.text); return; }
        cur = { asked_by: x.who, firm: x.firm || '', parts: [x.text] }; out.push(cur);
      });
      return finish(out.map((q) => ({ asked_by: q.asked_by, firm: q.firm, question: q.parts.join(' / ') })));
    }
    t.forEach((x) => {
      if (/moderator|operator/i.test(x.who)) {
        const m = x.text.match(INTRO);
        if (m) { cur = { asked_by: m[1].replace(/^mr\.?\s+|^ms\.?\s+/i, '').trim(), firm: (m[2] || '').replace(/\s+please.*$/i, '').trim(), parts: [] }; out.push(cur); }
        return;
      }
      if (cur && x.who && same(x.who, cur.asked_by) && !thanks(x.text)) cur.parts.push(x.text.trim());
    });
    let qs = out.filter((q) => q.parts.length).map((q) => ({ asked_by: q.asked_by, firm: q.firm, question: q.parts.join(' / ') }));
    if (!qs.length) {
      // no moderator lines: every turn with a question mark by someone who isn't answering most of the time
      const talk = new Map(); t.forEach((x) => { if (x.who) talk.set(x.who, (talk.get(x.who) || 0) + x.text.length); });
      qs = t.filter((x) => x.who && /\?/.test(x.text) && !/moderator|operator/i.test(x.who) && talk.get(x.who) < 4000).map((x) => ({ asked_by: x.who, firm: '', question: x.text.trim() }));
    }
    return finish(qs);
  }
  function finish(qs) {
    // the same analyst intro read twice in a row (chunk overlap) → one entry
    const dedup = [];
    qs.forEach((q) => { const p = dedup[dedup.length - 1]; if (p && p.asked_by === q.asked_by && p.question === q.question) return; dedup.push(q); });
    return dedup.map((q, i) => ({ n: i + 1, asked_by: q.asked_by, firm: q.firm, question: q.question.length > MAX_Q ? q.question.slice(0, MAX_Q - 1).trimEnd() + '…' : q.question }));
  }
  function splitQA(t) {
    let i = t.findIndex((x) => x.role === 'q');
    if (i < 0) i = t.findIndex((x) => /moderator|operator/i.test(x.who) && /question/i.test(x.text) && (INTRO.test(x.text) || /question[- ]and[- ]answer|q\s*&\s*a/i.test(x.text)));
    return i < 0 ? [t, []] : [t.slice(0, i), t.slice(i)];
  }
  const asText = (t) => t.map((x) => (x.who ? `${x.who}: ${x.text}` : x.text)).join('\n');
  const cap = (s) => (s.length > MAX_TEXT ? { text: s.slice(0, MAX_TEXT), truncated: true } : { text: s, truncated: false });

  function read(report, which, part) {
    const list = calls(report);
    if (!list.length) return { error: 'No con-call transcript is available for this company.' };
    const c = pick(list, which);
    const avail = list.map((x) => x.label).join('; ');
    if (!c) return { error: `No call matches "${which}". Calls available: ${avail}.` };
    const t = turns(lines(c)), [pre, qa] = splitQA(t), p = String(part || 'questions').toLowerCase();
    const base = { call: c.label, date: c.date, calls_available: avail };
    if (/question/.test(p)) {
      const qs = questions(qa.length ? qa : t);
      return { ...base, part: 'questions', count: qs.length, questions: qs, note: qs.length ? 'Every question asked by analysts on this call, in order. Give all of them.' : 'The question list could not be separated from this transcript; read the Q&A text instead.', ...(qs.length ? {} : cap(asText(qa.length ? qa : t))) };
    }
    if (/open|prepared|remark|speech/.test(p)) return { ...base, part: 'opening_remarks', ...cap(asText(pre.length ? pre : t.slice(0, 40))) };
    if (/qa|q&a|answer/.test(p)) return { ...base, part: 'qa', ...cap(asText(qa.length ? qa : t)) };
    return { ...base, part: 'all', ...cap(asText(t)) };
  }
  // a typed or spoken question that wants a whole part of a call, not a few passages
  function intent(q) {
    const s = String(q || '').toLowerCase();
    if (!/(con[\s-]?call|conference call|earnings call|concall|call transcript|analyst|investor call|\bcall\b)/.test(s)) return null;
    if (/(question|queries|asked|analysts? (asked|raised)|q\s*&\s*a)/.test(s) && !/answer(ed)? (to|on)/.test(s)) return 'questions';
    if (/(opening|prepared|initial) (remarks|comments|speech)/.test(s)) return 'opening_remarks';
    return null;
  }
  const api = { calls: (r) => calls(r).map(({ rank, label, date, title }) => ({ rank, label, date, title })), read, intent, _lines: lines, _turns: turns, _questions: questions };
  root.PlutusConCall = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

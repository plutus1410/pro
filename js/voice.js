/* ============================================================
   PLUTUS — voice bot ("Ask Plutus")
   A floating button on every stock page opens a small panel where visitors ask about the company's latest
   latest annual report and earnings conference-call transcripts, by voice or by typing. How it works:
     1. data/reports/<SYMBOL>.json  — the documents, pre-split into labelled chunks by the GitHub Actions job
        (scripts/prepare_report.py). If it doesn't exist yet, the Worker is asked to start that job and this
        panel waits for it.
     2. the best passages for the question are found here in the browser (keyword search, BM25)
     3. the Worker (POST /ask) gives only those passages to a free AI model, with strict "answer only from
        these, cite them" rules, and checks every number in the answer against the passages
     4. the answer is shown with its sources and read aloud:
          • "Natural (HD)" voice  — the Worker (POST /speak) turns the spoken answer into natural-sounding audio
          • "This device" voice   — the browser's own speech (used automatically if the HD voice is unavailable)
        The ⚙ button in the panel lets the visitor choose the voice type, the voice and the speed.
     5. an animated orb (canvas) shows what Plutus is doing — idle, listening, thinking or speaking; tapping it starts / stops the mic.
   Everything the AI says is put on the page as plain text (never as HTML).
   v8:
     • patient listening — the mic stays open while you talk and only sends after you pause (Short / Normal / Long, in ⚙);
       tap the mic or the orb to send straight away
     • Indian English — speech is recognised as en-IN; the HD voice is Google Gemini's text-to-speech (Worker /speak; Sarvam until v119), and the
       device fallback prefers the device's Indian-English voices; long answers are read in full, sentence group by group
     • question refining — the Worker (/refine) turns a spoken / vague question into a clear one plus annual-report search
       terms; the passages are searched with those and the visitor sees "Understood as: …"
     • detailed answers — more passages (one search per sub-question), a structured breakdown shown open under the answer
   v10:
     • Hindi & Hinglish — a question typed or spoken in Hindi (Devanagari) or Hinglish (Hindi in English letters) is
       answered in the same language, and read aloud with a Hindi voice. The report itself is in English, so the question
       is first turned into English search words (the Worker's /refine, with a built-in Hindi→English word list as backup).
     • speaking Hindi — the language picker next to the mic (EN · हिंदी · Hinglish) switches speech recognition to
       Hindi (hi-IN), which understands Hindi and mixed Hindi-English speech; the old English-only recognizer turned
       Hindi speech into nonsense English.
     • the pause that ends a spoken question now defaults to Short (1.5 s)
     • the on-device AI option is gone: answers always come from the free cloud AI services
     • questions from elsewhere on the dashboard can be sent straight to the panel (PlutusVoice.askWhenReady)
   v11 — any language:
     • 🌐 Auto mic (the default): the question is recorded and the Worker's /stt (Whisper) detects the language — no
       language picking. Without it the browser's recognition is used, in the language picked next to the mic.
     • the reply language: an explicit "answer in Tamil" / "Hindi mein batao" / "en español" (sticks until changed, shown
       above the chat), else the language the question was asked in — any language, not just English / Hindi / Hinglish.
       The Worker (v11) is told the language and reports which one it answered in.
     • answers are read aloud in their own language: Gemini's natural voice for English + 10 Indian languages, else the
       device's voice for that language (if it has one).
   v68 — Talk to Plutus: a LIVE voice conversation (Gemini Live through js/talk.js and the Worker's /live-token): talk,
     interrupt, hear the answer in about a second; the guide searches the documents itself (search_report) and can point
     at parts of the page (show_section). Typed questions and the mic button still use the chain above.
   ============================================================ */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  if (CFG.VOICE_BOT === false) return;
  const WORKER = String(CFG.WORKER_URL || '').replace(/\/+$/, '');
  const REPORTS = String(CFG.REPORTS_PATH || 'data/reports/').replace(/\/?$/, '/');
  const REPORTS_RAW = CFG.REPORTS_RAW ? String(CFG.REPORTS_RAW).replace(/\/?$/, '/') : '';
  if (!WORKER) return; // everything goes through the Worker

  // v26: check every 5 s for the first 5 minutes (the files now appear within 1–3 minutes), then every 15 s
  const POLL_FAST_MS = 5000, POLL_MS = Number(CFG.VOICE_POLL_MS) || 15000, POLL_MAX_MS = 15 * 60 * 1000;
  const pollGap = (since) => (Date.now() - since < 5 * 60 * 1000 ? POLL_FAST_MS : POLL_MS);
  const HD_ALLOWED = CFG.VOICE_HD !== false;       // set VOICE_HD: false in config.js to use device voices only
  const LANG = String(CFG.VOICE_LANG || 'en-IN');  // speech recognition + preferred device voice (Indian English)
  // wait.v2: the default pause is now Short (1.5 s) for everyone; mic: the language the visitor speaks in (en / hi / hinglish)
  const K = { speak: 'plutus.voice.speak.v1', engine: 'plutus.voice.engine.v2', hd: 'plutus.voice.hd.v4', dev: 'plutus.voice.dev.v3', devHi: 'plutus.voice.devhi.v1', rate: 'plutus.voice.rate.v2', wait: 'plutus.voice.wait.v2', mic: 'plutus.voice.miclang.v1', ans: 'plutus.voice.answer.v1', scope: 'plutus.voice.scope.v1' };
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const TTS = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  // v120: Gemini text-to-speech voices, served by the Worker's /speak (Charon is also the live conversation's voice)
  const HD_VOICES = [['charon', 'Charon (male, calm)'], ['orus', 'Orus (male, firm)'], ['iapetus', 'Iapetus (male, clear)'], ['algenib', 'Algenib (male, deep)'], ['puck', 'Puck (male, upbeat)'],
    ['kore', 'Kore (female, firm)'], ['aoede', 'Aoede (female, light)'], ['leda', 'Leda (female, youthful)'], ['sulafat', 'Sulafat (female, warm)']];
  const SAMPLE = 'Hello, I\u2019m Plutus. This is how I\u2019ll read out the annual report answers for you.';
  // how long a pause ends your question (after you've started speaking); before the first word Plutus waits FIRST_WORD_MS
  const WAITS = { short: 1500, normal: 2600, long: 4200 };
  const FIRST_WORD_MS = 9000, LISTEN_MAX_MS = 120000;
  const N_EXCERPTS = 9;
  const N_BROAD = 16; // v55: "list every…" / "compare the report with the calls" questions (the Worker takes up to 16)
  const BREADTH_RE = /\b(every|all|list|each|compare|comparison|versus|vs\.?|differen\w*|contrast|not (?:mention|discuss|cover|talk)\w*|didn['’]?t (?:mention|discuss|talk)|missing|left out|omit\w*|across)\b/i;
  // v9 "never run out": the extra AI call that rewrites questions is off by default for English (it spent tokens on every
  // question); the answer itself says how it understood the question. Set VOICE_REFINE: true in config.js to turn it on.
  // Hindi / Hinglish questions always use it (v10): the report is in English, so they must be turned into English search words.
  const USE_REFINE = CFG.VOICE_REFINE === true;
  const FOLLOW_UP = /^(and|also|what about|how about|but|so|then|why|aur|toh|phir|lekin)\b|\b(it|that|this|they|those|them|these|its|their|iska|iski|iske|uska|uski|uske|isme|ismein|usme|ye|yeh|wo|woh)\b|^(और|तो|फिर|लेकिन)|(इसका|इसकी|इसके|उसका|उसकी|उसके|इसमें|उसमें|यह|ये|वह|वो)/i;
  const DETAIL_REQUEST_RE = /\b(?:detailed|in[ -]?depth|in detail|more detail|with details?|give (?:me )?details?|comprehensive|elaborate|thorough|full explanation|paragraphs?|long(?:er)? answer|explain (?:it )?fully|explain (?:it )?in detail)\b|(?:detail|details?)\s+(?:mein|me)|(?:vistaar|vistar)\s+(?:se|mein)|विस्तार\s+से|विस्तृत|डिटेल\s+में/i;
  const $ = (s, r) => (r || document).querySelector(s);

  /* ---------------------------------------------------------------- helpers */
  const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_'); // same rule as scripts/prepare_report.py
  // v71: Ask Plutus also lives on the Screener and the Stress test
  function pageKind() {
    if (/^#\/s\//.test(location.hash)) return 'stock';
    if (/^#\/screen(\/|$)/.test(location.hash)) return 'screen';
    if (/^#\/stress(\/|$)/.test(location.hash)) return 'stress';
    return null;
  }
  const onPage = () => S.page === 'screen' || S.page === 'stress';
  const pageBot = () => (S.page === 'screen' ? window.PlutusScreen && window.PlutusScreen.bot : S.page === 'stress' ? window.PlutusStress && window.PlutusStress.bot : null);
  function currentSymbol() {
    const m = location.hash.match(/^#\/s\/(.+)$/);
    if (!m) return null;
    try { return decodeURIComponent(m[1]).toUpperCase(); } catch (e) { return null; }
  }
  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  };
  const errX = (code, status) => Object.assign(new Error(code), { code, status });
  const clampRate = (x) => Math.min(1.4, Math.max(0.75, Number(x) || 1));

  /* ---------------------------------------------------------------- state */
  const S = {
    sym: null, report: null, index: null, history: [],
    loadToken: 0, pollTimer: null, askAbort: null, sttAbort: null, conversationToken: 0,
    speakOn: store.get(K.speak, '1') !== '0',
    engine: HD_ALLOWED && store.get(K.engine, 'hd') !== 'device' ? 'hd' : 'device',
    hdVoice: store.get(K.hd, 'charon'), devVoice: store.get(K.dev, ''), rate: clampRate(store.get(K.rate, '1')),
    devVoiceHi: store.get(K.devHi, ''),
    wait: store.get(K.wait, 'short'),
    micLang: store.get(K.mic, 'auto'),    // v11: 'auto' (default) = the Worker's /stt detects the spoken language
    answerPref: store.get(K.ans, 'auto'), // ⚙ "Answer in": 'auto' = the language of the question
    replyLang: '',                        // an "answer in <language>" request made in this conversation (sticks until changed)
    lastLang: '', caps: null, transcribing: false, autoNoted: false, voiceNoted: {}, lastAsked: '', oldWorkerNoted: false,
    speakToken: 0, ttsAbort: null, hdResolve: null, hdBlockedUntil: 0, hdNoted: '', audioUrl: null,
    quick: false, scope: ['all', 'ar', 'cc'].includes(store.get(K.scope, 'all')) ? store.get(K.scope, 'all') : 'all', qScope: 'all', listening: false, listen: null, speaking: false, busy: false, phase: '', open: false, greeted: false, pending: null, startMicWhenReady: false
  };
  if (!HD_VOICES.some((v) => v[0] === S.hdVoice)) S.hdVoice = 'charon';
  if (!WAITS[S.wait]) S.wait = 'short';
  let ui = null;

  /* ---------------------------------------------------------------- language (v11): any language
     LANGS = the languages offered in the pickers. sr = the browser's speech-recognition locale, v = the voice locale,
     hd = Gemini's natural voice can read it (Worker /speak). Any other language still works: typed, or heard by the
     Worker's /stt — the answer comes back in it and is read by the device's voice for it, if the device has one.
     How the reply language is chosen, first match wins:
       1. an explicit request — "answer in Tamil", "Hindi mein batao", "en español" — which sticks for the conversation
          (or the "Answer in" setting in ⚙);
       2. the language the question was asked in: reported by the Worker's /stt for speech, else read from the text
          (its script, Hinglish words, plain English);
       3. "auto": the AI works it out from the visitor's words and says which language it used. */
  const LANGS = {
    en: { n: 'English', s: 'English', sr: LANG, v: 'en-IN', hd: true },
    hi: { n: 'Hindi', s: 'हिंदी', sr: 'hi-IN', v: 'hi-IN', hd: true },
    hinglish: { n: 'Hinglish', s: 'Hinglish', sr: 'hi-IN', v: 'hi-IN', hd: true },
    bn: { n: 'Bengali', s: 'বাংলা', sr: 'bn-IN', v: 'bn-IN', hd: true, w: ['bangla'] },
    ta: { n: 'Tamil', s: 'தமிழ்', sr: 'ta-IN', v: 'ta-IN', hd: true },
    te: { n: 'Telugu', s: 'తెలుగు', sr: 'te-IN', v: 'te-IN', hd: true },
    mr: { n: 'Marathi', s: 'मराठी', sr: 'mr-IN', v: 'mr-IN', hd: true },
    gu: { n: 'Gujarati', s: 'ગુજરાતી', sr: 'gu-IN', v: 'gu-IN', hd: true },
    kn: { n: 'Kannada', s: 'ಕನ್ನಡ', sr: 'kn-IN', v: 'kn-IN', hd: true },
    ml: { n: 'Malayalam', s: 'മലയാളം', sr: 'ml-IN', v: 'ml-IN', hd: true },
    pa: { n: 'Punjabi', s: 'ਪੰਜਾਬੀ', sr: 'pa-IN', v: 'pa-IN', hd: true },
    od: { n: 'Odia', s: 'ଓଡ଼ିଆ', sr: 'or-IN', v: 'od-IN', dv: 'or', hd: true, w: ['oriya'] },
    ur: { n: 'Urdu', s: 'اردو', sr: 'ur-IN', v: 'ur-IN', rtl: true },
    es: { n: 'Spanish', s: 'Español', sr: 'es-ES', v: 'es-ES', w: ['espanol', 'castellano'] },
    fr: { n: 'French', s: 'Français', sr: 'fr-FR', v: 'fr-FR', w: ['francais'] },
    de: { n: 'German', s: 'Deutsch', sr: 'de-DE', v: 'de-DE' },
    pt: { n: 'Portuguese', s: 'Português', sr: 'pt-BR', v: 'pt-BR', w: ['portugues'] },
    it: { n: 'Italian', s: 'Italiano', sr: 'it-IT', v: 'it-IT' },
    nl: { n: 'Dutch', s: 'Nederlands', sr: 'nl-NL', v: 'nl-NL' },
    ru: { n: 'Russian', s: 'Русский', sr: 'ru-RU', v: 'ru-RU' },
    ar: { n: 'Arabic', s: 'العربية', sr: 'ar-SA', v: 'ar-SA', rtl: true },
    zh: { n: 'Chinese', s: '中文', sr: 'zh-CN', v: 'zh-CN', w: ['mandarin'] },
    ja: { n: 'Japanese', s: '日本語', sr: 'ja-JP', v: 'ja-JP' },
    ko: { n: 'Korean', s: '한국어', sr: 'ko-KR', v: 'ko-KR' },
    id: { n: 'Indonesian', s: 'Bahasa Indonesia', sr: 'id-ID', v: 'id-ID' },
    tr: { n: 'Turkish', s: 'Türkçe', sr: 'tr-TR', v: 'tr-TR' }
  };
  const LL = (c) => LANGS[c] || null;
  let dispNames = null; try { dispNames = new Intl.DisplayNames(['en'], { type: 'language' }); } catch (e) { /* old browser */ }
  const langName = (c) => (LL(c) ? LL(c).n : (dispNames && c && c !== 'auto' ? (() => { try { return dispNames.of(c); } catch (e) { return c; } })() : c || ''));
  const langLabel = (c) => (LL(c) ? (LL(c).s === LL(c).n ? LL(c).n : `${LL(c).s} (${LL(c).n})`) : langName(c));
  const cleanCode = (x) => { const v = String(x || '').toLowerCase().trim(); if (v === 'hinglish' || v === 'auto') return v; const m = v.match(/^([a-z]{2,3})(?:[-_][a-z0-9]+)?$/); return m ? (m[1] === 'or' ? 'od' : m[1]) : ''; };
  const MSG_LANGS = new Set(['en', 'hi', 'hinglish']);            // languages the built-in messages are written in
  const uiLangOf = (c) => (MSG_LANGS.has(c) ? c : 'en');
  const htmlLang = (c) => (c === 'hinglish' ? 'hi-Latn' : c === 'od' ? 'or' : c || 'en');
  const MIC_LANGS = [['auto', '🌐 Auto', 'Auto-detect (any language)']].concat(Object.keys(LANGS).map((c) => [c, c === 'en' ? 'EN' : LANGS[c].s, langLabel(c)]));
  if (!MIC_LANGS.some((x) => x[0] === S.micLang)) S.micLang = 'auto';
  if (S.answerPref !== 'auto' && !LL(S.answerPref)) S.answerPref = 'auto';

  const HI_STRONG = new Set(('kya kyu kyun kyon kaise kaisa kaisi kitna kitni kitne kab kaun kahan batao bataiye bataye batayein bataiyega samjhao samjhaiye ' +
    'hai hain nahi nahin kyunki lekin matlab iska iski iske uska uski uske unka unki unke raha rahi rahe gaya gayi hua hui hue mein aur kuch bahut zyada jyada ' +
    'chahiye sakta sakti sakte pichle pichhle saal munafa kamai nuksan nuksaan karza karz kijiye dijiye wala wali wale yeh woh tha thi hota hoti hote ' +
    'badha badhi badhe ghata ghati gira giri hoga hogi').split(' '));
  const HI_WEAK = new Set('ka ki ke ko se ho ye wo ya par aap hum tum toh bhi'.split(' '));
  // common English words: a Latin-script question made of these is English; one without any is "don't know" (the AI decides)
  const EN_COMMON = new Set(('the a an is are was were be been what why how when where which who whom whose did does do has have had of to in on for with by at from ' +
    'and or but not no it its this that these those there their they them you your i me my we our us he she his her can could would should will shall may ' +
    'much many more most less least any some all about tell explain show give please much last next year years than as so if into over under between ' +
    'company revenue revenues profit profits loss debt cash flow growth risk risks margin margins sales income dividend dividends outlook management business board ' +
    'auditor auditors shares share price report annual quarter results earnings expenses costs capex borrowings segment segments employees strategy plans future ' +
    'doing performance overall did change changed rise rose fall fell increase decrease up down biggest main key').split(' '));
  const SCRIPTS = [
    [/[\u0980-\u09FF]/g, 'bn'], [/[\u0A00-\u0A7F]/g, 'pa'], [/[\u0A80-\u0AFF]/g, 'gu'], [/[\u0B00-\u0B7F]/g, 'od'], [/[\u0B80-\u0BFF]/g, 'ta'],
    [/[\u0C00-\u0C7F]/g, 'te'], [/[\u0C80-\u0CFF]/g, 'kn'], [/[\u0D00-\u0D7F]/g, 'ml'], [/[\u0900-\u097F]/g, 'deva'], [/[\u0600-\u06FF\u0750-\u077F]/g, 'arab'],
    [/[\u0400-\u04FF]/g, 'ru'], [/[\uAC00-\uD7AF\u1100-\u11FF]/g, 'ko'], [/[\u3040-\u30FF]/g, 'ja'], [/[\u4E00-\u9FFF]/g, 'zh'], [/[\u0E00-\u0E7F]/g, 'th'],
    [/[\u0370-\u03FF]/g, 'el'], [/[\u0590-\u05FF]/g, 'he']
  ];
  // 'en' · 'hinglish' · a language code read from the script · 'auto' (Latin letters, but not clearly English: Spanish, Tanglish …)
  function detectLang(t) {
    const s0 = String(t || '');
    const lat = (s0.match(/[A-Za-z]/g) || []).length;
    let best = null, bestN = 0;
    SCRIPTS.forEach(([rx, code]) => { const n = (s0.match(rx) || []).length; if (n > bestN) { best = code; bestN = n; } });
    if (best && bestN >= 2) {
      if (best === 'deva') return bestN < lat * 0.5 ? 'hinglish' : /ळ|आहे|काय|झाल[ाीे]|च्या|किती|आणि/.test(s0) ? 'mr' : 'hi';
      if (best === 'arab') return /[ٹڈڑںےۓ]/.test(s0) ? 'ur' : 'ar';
      if (best === 'zh') return /[\u3040-\u30FF]/.test(s0) ? 'ja' : 'zh';
      return best;
    }
    const w = s0.toLowerCase().match(/[a-z\u00C0-\u024F]+/g) || [];
    if (!w.length) return 'en';
    let st = 0, wk = 0, en = 0;
    w.forEach((x) => { if (HI_STRONG.has(x)) st++; else if (HI_WEAK.has(x)) wk++; if (EN_COMMON.has(x)) en++; });
    if (st * 2 + wk >= 3 || (st >= 1 && w.length <= 3)) return 'hinglish';
    if (/[\u00C0-\u024F¿¡]/.test(s0) && en / w.length < 0.5) return 'auto';
    return en / w.length >= 0.2 || w.length <= 2 ? 'en' : 'auto';
  }

  /* "answer in Tamil", "reply to me in hindi", "Hindi mein batao", "हिंदी में बताइए", "in English please", "en español", "auf Deutsch",
     and "answer in the same language" (back to automatic). Returns { code ('' = automatic), pure } or null.
     pure = the message is only the request (nothing else to answer). */
  const ESC = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const LANG_WORDS = Object.keys(LANGS).map((c) => [c, [LANGS[c].n.toLowerCase(), LANGS[c].s.toLowerCase(), ...(LANGS[c].w || [])].concat(c === 'hi' ? ['हिन्दी'] : [])]);
  let reqRx = null;
  function buildReqRx() {
    const B = '(?<![\\p{L}\\p{M}])', E = '(?![\\p{L}\\p{M}])';
    return LANG_WORDS.map(([code, words]) => {
      const W = '(?:' + [...new Set(words)].map(ESC).join('|') + ')';
      const src = [
        `${B}(?:answer|reply|respond|speak|talk|explain|tell|write|say|translate|continue|switch|change)${E}[^.?!\\n]{0,40}?${B}(?:in|into|to)\\s+${W}${E}`,
        `${B}in\\s+${W}\\s*(?:please|pls|only|from now on|now)${E}`,
        `^\\s*(?:in\\s+)?${W}\\s*(?:please|pls|only)?\\s*[.!?]*\\s*$`,
        `${B}${W}\\s+(?:mein|me|mai|में|मध्ये|madhe)\\s+(?:batao|bataiye|batayiye|bataye|bataiyе|bolo|boliye|samjhao|samjhaiye|jawab|answer|reply|likho|बताओ|बताइए|बताइये|बताएं|बोलो|बोलिए|समझाओ|समझाइए|जवाब|लिखो|सांगा)`,
        `${B}(?:en|auf|em|in lingua|на|بال|باللغة)\\s+${W}${E}`
      ].join('|');
      return [code, new RegExp(src, 'iu')];
    });
  }
  const SAME_RX = /(?:same|my|original|question'?s?|the question'?s) language|(?:auto(?:matic)?|detect)\s*language|language\s*(?:auto|automatic)|whatever language i (?:ask|speak|use)/i;
  const FILLER = new Set('please pls plz now only from on all your answers answer the me to and also kindly karo kijiye kariye dena dijiye mujhe hamesha ab se se aage future replies reply mein me में अब से कृपया'.split(' '));
  function requestedLang(q) {
    const s = String(q || '');
    let m = s.match(SAME_RX), code = '';
    if (!m) {
      if (!reqRx) { try { reqRx = buildReqRx(); } catch (e) { reqRx = []; } } // very old browsers: no lookbehind support
      for (const [c, rx] of reqRx) { const x = s.match(rx); if (x) { m = x; code = c; break; } }
    }
    if (!m) return null;
    const rest = s.replace(m[0], ' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !FILLER.has(w) && !/^(answer|reply|respond|speak|talk|explain|tell|write|say|in|language|same|my|from|now|on)$/.test(w));
    return { code, pure: rest.length <= 1 };
  }
  // v12: an answer that should be in language `want` but isn't (e.g. English text when Tamil was asked for)
  function wrongLanguage(text, want) {
    const t = String(text || '').trim();
    if (!t || !want || want === 'auto' || t.length < 25) return false;
    const got = detectLang(t);
    if (want === 'en') return got !== 'en' && got !== 'auto';
    if (want === 'hinglish') return got === 'en';
    if (LL(want) && /[^\u0000-\u024F]/.test(LL(want).s)) {                 // a language with its own script (हिंदी, தமிழ், 中文 …)
      const own = (t.match(/[^\u0000-\u024F\s\d.,;:!?%₹$()\-–—'"“”‘’/]/g) || []).length, lat = (t.match(/[A-Za-z]/g) || []).length;
      return own < lat * 0.5;                                                    // mostly Latin letters: it came back in English
    }
    return got === 'en';                                                         // Spanish, French …: plain English is wrong
  }
  const switchText = (c) => (c ? `Okay — from now on I’ll answer in ${langLabel(c)}. Say “answer in the same language” to switch back.`
    : 'Okay — I’ll answer in whichever language you ask in.');

  // Backup when the Worker's /refine can't translate the question: Hindi / Hinglish finance words → the English words an
  // annual report uses. (No \b here: JavaScript word boundaries don't work with Devanagari.)
  const HI_TERMS = [
    [/मुनाफ|मुनाफ़|प्रॉफिट|munaf|faayda|fayda|\bprofit/i, 'profit net profit'],
    [/लाभांश|डिविडेंड|labhansh|dividend/i, 'dividend'],
    [/लाभ|\blabh\b/i, 'profit'],
    [/राजस्व|कमाई|बिक्री|रेवेन्यू|आमदनी|\bkamai|kamaai|bikri|aamdani|revenue|\bsales/i, 'revenue sales income from operations'],
    [/क़र्ज़|कर्ज|ऋण|उधार|डेट|\bkarz|qarz|udhaar|udhar|\bdebt|\bloan/i, 'debt borrowings loans'],
    [/नकद|नकदी|कैश|\bcash|nakad|nakdi/i, 'cash flow cash'],
    [/जोखिम|ख़तरा|खतरा|रिस्क|jokhim|khatra|\brisk/i, 'risk factors risks'],
    [/कर्मचारी|स्टाफ|karmachari|employee|staff/i, 'employees'],
    [/खर्च|लागत|kharch|lagat|\bcost|expense/i, 'expenses costs'],
    [/भविष्य|आगे|योजना|रणनीति|bhavishya|\baage\b|yojana|\bplan|strategy|outlook/i, 'outlook strategy plans future'],
    [/घाटा|नुकसान|नुक़सान|\bghata\b|nuksan|nuksaan|\bloss/i, 'loss'],
    [/निवेश|पूंजीगत|nivesh|investment|capex/i, 'capital expenditure investment'],
    [/शेयरधारक|प्रमोटर|गिरवी|shareholder|promoter|pledge|girvi/i, 'promoter shareholding pledged'],
    [/निदेशक|बोर्ड|director|\bboard/i, 'board of directors independent directors'],
    [/ऑडिटर|लेखा परीक्षक|auditor/i, 'auditor report opinion'],
    [/वेतन|सैलरी|पारिश्रमिक|salary|vetan|tankhwa|remuneration/i, 'remuneration managerial remuneration'],
    [/मार्जिन|margin/i, 'margin'],
    [/टैक्स|\btax/i, 'tax'],
    [/बढ़|बढ|वृद्धि|ग्रोथ|\bbadh|vriddhi|growth|increase/i, 'increase growth higher'],
    [/घट|गिर|कमी|\bghat|\bgir[aie]|\bkami\b|decrease|decline|\bfall/i, 'decrease decline lower'],
    [/क्यों|kyon|kyun|\bkyu\b/i, 'reasons due to'],
    [/ग्राहक|grahak|customer/i, 'customers'],
    [/जमा|deposit/i, 'deposits'],
    [/एनपीए|\bnpa\b|bad loan/i, 'non-performing assets npa provisions'],
    [/उत्पाद|product/i, 'products'],
    [/बाज़ार|बाजार|bazaar|bazar|market/i, 'market'],
    [/सेगमेंट|segment|vibhag|विभाग/i, 'segment'],
    [/मुक़दमा|मुकदमा|केस|कानूनी|legal|case|mukadma|kanooni/i, 'litigation legal proceedings contingent liabilities'],
    [/संबंधित पक्ष|related party/i, 'related party transactions']
  ];
  function searchText(q) {
    const words = (String(q).match(/[A-Za-z][A-Za-z0-9&.'-]*|\d[\d,.]*/g) || []).join(' ');
    const extra = []; HI_TERMS.forEach(([rx, en]) => { if (rx.test(q)) extra.push(en); });
    return (words + ' ' + extra.join(' ')).replace(/\s+/g, ' ').trim() || q;
  }
  // what Plutus says in the chat for a question asked in each language
  const MSG = {
    notReady: { en: 'The company documents aren’t ready yet — one moment.', hi: 'वार्षिक रिपोर्ट और कॉन्फ़्रेंस कॉल अभी तैयार नहीं हैं — बस एक पल।', hinglish: 'Annual report aur con calls abhi ready nahi hain — bas ek pal.' },
    notFound: { en: 'I couldn’t find anything about that in the annual report or conference calls. Try asking about revenue, profit, cash flow, debt, risks, guidance or management’s comments.',
      hi: 'वार्षिक रिपोर्ट या कॉन्फ़्रेंस कॉल में मुझे इसके बारे में कुछ नहीं मिला। रेवेन्यू, मुनाफ़ा, कैश फ़्लो, कर्ज़, जोखिम, गाइडेंस या मैनेजमेंट की बातों के बारे में पूछकर देखिए।',
      hinglish: 'Annual report ya con call mein mujhe iske baare mein kuch nahi mila. Revenue, profit, cash flow, debt, risks ya guidance ke baare mein poochh kar dekhiye.' },
    reach: { en: 'I couldn’t reach the Plutus service. Check your connection and try again.', hi: 'Plutus सेवा से संपर्क नहीं हो पाया। अपना इंटरनेट कनेक्शन जाँचकर फिर से कोशिश कीजिए।', hinglish: 'Plutus service se connect nahi ho paaya. Internet connection check karke dobara try kijiye.' },
    rate: { en: 'You’re asking quickly — give me a minute and try again.', hi: 'आप बहुत जल्दी-जल्दी पूछ रहे हैं — एक मिनट रुककर फिर से पूछिए।', hinglish: 'Aap bahut jaldi-jaldi pooch rahe hain — ek minute rukkar dobara poochiye.' },
    noKey: { en: 'Answers aren’t available right now. Please try again later.', hi: 'अभी जवाब उपलब्ध नहीं हैं। कृपया बाद में फिर से कोशिश कीजिए।', hinglish: 'Abhi answers available nahi hain. Thodi der baad try kijiye.' },
    busy: { en: 'The free AI services are busy or have used up today’s allowance. Please try again in a little while.', hi: 'मुफ़्त AI सेवाएँ अभी व्यस्त हैं या आज की सीमा पूरी हो चुकी है। थोड़ी देर बाद फिर से कोशिश कीजिए।', hinglish: 'Free AI services abhi busy hain ya aaj ki limit khatam ho chuki hai. Thodi der baad dobara try kijiye.' },
    generic: { en: 'Something went wrong while answering. Please try again.', hi: 'जवाब देते समय कुछ गड़बड़ हो गई। कृपया फिर से कोशिश कीजिए।', hinglish: 'Jawab dete waqt kuch gadbad ho gayi. Please dobara try kijiye.' },
    noAnswer: { en: 'I couldn’t put an answer together from the report.', hi: 'रिपोर्ट से मैं जवाब तैयार नहीं कर पाया।', hinglish: 'Report se main jawab tayyar nahi kar paaya.' }
  };
  const msg = (k, lang) => (MSG[k] && (MSG[k][lang] || MSG[k].en)) || '';

  /* ---------------------------------------------------------------- search: BM25 over annual-report + conference-call chunks */
  const STOP = new Set(('a an the of and or to in on for with by at from is are was were be been being it its this that these those as than then which who whom what why how did does do ' +
    'has have had not no into over under per about between during after before can could would should will i me my we our you your they their there here so if but also very more most ' +
    // Hinglish function words (v10): they never appear in an English annual report
    'kya kyu kyun kyon hai hain tha thi ka ki ke ko se mein par aur ya nahi nahin kaise kaisa kaisi kitna kitni kitne kab kaun kahan batao bataiye bata ' +
    'samjhao samjhaiye yeh ye woh wo iska iski iske uska uski uske unka unki unke apna apni apne kuch bahut raha rahi rahe gaya gayi hua hui hue wala wali wale ' +
    'hota hoti hote karo kare karta karti kiya kiye liye sab mujhe hume humein aap tum hum jo jab tab phir toh bhi hi company').split(' '));
  const stem = (w) => (w.length > 4 ? w.replace(/(ations?|ments?|ing|ed|es|s)$/, '') : w);
  function tokens(text) {
    return (String(text).toLowerCase().match(/[a-z]+|\d[\d,]*\.?\d*/g) || [])
      .map((t) => (/^\d/.test(t) ? t.replace(/,/g, '').replace(/\.$/, '') : t))
      .filter((t) => t.length > 1 || /\d/.test(t))
      .filter((t) => !STOP.has(t)).map(stem);
  }
  function buildIndex(chunks) {
    const docs = chunks.map((c) => { const t = tokens(c.section + ' ' + c.text); const tf = new Map(); t.forEach((w) => tf.set(w, (tf.get(w) || 0) + 1)); return { tf, len: t.length || 1 }; });
    const df = new Map();
    docs.forEach((d) => d.tf.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1)));
    return { docs, df, N: docs.length, avg: docs.reduce((a, d) => a + d.len, 0) / Math.max(docs.length, 1) };
  }

  // plain-English questions use different words than annual reports; widen the query a little
  const EXPAND = [
    [/cash[\s-]?flows?/i, 'cash flows operating activities'],
    [/\b(decreas\w*|declin\w*|fall\w*|fell|drop\w*|lower|reduc\w*|down)\b/i, 'decrease decreased decline lower reduction'],
    [/\b(increas\w*|rise|rose|risen|grow\w*|higher|jump\w*|up)\b/i, 'increase increased growth higher'],
    [/\b(revenue|sales|turnover|top[\s-]?line)\b/i, 'revenue sales turnover income from operations'],
    [/\b(profit|earnings|net income|pat|bottom[\s-]?line)\b/i, 'profit net income earnings'],
    [/\b(margin|ebitda)\b/i, 'margin ebitda operating profit'],
    [/\b(debt|borrow\w*|leverage|loans?)\b/i, 'borrowings debt loans liabilities'],
    [/\b(capex|capital expenditure|investments?)\b/i, 'capital expenditure purchase property plant equipment investing'],
    [/\b(dividends?|payout)\b/i, 'dividend paid per share'],
    [/\b(outlook|guidance|future|plans?|strategy|expect\w*)\b/i, 'outlook strategy opportunities expect future'],
    [/\b(risk\w*|threat\w*|concern\w*)\b/i, 'risk factors uncertainties adverse'],
    [/\b(employees?|headcount|workforce|people)\b/i, 'employees headcount workforce'],
    [/\b(tax|taxes)\b/i, 'tax income taxes paid'],
    [/\b(inventory|inventories|working capital|receivables?)\b/i, 'inventories receivables payables working capital'],
    // v9: more annual-report vocabulary (Indian reports especially), so search works well without the AI refining step
    [/\b(npa|bad loans?|asset quality|non[\s-]?performing|defaults?|provisions?)\b/i, 'non-performing assets gross npa net npa provisions provision coverage ratio asset quality'],
    [/\b(casa|deposits?|current account|savings account)\b/i, 'deposits casa current account savings account term deposits'],
    [/\b(nim|net interest|interest income|spread)\b/i, 'net interest income net interest margin interest earned interest expended'],
    [/\b(advances|loan book|lending|credit growth)\b/i, 'advances loans gross advances credit growth loan book'],
    [/\b(capital adequacy|crar|tier ?1|cet ?1)\b/i, 'capital adequacy ratio crar tier 1 cet1 capital'],
    [/\b(order ?book|orders|backlog|pipeline)\b/i, 'order book order inflow backlog remaining performance obligations'],
    [/\b(segments?|division|business units?|verticals?)\b/i, 'segment revenue segment results reportable segments'],
    [/\b(subsidiar\w*|acquisition|merger|demerger)\b/i, 'subsidiaries acquisition merger amalgamation scheme of arrangement'],
    [/\b(promoters?|shareholding|pledge\w*)\b/i, 'promoter shareholding pattern pledged shares'],
    [/\b(net ?worth|equity|book value|reserves)\b/i, 'net worth total equity reserves and surplus other equity'],
    [/\b(eps|earnings per share)\b/i, 'earnings per share basic diluted eps'],
    [/\b(roe|roce|return on)\b/i, 'return on equity return on capital employed roe roce'],
    [/\b(esg|sustainab\w*|carbon|emissions?|climate)\b/i, 'sustainability emissions carbon renewable energy brsr climate'],
    [/\b(ceo|md|chairman|management|leadership|board)\b/i, 'managing director chief executive officer chairman board of directors'],
    [/\b(salary|salaries|remuneration|pay|compensation)\b/i, 'remuneration managerial remuneration employee benefits expense'],
    [/\b(related[\s-]party|rpt)\b/i, 'related party transactions'],
    [/\b(auditor|audit|qualified|qualification)\b/i, 'auditor report opinion key audit matters qualification'],
    [/\b(con ?calls?|conference calls?|earnings calls?|analyst calls?|transcripts?|management said)\b/i, 'conference call earnings call transcript prepared remarks questions answers management commentary'],
    [/\b(guidance|outlook|forecast|target|pipeline)\b/i, 'guidance outlook demand pipeline target management expects'],
    [/\b(how is|doing|performance|overall|health|summary|highlights?)\b/i, 'financial performance highlights revenue profit growth key indicators']
  ];
  const TAG_BOOST = [
    [/cash|liquidity/i, { cashflow: 1.6, mdna: 1.3 }],
    [/\b(why|reason|because|driver|cause|explain|due to|led to)\b/i, { mdna: 1.45, directors: 1.2, notes: 1.1 }],
    [/\brisk|threat|uncertaint/i, { risk: 1.7 }],
    [/\b(outlook|guidance|strategy|plan|future|business|segment|products?)\b/i, { call: 1.4, call_prepared: 1.55, call_qa: 1.35, business: 1.3, mdna: 1.3, directors: 1.2 }],
    [/\b(con ?calls?|conference calls?|earnings calls?|analyst calls?|transcripts?|management said|question|analyst)\b/i, { call: 1.6, call_prepared: 1.6, call_qa: 1.75 }],
    [/\b(balance sheet|assets?|liabilit\w*|equity|debt|borrow\w*)\b/i, { balance: 1.5, notes: 1.2 }],
    [/\b(revenue|sales|profit|income|earnings|margin|expenses?)\b/i, { income: 1.4, mdna: 1.3 }]
  ];
  function fyHints(q) {
    const out = [];
    for (const m of q.matchAll(/\bfy\s?'?(\d{2,4})(?:\s?[-–/]\s?(\d{2,4}))?\b|\b(20\d{2})\s?[-–/]\s?(\d{2,4})\b/gi)) {
      const a = m[1] || m[3], b = m[2] || m[4];
      [a, b].forEach((x) => { if (!x) return; out.push(x.length === 2 ? '20' + x : x); });
    }
    return out;
  }
  // BM25 over every chunk for one query. base = the query's own words (weight 1), extra = report-language keywords from the
  // refining step (0.75), plus the built-in EXPAND synonyms (0.45). A chunk must contain at least one base or keyword term.
  function rank(q, extraWords, boostTags) {
    const idx = S.index, chunks = S.report.chunks;
    const base = tokens(q).concat(fyHints(q));
    const kw = tokens((extraWords || []).join(' '));
    if (!base.length && !kw.length) return [];
    const exp = [];
    EXPAND.forEach(([rx, add]) => { if (rx.test(q)) exp.push(...tokens(add)); });
    const weights = new Map();
    base.forEach((t) => weights.set(t, 1));
    kw.forEach((t) => weights.set(t, Math.max(weights.get(t) || 0, 0.75)));
    exp.forEach((t) => { if (!weights.has(t)) weights.set(t, 0.45); });
    const boost = {};
    TAG_BOOST.forEach(([rx, b]) => { if (rx.test(q)) Object.keys(b).forEach((k) => { boost[k] = Math.max(boost[k] || 1, b[k]); }); });
    (boostTags || []).forEach((t) => { boost[t] = Math.max(boost[t] || 1, 1.5); });
    const k1 = 1.4, bb = 0.75, hitSet = new Set(base.concat(kw));
    const scored = [];
    const sc = S.qScope || 'all';
    idx.docs.forEach((d, i) => {
      if (!inScope(chunks[i], sc)) return;
      let s = 0, hits = 0;
      weights.forEach((wt, t) => {
        const tf = d.tf.get(t); if (!tf) return;
        const df = idx.df.get(t) || 0;
        const idf = Math.log(1 + (idx.N - df + 0.5) / (df + 0.5));
        s += wt * idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - bb + bb * d.len / idx.avg)));
        if (hitSet.has(t)) hits++;
      });
      if (hits) {
        const c = chunks[i], rank = Number(c.document_rank) || 0;
        let docBoost = 1;
        if (c.doc_type === 'conference_call' && CALL_INTENT_RE.test(q)) {
          // v30: guidance / outlook / "what did management say" → the con calls first (they are where it is said)
          docBoost = Math.max(1.1, 1.6 - Math.max(0, rank - 1) * 0.12);
          if (/\b(latest|newest|most recent|last)\b/i.test(q)) docBoost *= rank === 1 ? 1.35 : 0.78;
        }
        scored.push({ i, s: s * (boost[c.tag] || 1) * docBoost * (1 + 0.08 * Math.min(hits, 6)) });
      }
    });
    return scored.sort((a, b) => b.s - a.s);
  }
  /* ---------------------------------------------------------------- v31: answer from — All · Annual report · Con calls
     The switch limits which documents are searched. A question that names a source ("in the con call", "annual report")
     uses that source for that question only. "All" keeps the automatic choice (guidance → calls, debt → report …). */
  const AR_NAMED_RE = /\b(annual report|in the report|ar\b|directors'? report|md ?& ?a|balance sheet|notes to accounts|auditor)/i;
  function scopeFor(q) {
    if (CALL_RE.test(q) && !AR_NAMED_RE.test(q)) return 'cc';
    if (AR_NAMED_RE.test(q) && !CALL_RE.test(q)) return 'ar';
    return S.scope;
  }
  const inScope = (c, sc) => sc === 'all' || (sc === 'cc' ? c.doc_type === 'conference_call' : c.doc_type !== 'conference_call');
  const arReady = () => !!(S.report && !S.quick && !S.partial && S.report.chunks.some((c) => c.doc_type === 'annual_report'));
  function setScope(sc) {
    S.scope = sc; store.set(K.scope, sc);
    if (ui) ui.input.placeholder = ui.placeholder = sc === 'cc' ? 'Ask about the con calls…' : sc === 'ar' ? 'Ask about the annual report…' : 'Ask about this stock, its annual report or con calls…';
    renderScope(); renderChips();
  }
  function renderScope() {
    if (!ui || !ui.scope) return;
    const calls = !!(S.report && hasCalls()), arLoading = !!(S.report && !arReady());
    const ccLoading = !calls && !!(S.report && S.quick);   // still being fetched, not missing
    ui.scope.classList.toggle('hidden', !S.report);
    ui.scope.querySelectorAll('button[data-sc]').forEach((b) => {
      const k = b.dataset.sc, on = k === S.scope;
      b.setAttribute('aria-checked', String(on)); b.classList.toggle('on', on);
      b.classList.toggle('na', k === 'cc' && !calls && !ccLoading);
      b.classList.toggle('pv-ld', (k === 'ar' && arLoading) || (k === 'cc' && ccLoading));
      b.title = k === 'cc' && ccLoading ? 'The con calls are still loading' : k === 'cc' && !calls ? 'No con call found yet — tap to search again' : k === 'ar' && arLoading ? 'The annual report is still loading' : '';
      if (k === 'cc') b.textContent = calls ? `Con calls (${callList().length})` : ccLoading ? 'Con calls' : 'Con calls · none found';
    });
    if (S.scope === 'cc' && !calls && S.report && !S.quick && !S.partial) { S.scope = 'all'; renderScope(); }
  }
  // the documents an answer drew on, in words: "Q2 FY27 call + Annual report FY26"
  function sourceLine(excerpts, cites) {
    const used = (cites && cites.length ? cites.map((n) => excerpts[n - 1]).filter(Boolean) : excerpts);
    const names = [];
    used.forEach((e) => {
      let n = e.doc_type === 'page' ? 'This stock page' : e.doc_type === 'conference_call' ? (String(e.document || 'Con call').replace(/\s*·.*$/, '').replace(/earnings call/i, 'call')) : e.doc_type === 'financials' ? 'Screener figures' : e.doc_type === 'presentation' ? String(e.document || 'Investor presentation').replace(/^Investor presentation · /, 'Presentation ') : 'Annual report';
      const call = e.doc_type === 'conference_call' && callList().find((x) => x.title === e.document);
      if (call && call.period_label) {
        const pl = String(call.period_label), d = pl.match(/([A-Za-z]{3})[a-z]*\.?\s+\d{1,2},?\s+(20\d{2})/) || pl.match(/([A-Za-z]{3})[a-z]*\s+(20\d{2})/);
        n = /^Q[1-4]\s*FY/i.test(pl) ? `${pl.replace(/FY20(\d{2})/i, 'FY$1')} call` : d ? `${d[1]} ${d[2]} call` : `${pl} call`;
      }
      if (n === 'Annual report' && S.report && S.report.report) { const r = S.report.report; n += r.fy_end_year ? ` FY${String(r.fy_end_year).slice(-2)}` : ''; }
      if (!names.includes(n)) names.push(n);
    });
    return names.slice(0, 4).join(' + ');
  }

  const CALL_INTENT_RE = /con ?calls?|conference calls?|earnings calls?|analyst|transcripts?|guidance|guide[ds]?\b|outlook|management (?:said|say|says|commentary|expects?|tone)|demand|volume growth|price hikes?|pricing|order (?:book|inflow|pipeline)|next (?:year|quarter)|this year|going forward|target|expect\w*|near[- ]term|medium[- ]term/i;
  // refined (optional): { question, keywords, sections, aspects } from the Worker's /refine
  /* v128: passages from the stock page itself (Key Numbers, Business Metrics, Efficiency & Returns, the statements,
     shareholding …) that match the question — a metric shown on the page is answered from the page */
  function pageExcerpts(question, refined, max) {
    const P = window.PlutusApp; if (!P || !P.pageFacts || !S.sym) return [];
    let facts; try { facts = P.pageFacts(S.sym); } catch (e) { return []; }
    if (!facts.length) return [];
    const qt = [...new Set(tokens(question + ' ' + (refined ? (refined.keywords || []).join(' ') : '')))].filter((t) => !/^\d+$/.test(t));
    if (!qt.length) return [];
    const scored = facts.map((f, i) => {
      const title = new Set(tokens(f.section)), body = new Set(tokens(f.text));
      let sc = 0; qt.forEach((t) => { if (title.has(t)) sc += 3; else if (body.has(t)) sc += 0.6; });
      // a question naming a page part ("key numbers", "shareholding", "balance sheet") gets that part
      return { f, i, sc };
    }).filter((x) => x.sc >= 3).sort((a, b) => b.sc - a.sc).slice(0, max || 4);
    const today = new Date().toISOString().slice(0, 10);
    return scored.map((x) => ({ id: 'page-' + x.i, section: x.f.section, tag: 'page', page: null, page_kind: '', document: 'Plutus stock page', doc_type: 'page', document_date: today, text: x.f.text }));
  }
  function retrieve(question, prevQuestion, refined) {
    const chunks = S.report.chunks;
    let q = question;
    // without the refining step, a follow-up ("and why?", "what about debt?") borrows the topic of the previous question
    if (!refined && prevQuestion && (tokens(question).length < 2 || /^(and|also|what about|how about|but)\b|\b(it|that|this|they|those|them)\b/i.test(question))) q = prevQuestion + ' ' + question;
    const kw = refined ? refined.keywords : [], tags = refined ? refined.sections : [];
    const main = rank(q, kw, tags);
    // one extra search per sub-question, so a detailed answer has material for each angle (figures, reasons, outlook …)
    const sides = (refined && refined.aspects || []).map((a) => rank(a, kw.slice(0, 6), tags).slice(0, 4));
    // v55: broad questions ("list every…", "compare…") get more passages; a question about both the annual report and
    // the con calls gets an even split, so neither side is crowded out (the answer then covers both properly)
    const broad = BREADTH_RE.test(q), both = (S.qScope || 'all') === 'all' && AR_NAMED_RE.test(q) && CALL_RE.test(q) && chunks.some((c) => c.doc_type === 'conference_call');
    const N = broad || both ? N_BROAD : N_EXCERPTS, tagCap = broad ? 8 : 4;
    const picked = [], seen = new Set(), perTag = {};
    const take = (x) => {
      if (!x || seen.has(x.i)) return false;
      const tag = chunks[x.i].tag;
      if ((perTag[tag] || 0) >= tagCap) return false;
      seen.add(x.i); perTag[tag] = (perTag[tag] || 0) + 1; picked.push(x); return true;
    };
    if (both) {
      const isCall = (x) => chunks[x.i].doc_type === 'conference_call';
      const ar = main.filter((x) => !isCall(x)), cc = main.filter(isCall), half = Math.ceil(N / 2);
      for (let k = 0; k < ar.length && picked.filter((x) => !isCall(x)).length < half; k++) take(ar[k]);
      for (let k = 0; k < cc.length && picked.length < N; k++) take(cc[k]);
      for (let k = 0; k < ar.length && picked.length < N; k++) take(ar[k]); // fewer call passages than half: fill from the report
      return picked.map((x) => { const c = chunks[x.i]; return { id: c.id, section: c.section, tag: c.tag, page: c.page, page_kind: c.page_kind, document: c.document, doc_type: c.doc_type, document_date: c.document_date, text: c.text.slice(0, 1500) }; });
    }
    let mi = 0;
    for (; mi < main.length && picked.length < (sides.length ? 5 : N); mi++) take(main[mi]);
    for (let r = 0; r < 4 && picked.length < N; r++) sides.forEach((list) => { if (picked.length < N) take(list[r]); });
    for (; mi < main.length && picked.length < N; mi++) take(main[mi]);
    // v30: guidance-type questions get at least 5 con-call passages (when calls are loaded), the latest call first
    if ((S.qScope || 'all') === 'all' && CALL_INTENT_RE.test(q) && chunks.some((c) => c.doc_type === 'conference_call')) {
      const isCall = (x) => chunks[x.i].doc_type === 'conference_call';
      const want = 5, have = picked.filter(isCall).length;
      if (have < want) {
        const extra = main.filter((x) => isCall(x) && !seen.has(x.i)).slice(0, want - have);
        extra.forEach((x) => {
          const drop = picked.map((y, k) => [y, k]).reverse().find(([y]) => !isCall(y));
          if (picked.length >= N && drop) picked.splice(drop[1], 1);
          seen.add(x.i); picked.push(x);
        });
      }
    }
    return picked.map((x) => { const c = chunks[x.i]; return { id: c.id, section: c.section, tag: c.tag, page: c.page, page_kind: c.page_kind, document: c.document, doc_type: c.doc_type, document_date: c.document_date, text: c.text.slice(0, 1500) }; });
  }

  /* spoken questions: drop filler words and fix a few terms speech recognition often splits up (the Worker's /refine does the rest) */
  function tidyQuestion(q) {
    return String(q).replace(/\b(?:u+m+|u+h+|e+r+m*|h+m+|a+h+)\b[,.]?\s*/gi, ' ')
      .replace(/\b(\w+)(\s+\1\b)+/gi, '$1')                     // "the the" → "the"
      .replace(/\bcap\s+ex\b/gi, 'capex').replace(/\be\s?bit\s?d\s?a\b/gi, 'EBITDA').replace(/\be\s?bit\b/gi, 'EBIT')
      .replace(/\bf\.?\s?y\.?\s?'?(\d{2,4})\b/gi, 'FY$1').replace(/\br\s?o\s?c\s?e\b/gi, 'ROCE').replace(/\br\s?o\s?e\b/gi, 'ROE')
      .replace(/\be\s?p\s?s\b/gi, 'EPS').replace(/\bn\s?p\s?a\b/gi, 'NPA')
      .replace(/\s+/g, ' ').replace(/^[\s,.]+/, '').trim();
  }
  async function refineQuestion(question, signal, lang) {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 10000);
    const onAbort = () => ctrl.abort(); if (signal) signal.addEventListener('abort', onAbort);
    try {
      const res = await fetch(WORKER + '/refine', {
        method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: S.sym, company: S.report && S.report.company, question, lang, history: S.history.slice(-2) })
      });
      if (!res.ok) return null;
      const j = await res.json();
      if (!j || typeof j.question !== 'string' || !j.question.trim()) return null;
      const arr = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === 'string' && s.trim()) : []);
      return { question: j.question.trim().slice(0, 400), keywords: arr(j.keywords).slice(0, 14), sections: arr(j.sections).slice(0, 3), aspects: arr(j.aspects).slice(0, 4),
        lang: cleanCode(j.lang) === 'auto' ? '' : cleanCode(j.lang), reply_lang: cleanCode(j.reply_lang) === 'auto' ? '' : cleanCode(j.reply_lang) };
    } catch (e) { return null; } // offline, old Worker without /refine, timeout: carry on with the question as asked
    finally { clearTimeout(t); if (signal) signal.removeEventListener('abort', onAbort); }
  }
  const sameMeaning = (a, b) => { const n = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); return n(a) === n(b); };

  /* "Why did cash flow fall in FY26?" when the newest report we hold is FY25 -> say so instead of guessing */
  function requestedYearEnd(q) {
    let m = q.match(/\bfy\s?'?(\d{2,4})(?:\s?[-–/]\s?(\d{2,4}))?\b/i);
    let a, b;
    if (m) { a = m[1]; b = m[2]; } else if ((m = q.match(/\b(20\d{2})\s?[-–/]\s?(\d{2,4})\b/))) { a = m[1]; b = m[2]; }
    else if ((m = q.match(/\bfiscal\s+(?:year\s+)?'?(\d{2,4})\b/i))) { a = m[1]; }
    if (!a) return null;
    const full = (x) => { x = String(x); return x.length === 2 ? 2000 + Number(x) : Number(x); };
    return full(b || a);
  }
  // v40: which financial year a con call belongs to. The stored fy_end_year can be missing or off by one, so the call's own
  // label ("Q2 FY2027", "Q2 FY27") wins, then its date in the Indian April–March year (a June 2026 quarter is FY27).
  function callFY(x) {
    const m = String(x.period_label || x.title || '').match(/\bFY\s?'?(\d{4}|\d{2})\b/i);
    if (m) return m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
    const d = String(x.period_label || '').match(/([A-Za-z]{3})[a-z]*\.?\s+\d{1,2},?\s+(20\d{2})/) || String(x.filed || '').match(/^(20\d{2})-(\d{2})/);
    if (d) {
      const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
      const [y, mo] = /^20/.test(d[1]) ? [Number(d[1]), Number(d[2])] : [Number(d[2]), MON[d[1].toLowerCase()] || 0];
      if (y && mo) return mo >= 4 ? y + 1 : y;
    }
    return Number(x.fy_end_year) || null;
  }
  function periodMismatch(q) {
    const rep = S.report.report || {}, calls = Array.isArray(S.report.transcripts) ? S.report.transcripts : [];
    const want = requestedYearEnd(q); if (!want) return null;
    if (rep.fy_end_year && want <= rep.fy_end_year && want >= rep.fy_end_year - 1) return null; // annual report includes the prior year
    if (calls.some((x) => callFY(x) === want || Number(x.fy_end_year) === want)) return null;   // a call may cover the newer quarter/FY
    // the documents themselves mention that year ("Q2 FY27", "FY2027") → let the search answer it
    const yy = String(want).slice(2), tag = new RegExp(`\\bFY\\s?'?(?:20)?${yy}\\b`, 'i');
    if ((S.report.chunks || []).some((c) => tag.test(c.text || ''))) return null;
    const years = [rep.fy_end_year].concat(calls.map(callFY)).map(Number).filter(Number.isFinite);
    if (!years.length) return null;
    const fy = Math.max(...years), newestCall = calls.find((x) => callFY(x) === fy);
    return { want, fy, yy, later: want > fy, label: (newestCall && newestCall.period_label) || (fy === Number(rep.fy_end_year) ? rep.period_label : '') || '' };
  }
  function periodText(pm, lang) {
    const co = companyName(), { fy, yy, later } = pm;
    if (lang === 'hi') return `${co} की मेरे पास मौजूद सबसे नई वार्षिक रिपोर्ट या कॉन्फ़्रेंस कॉल FY${fy} तक की है, इसलिए उससे मैं ${later ? 'बाद के' : 'पुराने'} समय (FY${yy}) के बारे में नहीं बता सकता। FY${fy} के बारे में पूछिए, या उसकी पिछले साल से तुलना।`;
    if (lang === 'hinglish') return `${co} ki mere paas maujood sabse nayi annual report ya con call FY${fy} tak ki hai, isliye usse main ${later ? 'baad ke' : 'purane'} period (FY${yy}) ke baare mein nahi bata sakta. FY${fy} ke baare mein poochiye, ya pichhle saal se comparison.`;
    const covers = pm.label ? `the ${pm.label}` : `fiscal ${fy}`;
    return `The latest annual report or conference-call transcript I have for ${co} covers ${covers}, so I can't explain ${later ? 'a later period' : 'an older period'} like FY${yy} from it. ` +
      `Ask me about fiscal ${fy}, or how it compares with the year before.`;
  }
  // for languages without built-in messages the AI is told instead, so it explains this in the visitor's language
  const periodNote = (pm) => `The visitor asked about FY${pm.yy}, but the newest annual report or conference-call transcript available covers FY${pm.fy}${pm.label ? ' (' + pm.label + ')' : ''}. ` +
    `Say that you can't explain FY${pm.yy} from it and offer to explain FY${pm.fy} or how it compares with the year before; do not present FY${pm.fy} figures as FY${pm.yy}. Set ANSWERED: NO.`;

  // the company name as the dashboard shows it ("Wells Fargo"), not the filing's ("WELLS FARGO & COMPANY/MN")
  function companyName() {
    const c = window.__plutusCompany;
    return (c && c.symbol === S.sym && c.name) || (S.report && S.report.company) || S.sym || '';
  }

  /* ---------------------------------------------------------------- v16: every question asked on a con call
     The normal search only sends ~9 short excerpts to the AI, so it can never see a whole Q&A session. Listing the
     questions is done here instead, directly on the transcript: rebuild the full call text from its (overlapping)
     chunks, split it into speaker turns, work out who is an analyst, and collect every analyst turn in order. */
  const CALL_RE = /\b(con ?calls?|concalls?|conference ?calls?|earnings ?calls?|analysts?'? ?calls?|investor ?calls?|analyst meet|transcripts?|q ?& ?a|q and a)\b|कॉन्फ़्रेंस|कॉल/i;
  const LISTQ_RE = /\b(list|all|every|each|which|what|show|give|tell|summari[sz]e|enumerate|kaun|kya)\b[\s\S]{0,60}\b(questions?|queries|sawaa?l|prashn)\b|\b(questions?|queries)\b[\s\S]{0,40}\b(asked|raised|posed|by analysts|from analysts|in the (?:con ?call|call|q ?& ?a))\b|सवाल|प्रश्न/i;
  // v27: "what did management answer / reply / say to those questions" — the answers, not the questions again
  const ANS_RE = /\b(answers?|answered|respon(?:d|ded|se|ses|ding)|repl(?:y|ies|ied)|management (?:say|said|tell|told)|what did (?:the )?management|jawab|उत्तर|जवाब)\b/i;
  // only about the analysts' questions — "what did management say about margins?" stays a normal question
  const wantsAnswerList = (q) => ANS_RE.test(q) && (/\b(questions?|analysts?|q&a|queries)\b/i.test(q) || (S.lastWasList && /\b(answers?|answered|repl\w*|respon\w*)\b/i.test(q)));
  const wantsQuestionList = (q) => !ANS_RE.test(q) && LISTQ_RE.test(q) && (CALL_RE.test(q) || /\banalysts?\b|\bq&a\b/i.test(q) || /\basked\b/i.test(q));
  const callList = () => (S.report && Array.isArray(S.report.transcripts) ? S.report.transcripts : []);
  const hasCalls = () => callList().length > 0 && S.report.chunks.some((c) => c.doc_type === 'conference_call');

  // which call: one named in the question (Q2 FY27, June 2026 …), "previous / earlier", or the latest
  function pickCall(q) {
    const calls = callList(); if (!calls.length) return null;
    const ranks = calls.map((x, i) => ({ x, rank: i + 1 }));
    const txt = (c) => `${c.x.period_label || ''} ${c.x.title || ''} ${c.x.filed || ''}`.toLowerCase();
    const qm = q.match(/\bq\s?([1-4])\b/i), fm = q.match(/\bfy\s?'?(\d{2,4})\b/i);
    if (qm || fm) {
      const fy = fm ? (fm[1].length === 2 ? '20' + fm[1] : fm[1]) : '';
      const hit = ranks.find((c) => (!qm || new RegExp(`\\bq${qm[1]}\\b`).test(txt(c))) && (!fy || txt(c).includes('fy' + fy) || txt(c).includes('fy' + fy.slice(2))));
      if (hit) return hit;
    }
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const mm = q.toLowerCase().match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b(?:\s+(20\d\d))?/);
    if (mm) {
      const n = String(months.indexOf(mm[1]) + 1).padStart(2, '0');
      const hit = ranks.find((c) => (c.x.filed || '').slice(5, 7) === n && (!mm[2] || (c.x.filed || '').startsWith(mm[2])) || txt(c).includes(mm[1]));
      if (hit) return hit;
    }
    if (/\b(previous|earlier|prior|second[- ]latest|one before|last but one)\b/i.test(q) && ranks[1]) return ranks[1];
    return ranks[0];
  }
  // the whole call as one text: chunks overlap a little, so each chunk's repeated start is cut off
  function callText(rank) {
    const parts = S.report.chunks.filter((c) => c.doc_type === 'conference_call' && Number(c.document_rank) === rank).map((c) => String(c.text || ''));
    let out = '';
    parts.forEach((t) => {
      if (!out) { out = t; return; }
      const tail = out.slice(-900); let k = 0;
      for (let L = Math.min(t.length, tail.length); L >= 16; L--) if (tail.endsWith(t.slice(0, L))) { k = L; break; }
      out += (k ? '' : '\n') + t.slice(k);
    });
    // page furniture: "Page 3 of 19" and header lines that repeat on every page
    const lines = out.split('\n'), seen = {};
    lines.forEach((l) => { const k = l.trim(); if (k && k.length < 90) seen[k] = (seen[k] || 0) + 1; });
    return lines.filter((l) => { const k = l.trim(); return !/^page \d+ of \d+$/i.test(k) && !(k.length < 90 && seen[k] >= 3 && !/:\s*\S/.test(k) && !/\?$/.test(k)); }).join('\n');
  }
  const NOT_SPEAKER = /^(ref|re|sub|subject|tel|fax|phone|email|e-mail|email id|website|web|note|notes|date|time|venue|page|cin|corporate id no|registered office|regd\.? office|corporate office|management|participants?|call participants|disclaimer|source|trading symbol|scrip code|encl|duration|presentation link|transcript|dear sirs?|madam|kind attention|digitally signed by.*|attention|isin|symbol|series|website link|link|url|for|to|from|q\d|fy\d+|exhibit|slide|chart|table|figure|example|answer|question|response|thanks|regards)$/i;
  const normName = (s) => String(s || '').toLowerCase().replace(/^(mr|ms|mrs|dr|shri|sh|smt)\.?\s+/i, '').replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  function parseCall(text) {
    const flat = text.replace(/\s+/g, ' ');
    // analysts the moderator introduces ("Next question is from the line of Kunal Shah from Citi")
    const intros = [];
    const introRe = /\b(?:[Ff]irst|[Nn]ext|[Ll]ast|[Ff]ollowing|[Ff]inal|1st)\s+(?:[Qq]uestion|[Qq]uestioner|[Qq]uery|[Pp]articipant)\s+(?:is\s+|comes\s+|will\s+be\s+)?(?:from|is from)\s+(?:the\s+line\s+of\s+)?(?:Mr\.?\s+|Ms\.?\s+|Mrs\.?\s+|Dr\.?\s+)?([A-Z][A-Za-z.'’\-]*(?:\s+[A-Z][A-Za-z.'’\-]*){0,3})(?:\s+(?:from|with|of)\s+([A-Za-z0-9&][^.,;]{1,60}?))?(?=\s*[.,;]|\s+Please|\s+You\s|\s+over\b|$)/g;
    let im; while ((im = introRe.exec(flat))) intros.push({ name: im[1].trim(), firm: (im[2] || '').trim() });
    const introNames = intros.map((x) => normName(x.name)).filter(Boolean);
    const isIntroName = (lab) => { const n = normName(lab); if (!n) return null; return intros.find((x) => { const a = normName(x.name); return a === n || a.split(' ')[0] === n.split(' ')[0] && (a.startsWith(n) || n.startsWith(a)); }) || null; };
    // speaker markers, in order
    const marks = [];
    const add = (i, end, label, kind, firm) => marks.push({ i, end, label: label.trim(), kind, firm: (firm || '').trim() });
    let m;
    const st = text.search(/\b(?:Moderator|Operator|Coordinator)\s*:|Questioner\s*\(|Company Speaker\s*\(/);
    const callStart = st > 0 ? st : 0;
    const qRe = /Questioner\s*\(([^)]{2,90})\)/g;
    while ((m = qRe.exec(text))) { const [nm, ...fr] = m[1].split(','); add(m.index, m.index + m[0].length, nm, 'analyst', fr.join(',')); }
    const cRe = /(?:Company Speaker|Management|Speaker)\s*\(([^)]{2,60})\)/g;
    while ((m = cRe.exec(text))) add(m.index, m.index + m[0].length, m[1], 'management');
    const lRe = /(^|\n|[.?!"”’)]\s+)((?:(?:Mr|Ms|Mrs|Dr|Shri|Sh|Smt)\.?[ \t]+)?[A-Z][A-Za-z'’\-]*(?:\.?[ \t]+[A-Z][A-Za-z'’\-]*){0,3}(?:[ \t]+[A-Z]\.)?)[ \t]?:(?=\s)/g;
    while ((m = lRe.exec(text))) {
      const lab = m[2].trim(), s = m.index + m[1].length;
      if (NOT_SPEAKER.test(lab) || /^(Q|A)$/.test(lab) || lab.length > 40) continue;
      if (s < callStart || marks.some((x) => s >= x.i && s < x.end)) continue;
      add(s, s + m[2].length + 1, lab, '');
    }
    marks.sort((a, b) => a.i - b.i);
    if (!marks.length) return { turns: [], intros };
    // who is management: presenters (people who speak before the first question), names in the header's management list
    const head = text.slice(0, Math.max(callStart, 400)).toLowerCase();
    const firstQ = marks.findIndex((x) => x.kind === 'analyst' || isIntroName(x.label) || /^(participant|analyst|questioner|unidentified)/i.test(x.label));
    const presenters = new Set(marks.slice(0, firstQ < 0 ? 0 : firstQ).filter((x) => !/^(moderator|operator|coordinator|host)$/i.test(x.label)).map((x) => normName(x.label)));
    const turns = [];
    let lastIntro = null, introIdx = 0, prevRole = '';
    marks.forEach((x, k) => {
      const body = text.slice(x.end, k + 1 < marks.length ? marks[k + 1].i : text.length).replace(/\s+/g, ' ').trim();
      let role = x.kind, who = x.label, firm = x.firm;
      if (!role) {
        const intro = isIntroName(x.label);
        if (/^(moderator|operator|coordinator|host)$/i.test(x.label)) role = 'moderator';
        else if (intro) { role = 'analyst'; who = intro.name; firm = intro.firm; }
        else if (/^(participant|analyst|questioner|unidentified( participant| analyst| speaker)?)$/i.test(x.label)) { role = 'analyst'; if (lastIntro) { who = lastIntro.name; firm = lastIntro.firm; } }
        else if (presenters.has(normName(x.label))) role = 'management';
        else {
          const last = normName(x.label).split(' ').pop();
          if (last && last.length > 2 && head.includes(last) && /management|participants|speakers|chief|officer|director|ceo|cfo|president|chairman|head/i.test(head)) role = 'management';
          else role = prevRole === 'moderator' ? 'analyst' : 'management';
        }
      }
      if (role === 'moderator') {
        const im2 = (' ' + body).match(/\b(?:[Ff]irst|[Nn]ext|[Ll]ast|[Ff]ollowing|[Ff]inal)\s+(?:[Qq]uestion|[Qq]uestioner|[Pp]articipant)[^.]*?(?:line of|from)\s+(?:Mr\.?\s+|Ms\.?\s+)?([A-Z][A-Za-z.'’\-]*(?:\s+[A-Z][A-Za-z.'’\-]*){0,3})(?:\s+(?:from|with|of)\s+([A-Za-z0-9&][^.,;]{1,60}?))?(?=\s*[.,;]|\s+Please|$)/);
        if (im2) lastIntro = { name: im2[1].trim(), firm: (im2[2] || '').trim() };
      }
      if (role === 'analyst' && !firm) { const it = isIntroName(who) || lastIntro; if (it && (!who || normName(it.name).split(' ')[0] === normName(who).split(' ')[0])) { who = it.name; firm = it.firm; } }
      if (body) turns.push({ role, who, firm, text: body });
      prevRole = role;
    });
    return { turns, intros, introIdx };
  }
  // strip greetings / thanks / "am I audible?" so only the substance of each question is left
  const PLEASANT = /^(?:hi|hello|hey|good (?:morning|evening|afternoon|day)|thanks?|thank you|many thanks|congrat\w*|am i audible|is my audio|can you hear|i hope i am audible|yes,? (?:hi|thank|sure)|sure|okay|ok|right|great|got it|understood|that'?s (?:it|all|helpful|clear|very helpful|useful)|all the best|best of luck|wish you|this is|i am \w+ from|my name is)\b/i;
  function cleanQuestion(t) {
    let s = String(t || '').replace(/\s+/g, ' ').trim();
    const sents = s.split(/(?<=[.?!])\s+(?=[A-Z"“(])/);
    const keep = sents.filter((x) => !(PLEASANT.test(x) && !/\?/.test(x) && x.length < 140));
    s = keep.join(' ').trim();
    return s;
  }
  // collect every question, grouped by analyst in the order they spoke
  function extractQuestions(rank) {
    const { turns } = parseCall(callText(rank));
    const groups = [], silent = [];
    let cur = null;
    turns.forEach((t, k) => {
      if (t.role === 'moderator') { if (/\b(?:next|first|following|last|final)\s+(?:question|questioner|participant)\b/i.test(t.text)) cur = null; return; }
      if (t.role !== 'analyst') return;
      const q = cleanQuestion(t.text);
      if (/\b(?:questions? (?:have|has) (?:already )?been (?:answered|addressed|covered)|(?:already|been) (?:answered|covered)|no (?:further|more) questions?)\b/i.test(t.text) && t.text.length < 160) {
        if (!silent.some((x) => normName(x.who) === normName(t.who))) silent.push({ who: t.who || 'Participant', firm: t.firm || '' });
        return;
      }
      if (q.length < 12 || (!/\?/.test(q) && q.split(' ').length < 6)) return;     // a bare "Thank you" / "Got it"
      const key = normName(t.who);
      if (!cur || normName(cur.who) !== key) { cur = { who: t.who || 'Participant', firm: t.firm || '', items: [] }; groups.push(cur); }
      if (!cur.firm && t.firm) cur.firm = t.firm;
      cur.items.push(q);
    });
    // the same analyst can come back later in the queue: keep the separate appearances, but merge back-to-back ones
    const out = groups.filter((g) => g.items.length);
    out.silent = silent.filter((x) => !out.some((g) => normName(g.who) === normName(x.who)));
    return out;
  }
  // v27: every analyst question with management's reply (the management turns that follow it, until the next question)
  function extractQA(rank) {
    const { turns } = parseCall(callText(rank));
    const groups = [];
    let cur = null, item = null;
    turns.forEach((t) => {
      if (t.role === 'moderator') { if (/\b(?:next|first|following|last|final)\s+(?:question|questioner|participant)\b/i.test(t.text)) { cur = null; item = null; } return; }
      if (t.role === 'analyst') {
        const q = cleanQuestion(t.text);
        if (q.length < 12 || (!/\?/.test(q) && q.split(' ').length < 6)) return;
        if (!cur || normName(cur.who) !== normName(t.who)) { cur = { who: t.who || 'Participant', firm: t.firm || '', items: [] }; groups.push(cur); }
        item = { q, a: '', by: [] }; cur.items.push(item);
        return;
      }
      if (t.role === 'management' && item) { item.a += (item.a ? ' ' : '') + t.text; if (t.who && !item.by.includes(t.who)) item.by.push(t.who); }
    });
    return groups.filter((g) => g.items.some((x) => x.a));
  }
  // a short local version of an answer (the AI's summary replaces it when it arrives)
  function shortAnswer(t) {
    const sents = String(t || '').replace(/\s+/g, ' ').split(/(?<=[.?!])\s+(?=[A-Z"“(])/).filter((x) => !PLEASANT.test(x) || x.length > 120);
    let out = sents.slice(0, 3).join(' ');
    if (out.length > 380) out = out.slice(0, 380).replace(/\s+\S*$/, '') + '…';
    return out || '—';
  }
  async function summariseAnswers(items, call, signal) {
    const out = items.map(() => null);
    const starts = []; for (let b = 0; b < items.length; b += 12) starts.push(b);
    await Promise.all(starts.map(async (b) => {
      const batch = items.slice(b, b + 12);
      try {
        const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 45000);
        const onAbort = () => ctrl.abort(); if (signal) signal.addEventListener('abort', onAbort);
        const res = await fetch(WORKER + '/alist', { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol: S.sym, call: call.x.period_label || call.x.title || '', items: batch.map((x) => ({ q: x.q.slice(0, 900), a: x.a.slice(0, 2600) })) }) })
          .finally(() => { clearTimeout(tm); if (signal) signal.removeEventListener('abort', onAbort); });
        if (!res.ok) return;
        const j = await res.json();
        if (j && Array.isArray(j.answers) && j.answers.length === batch.length) batch.forEach((_, k) => { out[b + k] = j.answers[k] || null; });
      } catch (e) { /* keep the local version */ }
    }));
    return out;
  }
  async function listCallAnswers(question, lang, ctrl) {
    const call = (S.lastListCall && !/\b(q[1-4]|fy\s?\d{2}|previous|earlier|last quarter|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(question)) ? S.lastListCall : pickCall(question);
    if (!call) return false;
    const groups = extractQA(call.rank);
    if (!groups.length) return false;
    const items = []; groups.forEach((g) => g.items.forEach((x) => { if (x.a) items.push(x); }));
    const m = h('div', 'pv-msg bot answer pv-qlist');
    m.appendChild(h('p', 'pv-spoken', `Management’s answers on ${companyName()}’s ${callLabel(call).replace(/^the /, '')}, question by question:`));
    const ol = h('ol', 'pv-ql'), cells = [];
    groups.forEach((g) => {
      const li = h('li', 'pv-ql-a');
      li.appendChild(h('div', 'pv-ql-who', g.who + (g.firm ? ' · ' + g.firm : '')));
      g.items.filter((x) => x.a).forEach((x) => {
        const box = h('div', 'pv-qa');
        box.appendChild(h('div', 'pv-qa-q', shortQuestion(x.q)));
        const a = h('div', 'pv-qa-a', shortAnswer(x.a)); box.appendChild(a); cells.push(a);
        if (x.by.length) box.appendChild(h('div', 'pv-qa-by', 'Answered by ' + x.by.join(', ')));
        const d = h('details', 'pv-src'); d.appendChild(h('summary', null, 'Exact words')); d.appendChild(h('blockquote', null, x.a)); box.appendChild(d);
        li.appendChild(box);
      });
      ol.appendChild(li);
    });
    m.appendChild(ol);
    const note = h('p', 'pv-ql-note', 'Tightening each answer…'); m.appendChild(note);
    ui.log.appendChild(m);
    let up = m.previousElementSibling; while (up && !up.classList.contains('user')) up = up.previousElementSibling;
    scrollToMsg(up || m);
    S.history.push({ q: question, a: `Listed management's answers on ${callLabel(call)}.` }); if (S.history.length > 6) S.history.shift();
    // AI summaries replace the local ones in place, without waiting to show the list
    summariseAnswers(items, call, ctrl && ctrl.signal).then((sum) => {
      sum.forEach((t, i) => { if (t && cells[i]) cells[i].textContent = t; });
      note.remove();
    });
    return true;
  }

  // a readable version of one long turn when the AI isn't available: the sentences that ask something, in order
  function shortQuestion(t) {
    const sents = t.split(/(?<=[.?!])\s+(?=[A-Z"“(])/);
    const asks = sents.filter((x) => /\?/.test(x) || /\b(my (?:first |second |third |next |last )?question|wanted to (?:ask|understand|check|know)|could you|can you|would you|if you could|help us understand|any (?:colour|color|sense|update)|how (?:should|do|does|is|are|much)|what (?:is|are|was|will)|why)\b/i.test(x));
    let out = (asks.length ? asks : sents.slice(0, 2)).join(' ');
    if (out.length > 420) out = out.slice(0, 420).replace(/\s+\S*$/, '') + '…';
    return out;
  }

  // ask the Worker to shorten each analyst turn into a clean question (same count, same order) — optional polish
  async function polishQuestions(groups, call, signal) {
    const items = []; groups.forEach((g, gi) => g.items.forEach((t, ti) => items.push({ gi, ti, who: g.who, text: t.slice(0, 1600) })));
    const out = groups.map((g) => g.items.map(() => null));
    // v27: all batches at once (they used to run one after another)
    const starts = []; for (let b = 0; b < items.length; b += 18) starts.push(b);
    await Promise.all(starts.map(async (b) => {
      const batch = items.slice(b, b + 18);
      try {
        const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 40000);
        const onAbort = () => ctrl.abort(); if (signal) signal.addEventListener('abort', onAbort);
        const res = await fetch(WORKER + '/qlist', { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol: S.sym, call: call.x.period_label || call.x.title || '', items: batch.map((x) => ({ who: x.who, text: x.text })) }) })
          .finally(() => { clearTimeout(tm); if (signal) signal.removeEventListener('abort', onAbort); });
        if (!res.ok) return;                                       // old Worker / no AI: keep the exact wording
        const j = await res.json();
        if (!j || !Array.isArray(j.questions) || j.questions.length !== batch.length) return;
        batch.forEach((x, k) => { const q = j.questions[k]; const arr = (Array.isArray(q) ? q : [q]).map((z) => String(z || '').trim()).filter(Boolean); if (arr.length) out[x.gi][x.ti] = arr; });
      } catch (e) { /* keep the local wording */ }
    }));
    return out;
  }
  function callLabel(c) { return c.x.period_label ? `${/^\s*period/i.test(c.x.period_label) ? 'the call for the ' + c.x.period_label : 'the ' + c.x.period_label + ' call'}` : 'the latest con call'; }
  async function listCallQuestions(question, lang, ctrl, forced) {
    const call = forced && callList()[forced - 1] ? { x: callList()[forced - 1], rank: forced } : pickCall(question); if (!call) return false;
    const groups = extractQuestions(call.rank);
    if (!groups.length) return false;                                // unusual layout: let the normal search answer
    S.lastListCall = call; S.lastWasList = true;
    // v27: the list appears at once (each question shortened locally); the AI's cleaner wording replaces it in place
    const polished = groups.map((g) => g.items.map(() => null)), uls = [];
    const nQ = groups.reduce((a, g) => a + g.items.length, 0);
    const m = h('div', 'pv-msg bot answer pv-qlist');
    const when = call.x.filed ? ` (filed ${call.x.filed})` : '';
    const head = `${groups.length} analyst${groups.length === 1 ? '' : 's'} asked questions on ${companyName()}’s ${callLabel(call).replace(/^the /, '')}${when}. Here is every question, in the order it was asked:`;
    m.appendChild(h('p', 'pv-spoken', head));
    const ol = h('ol', 'pv-ql');
    groups.forEach((g, gi) => {
      const li = h('li', 'pv-ql-a');
      li.appendChild(h('div', 'pv-ql-who', g.who + (g.firm ? ' · ' + g.firm : '')));
      const ul = h('ul', 'pv-det'); uls.push(ul);
      g.items.forEach((t, ti) => (polished[gi][ti] || [shortQuestion(t)]).forEach((q) => ul.appendChild(h('li', null, q))));
      li.appendChild(ul);
      const d = h('details', 'pv-src'); d.appendChild(h('summary', null, 'Exact words'));
      g.items.forEach((t) => d.appendChild(h('blockquote', null, t)));
      li.appendChild(d);
      ol.appendChild(li);
    });
    m.appendChild(ol);
    if (groups.silent && groups.silent.length) m.appendChild(h('p', 'pv-ql-note', `Also in the queue, but said their questions had already been answered: ${groups.silent.map((x) => x.who + (x.firm ? ' (' + x.firm + ')' : '')).join(', ')}.`));
    const foot = h('div', 'pv-ansfoot');
    if (/^https?:\/\//.test(call.x.url || '')) { const a = h('a', 'pv-link', 'Open the transcript ↗'); a.href = call.x.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; foot.appendChild(a); }
    const spoken = `${groups.length} analysts asked about ${nQ} questions on ${callLabel(call)}. I've listed every one of them, analyst by analyst.`;
    foot.appendChild(listenBtn(spoken, 'en', 'en'));
    m.appendChild(foot);
    // the other calls we hold: one tap lists their questions too
    const others = callList().map((x, i) => ({ x, rank: i + 1 })).filter((c) => c.rank !== call.rank);
    if (others.length) {
      const row = h('div', 'pv-ql-more'); row.appendChild(h('span', null, 'Other calls: '));
      others.forEach((c) => { const b = h('button', 'pv-chip', c.x.period_label || c.x.filed || `Call ${c.rank}`); b.type = 'button';
        b.addEventListener('click', () => ask(`List all the questions asked in the con call for ${c.x.period_label || c.x.filed || 'call ' + c.rank}`, { call: c.rank })); row.appendChild(b); });
      m.appendChild(row);
    }
    ui.log.appendChild(m);
    let q = m.previousElementSibling; while (q && !q.classList.contains('user')) q = q.previousElementSibling;
    scrollToMsg(q || m);
    S.history.push({ q: question, a: head.slice(0, 400) }); if (S.history.length > 6) S.history.shift();
    if (lang === 'en' || !lang) speak(spoken, false, 'en');
    const ansBtn = h('button', 'pv-chip', 'What did management answer?'); ansBtn.type = 'button';
    ansBtn.addEventListener('click', () => ask('What answers did management give to these questions?'));
    m.insertBefore(ansBtn, foot);
    polishQuestions(groups, call, ctrl && ctrl.signal).then((pol) => {
      groups.forEach((g, gi) => { const ul = uls[gi]; if (!ul) return; ul.textContent = '';
        g.items.forEach((t, ti) => (pol[gi][ti] || [shortQuestion(t)]).forEach((q) => ul.appendChild(h('li', null, q)))); });
    });
    return true;
  }

  /* ---------------------------------------------------------------- v16: no con call found → search again */
  function noCallReply() {
    const m = h('div', 'pv-msg bot');
    m.appendChild(h('p', 'pv-spoken', `I couldn’t find a conference-call transcript for ${companyName()} yet. The company may not have filed one on NSE / BSE / SEC or its website, or the earlier search missed it.`));
    const row = h('div', 'pv-ansfoot');
    const b = h('button', 'pv-retry-btn', '🔍 Search again for con calls'); b.type = 'button';
    b.addEventListener('click', () => searchCallsAgain());
    row.appendChild(b); m.appendChild(row);
    m.appendChild(h('p', 'pv-ql-note', 'Meanwhile you can still ask about the annual report.'));
    ui.log.appendChild(m); scrollLog();
  }
  async function searchCallsAgain() {
    const sym = S.sym; if (!sym || S.callSearch) return;
    const token = S.loadToken;
    S.callSearch = true; document.querySelectorAll('.pv-retry-btn').forEach((x) => { x.disabled = true; });
    addBotNote(`Searching again for ${companyName()}’s conference calls — this usually takes 2–6 minutes. You can keep asking about the annual report meanwhile.`);
    const since = Date.now();
    const p = await requestPrepare(sym, true);
    const done = (t) => { S.callSearch = false; document.querySelectorAll('.pv-retry-btn').forEach((x) => { x.disabled = false; }); if (t) addBotNote(t); };
    if (token !== S.loadToken) { S.callSearch = false; return; }
    if (!p.ok) return done(p.error === 'not_configured' ? 'The search isn’t available right now. Please try again later.' : p.error === 'rate_limited' || p.error === 'busy' ? 'Lots of searches are running right now — please try again in a few minutes.' : 'I couldn’t start the search just now — please try again.');
    const tick = async () => {
      if (token !== S.loadToken) { S.callSearch = false; return; }
      if (Date.now() - since > POLL_MAX_MS) return done('The search is taking longer than expected. Try again in a little while.');
      const x = await fetchReport(sym);
      if (token !== S.loadToken) { S.callSearch = false; return; }
      const stamp = x.data ? Date.parse(x.data.checked_at || x.data.prepared_at || 0) : 0;
      if (x.state === 'ready' && stamp > since - 60000) {
        S.report = x.data; S.index = buildIndex(x.data.chunks); setStatus('ready');
        const n = callList().length;
        if (n) {
          done();
          const m = h('div', 'pv-msg bot'); m.appendChild(h('p', 'pv-spoken', `Found ${n} conference-call transcript${n === 1 ? '' : 's'} for ${companyName()} (latest: ${callList()[0].period_label || callList()[0].filed || 'most recent'}).`));
          if (S.lastAsked && CALL_RE.test(S.lastAsked)) { const b = h('button', 'pv-chip', 'Ask again: ' + S.lastAsked); b.type = 'button'; b.addEventListener('click', () => ask(S.lastAsked)); m.appendChild(b); }
          ui.log.appendChild(m); scrollLog();
        } else { done(); noCallReply(); ui.log.lastElementChild.querySelector('.pv-spoken').textContent = `I searched again but still couldn’t find a conference-call transcript for ${companyName()}. It may not have been published yet.`; }
        return;
      }
      if (x.state === 'failed' && Date.parse(x.data.prepared_at || 0) > since - 60000) return done('The search ran into a problem this time. Please try again later.');
      S.callTimer = setTimeout(tick, POLL_MS);
    };
    S.callTimer = setTimeout(tick, Math.min(POLL_MS, 10000));
  }

  /* ---------------------------------------------------------------- company-document loading / preparation */
  // one copy of the document file: the site's (GitHub Pages) or, v26, the repo's own (raw.githubusercontent.com),
  // which has a new file the moment the job saves it
  async function fetchReportFrom(base, sym, bust) {
    let res;
    const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 30000);
    try { res = await fetch(`${base}${encodeURIComponent(safeName(sym))}.json?t=${bust}`, { cache: 'no-cache', signal: ctrl.signal }); }
    catch (e) { clearTimeout(tm); return { state: 'error' }; }
    if (res.status === 404) { clearTimeout(tm); return { state: 'missing' }; }
    if (!res.ok) { clearTimeout(tm); return { state: 'error' }; }
    let j; try { j = await res.json(); } catch (e) { return { state: ctrl.signal.aborted ? 'error' : 'missing' }; } finally { clearTimeout(tm); }  // an HTML 404 page served with 200
    if (j && j.status === 'ready' && Array.isArray(j.chunks) && j.chunks.length) return { state: 'ready', data: j };
    if (j && j.status === 'failed') return { state: 'failed', data: j };
    return { state: 'missing' };
  }
  const isFull = (r) => r.state === 'ready' && !(r.data.partial && r.data.report && r.data.report.pending);
  async function fetchReport(sym, polling) {
    const site = polling && REPORTS_RAW ? null : await fetchReportFrom(REPORTS, sym, Math.floor(Date.now() / 60000));
    if (site && (isFull(site) || !REPORTS_RAW)) return site;
    const raw = REPORTS_RAW ? await fetchReportFrom(REPORTS_RAW, sym, Date.now()) : null;
    if (!site) return raw;
    // the newer of the two: a complete file beats a partial one, a ready one beats missing / failed
    const score = (r) => (!r ? -1 : isFull(r) ? 3 : r.state === 'ready' ? 2 : r.state === 'failed' ? 1 : 0);
    return score(raw) > score(site) ? raw : site;
  }
  async function requestPrepare(sym, force) {
    try {
      const res = await fetch(WORKER + '/prepare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbol: sym, force: !!force }) });
      if (res.ok) return { ok: true };
      let j = {}; try { j = await res.json(); } catch (e) { /* ignore */ }
      return { ok: false, error: j.error || String(res.status), status: j.status, minutes: j.retry_minutes };
    } catch (e) { return { ok: false, error: 'network' }; }
  }
  function stopPolling() { if (S.pollTimer) { clearTimeout(S.pollTimer); S.pollTimer = null; } }

  async function ensureReport(force) {
    const sym = S.sym; if (!sym) return;
    const token = ++S.loadToken; stopPolling();
    setStatus('checking');
    // v21: quick mode — while the annual report loads (or is prepared for the first time), answer from the company's
    // financials on its screener.in page, which the dashboard has already read
    useQuick(token);
    const r = await fetchReport(sym);
    if (token !== S.loadToken) return;
    if (isFull(r)) return adopt(r.data);
    if (r.state === 'ready') { adoptPartial(r.data); return waitForFull(token, Date.now()); }   // con calls ready, annual report still being read
    await useQuick(token);
    if (token !== S.loadToken) return;
    if (r.state === 'error') return setStatus('error');
    if (r.state === 'failed' && !force) return setStatus('failed', r.data);
    // missing (or a retry after a failure): ask the Worker to start the GitHub Actions job, then wait for the file
    const since = Date.now();
    const p = await requestPrepare(sym, force || r.state === 'failed');
    if (token !== S.loadToken) return;
    if (!p.ok) {
      if (p.error === 'not_configured') return setStatus('unconfigured');
      if (p.error === 'rate_limited') return setStatus('limit', p);
      if (p.error === 'busy') return setStatus('busy', p);
      if (p.error === 'dispatch_failed') return setStatus('setup', p);
      return setStatus('error');
    }
    setStatus('preparing', { since });
    waitForFull(token, since);
  }
  // keep checking until the complete bundle (annual report + con calls) is there; con calls are used as soon as they land
  function waitForFull(token, since) {
    const sym = S.sym;
    const tick = async () => {
      if (token !== S.loadToken) return;
      if (Date.now() - since > POLL_MAX_MS) return setStatus(S.partial ? 'ready' : 'slow');
      const x = await fetchReport(sym, true);
      if (token !== S.loadToken) return;
      if (isFull(x)) return adopt(x.data);
      if (x.state === 'ready' && !S.partial) adoptPartial(x.data);
      else if (x.state === 'failed' && Date.parse(x.data.prepared_at || 0) > since - 120000) return setStatus('failed', x.data);
      else if (!S.partial) setStatus('preparing', { since });
      S.pollTimer = setTimeout(tick, pollGap(since));
    };
    S.pollTimer = setTimeout(tick, POLL_FAST_MS);
  }
  // v26: the con calls arrived first — answer from them (plus the screener figures) while the annual report is read
  function adoptPartial(data) {
    const quick = S.quick && S.report ? S.report.chunks.filter((c) => c.doc_type === 'financials') : [];
    S.report = { ...data, chunks: data.chunks.concat(quick) }; S.index = buildIndex(S.report.chunks);
    S.quick = false; S.partial = true;
    setStatus('partial');
    renderChips();
    if (S.pending) { const q = S.pending; S.pending = null; setTimeout(() => ask(q), 250); }
  }
  async function useQuick(token) {
    if (S.report && !S.quick) return false;
    if (S.quick) return true;
    const f = window.PlutusApp && window.PlutusApp.quickDocs;
    const d = f ? await f(S.sym) : null;
    if (!d || token !== S.loadToken || (S.report && !S.quick)) return false;
    S.report = { status: 'ready', quick: true, company: d.company, bundle_id: 'quick', transcripts: [], chunks: d.chunks,
      report: { form: 'Company financials', source: 'screener.in', url: d.url, page_kind: 'html' } };
    S.index = buildIndex(d.chunks); S.quick = true;
    setStatus(ui.status.dataset.s || 'checking', S.statusInfo);
    renderChips();
    if (S.pending && !CALL_RE.test(S.pending) && !wantsQuestionList(S.pending)) { const q = S.pending; S.pending = null; setTimeout(() => ask(q), 250); }
    return true;
  }
  function adopt(data) {
    const wasQuick = S.quick || S.partial; S.quick = false; S.partial = false;
    S.report = data; S.index = buildIndex(data.chunks);
    if (wasQuick && ui.log.querySelector('.pv-msg.user')) addBotNote('The annual report and conference calls are ready now — answers will use them from here on.');
    setStatus('ready');
    if (!S.greeted) {
      S.greeted = true;
      if (!SR && !(S.caps && S.caps.stt && canRecord())) addBotNote('Voice input isn’t available in this browser (try Chrome, Edge or Safari). You can still type, and I can read answers aloud.');
    }
     renderChips();
    if (S.pending) { const q = S.pending; S.pending = null; setTimeout(() => ask(q), 250); } // a question sent from the dashboard
    else if (S.startMicWhenReady && S.open) { S.startMicWhenReady = false; setTimeout(startListening, 60); }
  }

  /* ---------------------------------------------------------------- asking
     opts.source: 'mic' when the question was spoken; opts.lang: the language the Worker's /stt heard */
  function setReplyLang(code) {
    S.replyLang = code || '';
    if (!ui) return;
    const bar = ui.langbar; bar.textContent = '';
    bar.classList.toggle('hidden', !S.replyLang);
    if (!S.replyLang) return;
    bar.appendChild(document.createTextNode('Answering in '));
    bar.appendChild(h('b', null, langLabel(S.replyLang)));
    const x = h('button', 'pv-link', 'use the question’s language'); x.type = 'button';
    x.addEventListener('click', () => setReplyLang(''));
    bar.appendChild(document.createTextNode(' · ')); bar.appendChild(x);
  }
  async function ask(question, opts) {
    opts = opts || {};
    question = String(question || '').replace(/\s+/g, ' ').trim(); if (!question || S.busy) return;
    if (window.PlutusTrack) window.PlutusTrack('ask_text', S.page === 'stock' ? (S.sym || 'stock') : (S.page || '')); // v108: where, not what was asked
    if (onPage()) return pageAsk(question);
    unlockAudio(); stopSpeaking(); abortListening();
    // which language? (see "language (v11)" above)
    const req = requestedLang(question);
    const responseStyle = DETAIL_REQUEST_RE.test(question) ? 'detailed' : 'points';
    if (req) setReplyLang(req.code);
    let qLang = cleanCode(opts.lang) || '';
    if (!qLang && opts.source === 'mic' && S.micLang !== 'auto') qLang = S.micLang;   // the browser recognised it in the chosen language
    if (!qLang) qLang = detectLang(question);
    if (qLang === 'hi' && opts.source === 'mic' && S.micLang === 'hinglish') qLang = 'hinglish';
    const replyTo = () => S.replyLang || (S.answerPref !== 'auto' ? S.answerPref : qLang);
    let rLang = replyTo();
    if (qLang !== 'auto') S.lastLang = qLang;
    const userMsg = opts.again ? null : addUser(question, qLang);
    if (req && req.pure) {                                                         // only "answer in X": nothing new to answer …
      const last = S.lastAsked;
      if (last && S.report && !S.busy) {                                           // … so answer the last question again, in that language
        addBotNote(req.code ? `Answering that again in ${langLabel(req.code)}…` : 'Answering in the language of your question…');
        setTimeout(() => ask(last, { again: true }), 0);
      } else addBotNote(switchText(req.code));
      return;
    }
    if (!opts.again) S.lastAsked = question;
    if (!S.report) { addBotNote(msg('notReady', uiLangOf(rLang))); return; }
    // v16: con-call questions when no transcript is held → offer to search again
    const isList = wantsQuestionList(question), isAns = !isList && wantsAnswerList(question);
    if (!isList) S.lastWasList = false;
    S.qScope = scopeFor(question);
    // v55: any question that names the annual report (even one that also names the calls) waits for it — answering
    // from the con calls alone gave a weaker first answer than asking again a minute later
    if ((S.qScope === 'ar' || AR_NAMED_RE.test(question)) && !arReady() && S.report && (S.partial || S.quick)) {
      S.pending = question; if (S.pendingNoted !== question) { S.pendingNoted = question; addBotNote('The annual report is still loading — I’ll answer this from it as soon as it’s ready.'); } return;
    }
    if ((isList || CALL_RE.test(question) || S.qScope === 'cc') && !hasCalls()) {
      if (S.quick) { S.pending = question; addBotNote('The con-call transcripts are still loading — I’ll answer this as soon as they’re ready.'); return; }
      noCallReply(); return;
    }
    S.busy = true; S.phase = 'understanding'; ui.send.disabled = true; setOrb();
    const typing = addTyping();
    const rep = S.report.report || {};
    const ctrl = new AbortController(); S.askAbort = ctrl;
    const symAtStart = S.sym;
    const stale = () => symAtStart !== S.sym || ctrl.signal.aborted;
    try {
      // v16: "list all the questions asked in the con call" — answered from the whole transcript, not from excerpts
      if (isList || isAns) typing.remove();   // the list draws at once — no second "typing" box
      if (isList && await listCallQuestions(question, rLang, ctrl, opts.call)) return;
      if (isAns && hasCalls() && await listCallAnswers(question, rLang, ctrl)) return;
      if (stale()) return;
      // 1. understand. English: tidy the words (and, only if switched on, let the Worker rewrite the question — it costs
      //    tokens). Any other language: the Worker turns it into a clear English question + report search words, and
      //    reports the language (and any "answer in …" request it spotted).
      const tidy = qLang === 'en' ? (tidyQuestion(question) || question) : question;
      // v27: one AI round-trip less for typed English questions — the rewrite is kept for speech (messy wording),
      // follow-ups ("and why?" needs the earlier question) and other languages
      const needRefine = qLang !== 'en' || (USE_REFINE && (opts.source === 'mic' || FOLLOW_UP.test(question) || tokens(tidy).length < 3));
      const refined = needRefine ? await refineQuestion(tidy, ctrl.signal, qLang) : null;
      if (stale()) return;
      if (refined) {
        if (refined.reply_lang && !req && refined.reply_lang !== qLang) setReplyLang(refined.reply_lang);
        if (qLang === 'auto' && refined.lang) { qLang = refined.lang; S.lastLang = qLang; if (userMsg) userMsg.lang = htmlLang(qLang); }
        rLang = replyTo();
      }
      const q2 = refined ? refined.question : qLang === 'en' ? tidy : searchText(tidy);
      if (!isList && !isAns && refined && wantsQuestionList(q2)) {
        if (!hasCalls()) { typing.remove(); if (S.quick) { S.pending = question; addBotNote('The con-call transcripts are still loading — I’ll answer this as soon as they’re ready.'); return; } noCallReply(); return; }
        typing.remove();
        if (await listCallQuestions(q2, rLang, ctrl)) return;
      }
      if (refined && userMsg && !sameMeaning(q2, question)) addUnderstood(userMsg, q2);
      const pm = periodMismatch(question) || periodMismatch(q2);
      if (pm && MSG_LANGS.has(rLang)) { typing.remove(); addBotSimple(periodText(pm, rLang), rLang); return; }
      // 2. search the annual report and conference-call transcripts
      S.phase = 'searching'; setOrb();
      const followUp = FOLLOW_UP.test(question) || tokens(q2).length < 2;
      const prevQ = followUp && S.history.length ? S.history[S.history.length - 1].q : '';
      let excerpts = retrieve(q2, prevQ, refined);
      // quick mode (screener figures only): few, short chunks — always give the AI the overview and key ratios as well
      if (S.quick || (S.partial && !CALL_RE.test(question))) {
        const have = new Set(excerpts.map((e) => e.id));
        S.report.chunks.filter((c) => /^(Company overview|Key ratios)$/.test(c.section) && !have.has(c.id)).forEach((c) => excerpts.push({ id: c.id, section: c.section, tag: c.tag, page: c.page, page_kind: c.page_kind, document: c.document, doc_type: c.doc_type, document_date: c.document_date, text: c.text.slice(0, 1500) }));
      }
      // a question in another language that couldn't be translated: give the AI the document highlights to work from
      if (!excerpts.length && qLang !== 'en' && !refined) excerpts = retrieve('financial performance highlights revenue profit cash flow borrowings outlook risks', '', null);
      // v128: what the stock page shows comes first when the question is about it (a Key Number, a Business Metric …)
      const fromPage = pageExcerpts(q2 + ' ' + question, refined, 4);
      if (fromPage.length) excerpts = fromPage.concat(excerpts).slice(0, 16);
      if (!excerpts.length) { typing.remove(); addBotSimple(msg('notFound', uiLangOf(rLang)), uiLangOf(rLang)); return; }
      const history = followUp ? S.history.slice(-2) : [];
      // 3. write the answer (history only for follow-ups: a stand-alone question can then be served from the Worker's cache)
      S.phase = 'writing'; setOrb();
      const askBody = (strict) => JSON.stringify({ symbol: S.sym, question, responseStyle, lang: rLang, strict: !!strict, periodNote: pm ? periodNote(pm) : '', refined: { question: refined ? q2 : '', aspects: refined ? refined.aspects : [] }, history,
        excerpts: excerpts.map((e) => ({ id: e.id, section: e.section, page: e.page, page_kind: e.page_kind, document: e.document, doc_type: e.doc_type, document_date: e.document_date, text: fixRupee(e.text) })),
        meta: { company: S.report.company, bundle_id: S.report.bundle_id || '',
          report: { form: rep.form, period_label: rep.period_label, filed: rep.filed, source: rep.source },
          transcripts: (S.report.transcripts || []).slice(0, 8).map((x) => ({ title: x.title, period_label: x.period_label, filed: x.filed, source: x.source, source_id: x.source_id })) } });
      const post = async (strict) => {
        const r = await fetch(WORKER + '/ask', { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' }, body: askBody(strict) });
        let jj = null; try { jj = await r.json(); } catch (e) { /* ignore */ }
        return { res: r, j: jj };
      };
      let { res, j } = await post(false);
      // v12: the reply must be in the language asked for. Free models sometimes slip back into English (the report is in
      // English): if the answer's script / words don't match, ask once more with the rule made mandatory.
      if (res.ok && j && !stale() && wrongLanguage(j.spoken, rLang)) {
        S.phase = 'writing'; setOrb();
        const again = await post(true);
        if (again.res.ok && again.j && !wrongLanguage(again.j.spoken, rLang)) ({ res, j } = again);
      }
      typing.remove();
      if (stale()) return;
      if (!res.ok || !j) { addBotSimple(errorText(res.status, j && j.error, uiLangOf(rLang)), uiLangOf(rLang)); return; }
      if (!refined && userMsg && j.understood && !sameMeaning(j.understood, question)) addUnderstood(userMsg, j.understood);
      if (S.caps && S.caps.v < 11 && rLang !== 'en' && !S.oldWorkerNoted) {
        S.oldWorkerNoted = true;
        addBotNote('Answers in other languages aren’t available right now, so I’ll answer in English.');
      }
      // the language the answer is actually in: reported by the Worker (v11); an older Worker always answers in English
      const ansLang = cleanCode(j.lang) || (S.caps && S.caps.v >= 11 && rLang !== 'auto' ? rLang : 'en');
      finishAnswer(j, excerpts, q2, ansLang === 'auto' ? 'en' : ansLang, responseStyle);
    } catch (e) {
      typing.remove();
      if (e.name === 'AbortError' || stale()) return;
      addBotSimple(msg('reach', uiLangOf(rLang)), uiLangOf(rLang));
    } finally {
      typing.remove();
      if (S.askAbort === ctrl) {
        S.busy = false; S.phase = ''; S.askAbort = null; if (ui) ui.send.disabled = false; setOrb();
        if (S.pending && S.report) { const q = S.pending; S.pending = null; setTimeout(() => ask(q), 400); }
      }
    }
  }
  function finishAnswer(j, excerpts, q, lang, responseStyle) {
    ['spoken', 'detailed', 'understood'].forEach((k) => { if (typeof j[k] === 'string') j[k] = fixRupee(j[k]); });   // v119
    if (!j.style) j.style = responseStyle === 'detailed' ? 'detailed' : 'points';
    renderAnswer(j, excerpts, lang);
    S.history.push({ q, a: String(j.spoken || '').slice(0, 400) });
    if (S.history.length > 6) S.history.shift();
    const say = sayable(j, lang);
    if (say.text) speak(say.text, false, say.lang);
  }
  // what to read aloud: a romanised Indian-language answer (Hinglish …) comes with a native-script copy (j.voice) for the voice
  function sayable(j, lang) {
    if (j.voice) return { text: j.voice, lang: lang === 'hinglish' ? 'hi' : lang };
    if (lang === 'hinglish') return { text: j.spoken || '', lang: 'en' };
    return { text: j.spoken || '', lang };
  }
  function errorText(status, code, lang) {
    if (status === 429) return msg('rate', lang);
    if (code === 'not_configured') return msg('noKey', lang);
    if (status === 503) return msg('busy', lang);
    return msg('generic', lang);
  }
  // Ask a question from elsewhere on the page. Opens the panel; if the annual report is still
  // loading, or another answer is being written, the question waits and is asked as soon as Plutus is ready.
  function askWhenReady(q) {
    q = String(q || '').trim(); if (!q || !S.sym) return;
    if (!S.open) openPanel();
    if (S.report && !S.busy) { ask(q); return; }
    S.pending = q;
    if (!S.report) addBotNote('I’ll ask “' + q + '” as soon as the annual report and conference calls are ready.');
  }

  /* ---------------------------------------------------------------- speech out
     Two engines: "hd" (Worker /speak → natural audio, played in one <audio> element) and "device" (browser speech).
     If HD fails (not switched on, daily allowance used, network hiccup, autoplay blocked) the answer is read with the
     device voice instead, and HD is paused for a while so we don't keep asking. */
  let voicesCache = [], audioEl = null, audioUnlocked = false;
  function loadVoices() { try { voicesCache = window.speechSynthesis.getVoices() || []; } catch (e) { voicesCache = []; } }
  // the browser's speech recognition needs ONE language (it can't detect it): the one picked next to the mic, or with
  // 🌐 Auto (when the Worker's /stt isn't available) the last language the visitor used, else the browser's own language
  function recLang() {
    if (S.micLang !== 'auto') return (LL(S.micLang) || LANGS.en).sr;
    if (LL(S.lastLang)) return LL(S.lastLang).sr;
    const nav = String((navigator.languages || [navigator.language || ''])[0] || '').split('-')[0].toLowerCase();
    return LL(nav) ? LL(nav).sr : LANG;
  }
  const langOfLocale = (loc) => (Object.keys(LANGS).find((c) => c !== 'hinglish' && LANGS[c].sr === loc) || 'en');
  // device voices: Indian English first (Edge "Neerja / Prabhat Natural", Apple "Rishi / Isha / Veena", Android en-IN …),
  // and within that the most natural-sounding ones (Natural / Neural / Online, then Premium / Enhanced, then Google …)
  const isIndian = (v) => /en[-_]in\b/i.test(v.lang) || /\b(india|indian)\b/i.test(v.name);
  const quality = (v) => (/natural|neural|online/i.test(v.name) ? 0 : /premium|enhanced|siri/i.test(v.name) ? 1 : /google/i.test(v.name) ? 2 : v.localService === false ? 3 : 4);
  const rankVoice = (v) => (isIndian(v) ? 0 : 10) + quality(v);
  function englishVoices() { return voicesCache.filter((v) => /^en/i.test(v.lang)).sort((a, b) => rankVoice(a) - rankVoice(b) || a.name.localeCompare(b.name)); }
  // Hindi voices (Edge "Swara / Madhur Natural", Google "हिन्दी", Apple "Lekha", Android hi-IN …), most natural first
  function hindiVoices() { return voicesCache.filter((v) => /^hi/i.test(v.lang)).sort((a, b) => quality(a) - quality(b) || a.name.localeCompare(b.name)); }
  // any other language: voices whose language matches, the exact region first (e.g. ta-IN before ta-LK), most natural first
  const voiceBase = (lang) => { const x = LL(lang); return String((x && (x.dv || x.v)) || lang || 'en').split('-')[0].toLowerCase(); };
  function voicesFor(lang) {
    if (!lang || lang === 'en') return englishVoices();
    if (lang === 'hi' || lang === 'hinglish') return hindiVoices();
    const base = voiceBase(lang), region = String((LL(lang) && LL(lang).v) || '').toLowerCase();
    const norm = (v) => String(v.lang || '').toLowerCase().replace('_', '-');
    return voicesCache.filter((v) => norm(v).split('-')[0] === base)
      .sort((a, b) => (norm(a) === region ? 0 : 1) - (norm(b) === region ? 0 : 1) || quality(a) - quality(b) || a.name.localeCompare(b.name));
  }
  function pickVoice(lang) {
    if (lang && lang !== 'en' && lang !== 'hi') return voicesFor(lang)[0] || null;
    if (lang === 'hi') {
      if (S.devVoiceHi) { const saved = voicesCache.find((v) => (v.voiceURI === S.devVoiceHi || v.name === S.devVoiceHi) && /^hi/i.test(v.lang)); if (saved) return saved; }
      return hindiVoices()[0] || null;
    }
    if (S.devVoice) { const saved = voicesCache.find((v) => v.voiceURI === S.devVoice || v.name === S.devVoice); if (saved) return saved; }
    return englishVoices()[0] || null;
  }
  // what is read aloud: no citation tags / markdown, and money, years and abbreviations said the way an Indian listener expects
  function speechText(t, lang) {
    if (lang !== 'en' && lang !== 'hi' && lang !== 'mr') { // other languages: just the clean text (Gemini / the device voice normalise the rest)
      return String(t).replace(/\[S\d+\]/g, '').replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();
    }
    if (lang === 'hi' || lang === 'mr') {
      return String(t).replace(/\[S\d+\]/g, '').replace(/[*_`#]/g, '')
        .replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)))
        .replace(/₹\s?/g, 'रुपये ').replace(/\b(?:Rs\.?|INR)\s?(?=\d)/g, 'रुपये ').replace(/\$\s?(?=\d)/g, 'डॉलर ')
        .replace(/(\d)\s?(?:Cr|cr|crore)\b\.?/g, '$1 करोड़').replace(/(\d)\s?(?:lakh|lac)\b/gi, '$1 लाख')
        .replace(/(\d)\s?(?:bn|billion)\b/gi, '$1 बिलियन').replace(/(\d)\s?(?:mn|million)\b/gi, '$1 मिलियन')
        .replace(/\bFY\s?'?(\d{2,4})\b/g, 'वित्त वर्ष $1').replace(/(\d)\s?%/g, '$1 प्रतिशत').replace(/\s*&\s*/g, ' और ')
        .replace(/\s+/g, ' ').trim();
    }
    return String(t).replace(/\[S\d+\]/g, '').replace(/[*_`#]/g, '')
      .replace(/₹\s?/g, 'rupees ').replace(/\b(?:Rs\.?|INR)\s?(?=\d)/g, 'rupees ')
      .replace(/(\d)\s?(?:Cr|cr)\b\.?/g, '$1 crore').replace(/(\d)\s?(?:bn)\b/gi, '$1 billion').replace(/(\d)\s?(?:mn)\b/gi, '$1 million')
      .replace(/\bFY\s?'?(\d{2,4})\b/g, 'F Y $1').replace(/\bYoY\b/gi, 'year on year').replace(/\bQoQ\b/gi, 'quarter on quarter')
      .replace(/(\d)\s?%/g, '$1 percent').replace(/\bbps\b/gi, 'basis points').replace(/\s*&\s*/g, ' and ')
      .replace(/\s+/g, ' ').trim();
  }
  // split at sentence ends (a full stop followed by a space, so "1,234.5" stays whole), then group sentences up to max characters
  function sentences(t, max) {
    const parts = String(t).replace(/([.!?;।॥؟۔])\s+/g, '$1\u0001').replace(/([。！？])/g, '$1\u0001') // । = Hindi full stop, 。= Chinese / Japanese
      .split('\u0001').map((s) => s.trim()).filter(Boolean);
    const out = []; let cur = '';
    parts.forEach((p) => {
      if (cur && (cur + ' ' + p).length > max) { out.push(cur); cur = ''; }
      if (p.length > max) { p.split(/,\s+/).forEach((q) => { if (cur && (cur + ', ' + q).length > max) { out.push(cur); cur = ''; } cur = cur ? cur + ', ' + q : q; }); }
      else cur = cur ? cur + ' ' + p : p;
    });
    if (cur) out.push(cur);
    return out;
  }
  function silentWav() {
    const n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  function getAudio() { if (!audioEl && window.Audio) { audioEl = new Audio(); audioEl.preload = 'auto'; } return audioEl; }
  // Phones only let audio start from a tap. The first tap "unlocks" this audio element with a silent clip, so the
  // answer (which arrives a moment later) can then be played without another tap.
  function unlockAudio() {
    if (audioUnlocked || S.engine !== 'hd') return;
    const a = getAudio(); if (!a) return;
    try {
      a.src = silentWav(); audioUnlocked = true;
      const p = a.play(); if (p && p.catch) p.catch((e) => { if (e && e.name === 'NotAllowedError') audioUnlocked = false; });
    } catch (e) { audioUnlocked = false; }
  }
  const hdReady = () => S.engine === 'hd' && HD_ALLOWED && !!window.Audio && Date.now() >= S.hdBlockedUntil;
  // can the natural (Gemini) voice read this language? (a Worker older than v11 always reads English, so only English then)
  const hdCan = (lang) => lang === 'en' || (!!S.caps && S.caps.v >= 11 && !!LL(lang) && !!LL(lang).hd);

  async function fetchHD(text, signal, lang) {
    const res = await fetch(WORKER + '/speak', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, speaker: S.hdVoice, lang: (LL(lang) || LANGS.en).v }) });
    if (!res.ok) { let code = ''; try { code = (await res.json()).error; } catch (e) { /* ignore */ } throw errX(code || 'http', res.status); }
    if (!/^audio\//i.test(res.headers.get('Content-Type') || 'audio/')) throw errX('not_audio'); // e.g. an older Worker without /speak
    const blob = await res.blob();
    if (!blob.size) throw errX('empty');
    return blob;
  }
  function playBlob(blob, token) {
    const a = getAudio();
    if (S.audioUrl) { try { URL.revokeObjectURL(S.audioUrl); } catch (e) { /* ignore */ } }
    S.audioUrl = URL.createObjectURL(blob);
    return new Promise((resolve, reject) => {
      S.hdResolve = resolve;
      a.onended = () => { S.hdResolve = null; resolve(); };
      a.onerror = () => { S.hdResolve = null; reject(errX('decode')); };
      a.defaultPlaybackRate = S.rate; a.src = S.audioUrl; a.playbackRate = S.rate;
      const p = a.play();
      if (p && p.catch) p.catch((e) => { if (token !== S.speakToken) return; S.hdResolve = null; reject(errX(e && e.name === 'NotAllowedError' ? 'autoplay' : 'play')); });
    });
  }
  // The whole answer is read: it is split into groups of sentences; the next group is fetched while the current one plays.
  // If the HD voice fails part-way, the error carries the text not yet spoken (e.rest) so the device voice can finish it.
  async function speakHD(text, token, lang) {
    const parts = sentences(text, 420);
    const ctrl = new AbortController(); S.ttsAbort = ctrl;
    const load = (i) => { const p = fetchHD(parts[i], ctrl.signal, lang); p.catch(() => {}); return p; };
    let next = load(0);
    for (let i = 0; i < parts.length; i++) {
      let blob;
      try { blob = await next; } catch (e) { e.rest = parts.slice(i).join(' '); throw e; }
      if (token !== S.speakToken) return;
      next = i + 1 < parts.length ? load(i + 1) : null;
      try { await playBlob(blob, token); } catch (e) { e.rest = parts.slice(i).join(' '); throw e; }
      if (token !== S.speakToken) return;
    }
  }
  function noteHdFailure(e) {
    const code = (e && e.code) || '', st = (e && e.status) || 0;
    let why;
    if (code === 'not_configured' || code === 'not_audio') { S.hdBlockedUntil = Infinity; why = 'off'; }
    else if (code === 'tts_budget' || st === 429 && code !== 'rate_limited') { S.hdBlockedUntil = Date.now() + 30 * 60e3; why = 'limit'; }
    else if (code === 'rate_limited') { S.hdBlockedUntil = Date.now() + 60e3; why = 'busy'; }
    else if (code === 'autoplay') { S.hdBlockedUntil = Date.now() + 20e3; why = 'autoplay'; }
    else { S.hdBlockedUntil = Date.now() + 2 * 60e3; why = 'error'; }
    if (S.hdNoted !== why && ui) {
      S.hdNoted = why;
      addBotNote({ off: 'The natural Indian HD voice isn’t switched on for this site yet, so I’m using your device’s voice.',
        limit: 'The free natural-voice allowance for today is used up, so I’m using your device’s voice for now.',
        busy: 'The natural voice is busy for a moment, so I’m using your device’s voice.',
        autoplay: 'Your browser blocked automatic audio — tap Listen under an answer to hear it.',
        error: 'The natural voice isn’t available right now, so I’m using your device’s voice.' }[why]);
    }
    if (ui && !ui.set.classList.contains('hidden')) renderSettings();
  }
  function speakDevice(text, token, done, lang) {
    const chunks = sentences(text, 170); if (!chunks.length) { done(); return; }
    const voice = pickVoice(lang);
    // no voice on this device for the language: say so once (an English voice reading Tamil text is just noise)
    if (!voice && lang !== 'en' && lang !== 'hi') {
      if (!S.voiceNoted[lang]) { S.voiceNoted[lang] = true; addBotNote(`This device has no ${langName(lang)} voice, so I can’t read this answer aloud${hdCan(lang) ? '' : ' (the natural HD voice covers English and 10 Indian languages)'}. You can add one in your system’s language / speech settings.`); }
      done(); return;
    }
    chunks.forEach((c, i) => {
      const u = new SpeechSynthesisUtterance(c);
      u.lang = voice ? voice.lang : lang === 'hi' ? 'hi-IN' : LANG; if (voice) u.voice = voice; u.rate = S.rate;
      const end = () => { if (i === chunks.length - 1 && token === S.speakToken) done(); };
      u.onend = end; u.onerror = end; u.onboundary = () => Orb.pulse(0.9);
      window.speechSynthesis.speak(u);
    });
  }
  // lang: a language code ('en' Indian English, 'hi' Hindi, 'ta' Tamil …); the text must be in that language's own script
  function speak(text, force, lang) {
    if (!force && !S.speakOn) return;
    lang = cleanCode(lang) || 'en'; if (lang === 'hinglish' || lang === 'auto') lang = 'en';
    unlockAudio();
    stopSpeaking();
    const clean = speechText(text, lang); if (!clean) return;
    const token = ++S.speakToken;
    S.speaking = true; setOrb(); ui.stop.classList.remove('hidden');
    const finish = () => { if (token !== S.speakToken) return; S.speaking = false; ui.stop.classList.add('hidden'); setOrb(); };
    const device = (t) => { if (TTS) speakDevice(t || clean, token, finish, lang); else finish(); };
    if (hdReady() && hdCan(lang)) {
      speakHD(clean, token, lang).then(finish, (e) => {
        if (token !== S.speakToken) return;
        if (!(e && e.code === 'unsupported_lang')) noteHdFailure(e);
        device(e && e.rest);
      });
    } else device();
  }
  function stopSpeaking() {
    S.speakToken++;
    if (S.ttsAbort) { try { S.ttsAbort.abort(); } catch (e) { /* ignore */ } S.ttsAbort = null; }
    if (audioEl) { audioEl.onended = null; audioEl.onerror = null; try { audioEl.pause(); } catch (e) { /* ignore */ } }
    if (S.hdResolve) { const r = S.hdResolve; S.hdResolve = null; r(); }
    if (TTS) { try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
    S.speaking = false; if (ui) { ui.stop.classList.add('hidden'); setOrb(); }
  }

  /* ---------------------------------------------------------------- speech in */
  /* Patient listening (v8). The old version used one-shot recognition, which the browser ends after well under a second of
     silence, so a thinking pause cut the question off. Now:
       • recognition runs in continuous mode, and if the browser still ends it by itself (Safari, Android, network blips)
         it is quietly restarted, keeping everything heard so far;
       • a silence timer decides when the question is finished: it restarts on every word, and fires only after a real
         pause (Short 1.5 s / Normal 2.6 s / Long 4.2 s — ⚙ settings). Before the first word Plutus waits 9 s;
       • tapping the mic or the orb again sends at once.  The transcript builds up live in the text box. */
  const joinText = (a, b) => { a = (a || '').trim(); b = (b || '').trim(); return a && b ? a + ' ' + b : a || b; };
  function mergeFinal(acc, t) {
    t = (t || '').trim(); if (!t) return acc; if (!acc) return t;
    const A = acc.toLowerCase(), T = t.toLowerCase();
    if (T.startsWith(A)) return t;    // Android Chrome repeats the whole utterance so far in each new result
    if (A.endsWith(T)) return acc;    // exact repeat
    return acc + ' ' + t;
  }
  const MIC_ERRORS = {
    'not-allowed': 'The microphone is blocked for this site. Click the 🔒 (or ⓘ) icon at the left of the web address → Microphone → Allow, then tap the mic again. In the installed app: ⋮ menu → App info → Permissions.',
    'service-not-allowed': 'The microphone is blocked for this site. Click the 🔒 (or ⓘ) icon at the left of the web address → Microphone → Allow, then tap the mic again.',
    'network': 'Voice recognition needs an internet connection. You can type instead.',
    'audio-capture': 'I couldn’t find a microphone.',
    'language-not-supported': 'Voice recognition for this language isn’t available in this browser. You can type instead.'
  };
  const micErr = (code) => (code === 'language-not-supported'
    ? `Speech recognition for ${langLabel(langOfLocale(recLang()))} isn’t available in this browser. Pick another language next to the mic${S.caps && S.caps.stt ? ' (or 🌐 Auto)' : ''}, or type — every language works when typed.`
    : MIC_ERRORS[code] || '');
  function setMicUi(on) {
    ui.mic.classList.toggle('on', on); ui.mic.setAttribute('aria-pressed', on ? 'true' : 'false');
    ui.mic.title = on ? 'Done — send my question now' : 'Ask by voice'; ui.mic.setAttribute('aria-label', ui.mic.title);
    ui.input.placeholder = on ? (S.micLang === 'hi' ? 'सुन रहा हूँ… बोलिए' : S.micLang === 'hinglish' ? 'Sun raha hoon… boliye' : S.listen && S.listen.mode === 'rec' ? 'Listening… speak in any language' : 'Listening… speak when ready') : ui.placeholder;
  }
  function startListening() {
    unlockAudio();
    stopSpeaking(); // tapping the mic interrupts Plutus
    if (S.listening) { finishListening(true, true); return; } // second tap = "I'm done, send it"
    if (onPage()) { if (liveCan()) startLive(); else addBotNote('Type your question below — the live voice isn’t available right now.'); return; }
    if (!S.report || S.busy || S.transcribing) { if (!S.report) addBotNote(msg('notReady', uiLangOf(S.micLang))); return; }
    if (useRecorder()) { startRecording(); return; }            // v11: 🌐 Auto — the Worker detects the spoken language
    if (!SR) { addBotNote('Voice input isn’t available in this browser (try Chrome, Edge or Safari). Type your question instead — any language works.'); ui.input.focus(); return; }
    // v38: no note here any more — the mic simply listens in the language shown next to it
    const L = { committed: '', cur: '', heard: false, started: Date.now(), timer: 0, rec: null, done: false, fatal: false, errNote: '', quickEnds: 0, recStarted: 0 };
    S.listen = L; S.listening = true;
    ui.input.value = ''; setMicUi(true); setOrb();
    armSilence(L);
    openRec(L);
  }
  function openRec(L) {
    if (!L.warmed && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {   // v12: opens the mic with noise suppression on
      L.warmed = true;
      navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS }).then((st) => { L.np = st; if (L.done) st.getTracks().forEach((t) => t.stop()); }, () => {});
    }
    let rec;
    try { rec = new SR(); } catch (e) { L.errNote = 'I couldn’t start the microphone.'; L.fatal = true; endListen(L); return; }
    L.rec = rec; L.recStarted = Date.now();
    rec.lang = recLang(); rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onsoundstart = () => Orb.pulse(0.5);
    rec.onspeechstart = () => { Orb.pulse(0.85); armSilence(L); };
    rec.onresult = (e) => {
      if (L.done || S.listen !== L) return;
      let fin = '', interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i], t = r && r[0] ? r[0].transcript : '';
        if (r.isFinal) fin = mergeFinal(fin, t); else interim = joinText(interim, t);
      }
      L.cur = joinText(fin, interim);
      const text = joinText(L.committed, L.cur);
      if (text) {
        Orb.pulse(0.6 + Math.random() * 0.35); // words are arriving: the orb surges
        ui.input.value = text;
        if (!L.heard) { L.heard = true; setOrb(); }
      }
      armSilence(L);
    };
    rec.onerror = (e) => {
      if (S.listen !== L) return;
      if (e.error === 'no-speech' || e.error === 'aborted') return; // the silence timer decides when to stop
      L.errNote = micErr(e.error); L.fatal = true;
    };
    rec.onend = () => {
      if (S.listen !== L || L.done) return;
      L.committed = joinText(L.committed, L.cur); L.cur = '';
      if (L.fatal) { endListen(L); return; }
      // the browser stopped by itself: listen again (but don't spin if it keeps ending instantly)
      L.quickEnds = Date.now() - L.recStarted < 600 ? L.quickEnds + 1 : 0;
      if (L.quickEnds >= 3 || Date.now() - L.started > LISTEN_MAX_MS) { finishListening(true); return; }
      openRec(L);
    };
    try { rec.start(); } catch (e) { L.errNote = 'I couldn’t start the microphone.'; L.fatal = true; endListen(L); }
  }
  function endListen(L) { // a microphone problem: send what was heard (if anything) and explain
    const note = L.errNote;
    finishListening(L.heard);
    if (note) addBotNote(note);
  }
  function armSilence(L) {
    clearTimeout(L.timer);
    L.timer = setTimeout(() => {
      if (S.listen !== L || L.done) return;
      if (!L.heard && !joinText(L.committed, L.cur)) { finishListening(false); addBotNote('I didn’t hear anything — tap the mic and try again.'); return; }
      finishListening(true);
    }, L.heard ? WAITS[S.wait] : FIRST_WORD_MS);
  }
  // send = true: the question is complete, ask it. send = false: stop and leave any words in the box to edit.
  // explicit = the visitor tapped "send" (a recording is then sent even if the loudness detector heard nothing)
  function finishListening(send, explicit) {
    const L = S.listen; if (!L) return;
    L.done = true; clearTimeout(L.timer); clearInterval(L.timer); S.listen = null; S.listening = false;
    if (L.mode === 'rec') {
      if (ui) { setMicUi(false); setOrb(); }
      const go = send && (L.heard || (explicit && Date.now() - L.started > 900));
      if (L.mr && L.mr.state !== 'inactive') {
        L.mr.onstop = () => { stopStream(L); if (go) transcribe(new Blob(L.chunks, { type: L.mr.mimeType || 'audio/webm' })); };
        try { L.mr.stop(); } catch (e) { stopStream(L); }
      } else stopStream(L);
      return;
    }
    if (L.rec) { const r = L.rec; r.onresult = r.onend = r.onerror = r.onspeechstart = r.onsoundstart = null; try { r.abort(); } catch (e) { /* ignore */ } }
    if (L.np) { try { L.np.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ } }
    const text = joinText(L.committed, L.cur);
    if (ui) { setMicUi(false); setOrb(); }
    if (send && text) { ui.input.value = ''; ask(text, { source: 'mic' }); }
  }
  function stopListening() { finishListening(true, true); }
  function abortListening() { finishListening(false); }

  /* v11: 🌐 Auto — the recording is sent to the Worker's /stt (Whisper), which works out the language by itself, so the
     visitor never has to pick one. A small voice-activity detector (the microphone's loudness, via Web Audio) decides
     when the question has started and ended, with the same "wait after you stop talking" setting as before.
     Used when the mic is on 🌐 Auto (or the browser has no speech recognition at all) and the Worker offers /stt. */
  const REC_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
  /* v12 — noise cancellation, in three layers:
       1. the browser's own processing, asked for as strongly as each browser allows (noise suppression, echo
          cancellation, automatic gain; Chrome's extra "goog" filters where they exist), mono;
       2. a speech-band filter on the recording (Web Audio): a high-pass at 90 Hz removes rumble, fans, traffic and desk
          knocks; a low-pass at 7.6 kHz removes hiss; a gentle compressor evens out loud and quiet words;
       3. a noise gate driven by the voice-activity detector: between words the recording is turned right down, so
          background chatter, keyboard clicks and hum don't reach the speech recogniser (or confuse it into inventing words).
     The speech recogniser (Whisper) gets the cleaned recording. If Web Audio isn't available, the raw mic is used. */
  const MIC_CONSTRAINTS = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
    googNoiseSuppression: true, googHighpassFilter: true, googEchoCancellation: true, googAutoGainControl: true, googTypingNoiseDetection: true,
    voiceIsolation: true };
  function cleanChain(L) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !window.MediaStreamAudioDestinationNode && !(AC.prototype && AC.prototype.createMediaStreamDestination)) return null;
      const ctx = L.ctx || (L.ctx = new AC());
      const src = ctx.createMediaStreamSource(L.stream);
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90; hp.Q.value = 0.7;
      const hum = ctx.createBiquadFilter(); hum.type = 'notch'; hum.frequency.value = 50; hum.Q.value = 8;      // mains hum (India: 50 Hz)
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7600; lp.Q.value = 0.7;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -28; comp.knee.value = 12; comp.ratio.value = 3.5; comp.attack.value = 0.004; comp.release.value = 0.2;
      const gate = ctx.createGain(); gate.gain.value = 0.25;                     // opened by the voice detector (see startRecording)
      src.connect(hp); hp.connect(hum); hum.connect(lp); lp.connect(comp); comp.connect(gate);
      const dest = ctx.createMediaStreamDestination(); gate.connect(dest);
      L.gate = gate;
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {});
      return { out: dest.stream, tail: comp };
    } catch (e) { return null; }
  }
  // the noise gate: fully open while someone is speaking (and for a moment after), turned down in between
  function setGate(L, open) {
    if (!L.gate || !L.ctx) return;
    const g = L.gate.gain, t = L.ctx.currentTime;
    try { g.cancelScheduledValues(t); g.setTargetAtTime(open ? 1 : 0.12, t, open ? 0.015 : 0.25); } catch (e) { g.value = open ? 1 : 0.12; }
  }
  const canRecord = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  // v12: whenever the Worker offers speech-to-text — it hears the cleaned-up (noise-reduced) recording, and also
  // detects the language — not only in 🌐 Auto. The browser's own recognition (no noise control) is the fallback.
  const useRecorder = () => canRecord() && !!S.caps && !!S.caps.stt;
  function stopStream(L) {
    try { if (L.stream) L.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
    try { if (L.ctx && L.ctx.state !== 'closed') L.ctx.close(); } catch (e) { /* ignore */ }
  }
  async function startRecording() {
    const L = { mode: 'rec', heard: false, started: Date.now(), done: false, chunks: [], stream: null, mr: null, ctx: null, timer: 0, lastVoice: 0, floor: 0, n: 0 };
    S.listen = L; S.listening = true;
    ui.input.value = ''; setMicUi(true); setOrb();
    try {
      L.stream = await navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS });
    } catch (e) {
      const blocked = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      finishListening(false);
      addBotNote(blocked ? MIC_ERRORS['not-allowed'] : MIC_ERRORS['audio-capture']);
      return;
    }
    if (S.listen !== L || L.done) { stopStream(L); return; }        // cancelled while the browser asked for permission
    const type = REC_TYPES.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch (e) { return false; } });
    const clean = cleanChain(L);                                    // v12: noise-reduced copy of the mic (falls back to the raw mic)
    try { L.mr = new MediaRecorder(clean ? clean.out : L.stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined); }
    catch (e) { stopStream(L); finishListening(false); addBotNote('I couldn’t start the microphone.'); return; }
    L.mr.ondataavailable = (e) => { if (e.data && e.data.size) L.chunks.push(e.data); };
    L.mr.start(250);
    try {
      if (!L.ctx) { const AC = window.AudioContext || window.webkitAudioContext; L.ctx = new AC(); }
      const an = L.ctx.createAnalyser();
      an.fftSize = 1024;
      if (clean) clean.tail.connect(an); else L.ctx.createMediaStreamSource(L.stream).connect(an);  // listen to the cleaned sound
      const buf = new Float32Array(an.fftSize);
      L.timer = setInterval(() => {
        if (S.listen !== L || L.done) return;
        an.getFloatTimeDomainData(buf);
        let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length), now = Date.now();
        if (++L.n <= 6) { L.floor = Math.max(L.floor, rms); return; }          // the first ~0.3 s: the room's background noise
        const th = Math.max(0.014, L.floor * 2.6);                          // v12: a little stricter, so steady noise isn't taken for speech
        const voiced = rms > th;
        setGate(L, voiced || (L.heard && now - L.lastVoice < 450));
        if (voiced) {
          L.lastVoice = now;
          if (!L.heard) { L.heard = true; setOrb(); }
          Orb.pulse(Math.min(1, 0.45 + rms * 6));
        } else L.floor = L.floor * 0.97 + rms * 0.03;                       // follow slow changes in the background noise
        if (L.heard && now - L.lastVoice > WAITS[S.wait]) finishListening(true);
        else if (!L.heard && now - L.started > FIRST_WORD_MS) { finishListening(false); addBotNote('I didn’t hear anything — tap the mic and try again.'); }
        else if (now - L.started > LISTEN_MAX_MS) finishListening(true);
      }, 50);
    } catch (e) { L.heard = true; } // no Web Audio: the visitor taps the mic again to send
  }
  async function transcribe(blob) {
    if (!blob || blob.size < 1200) { addBotNote('I didn’t catch that — tap the mic and try again.'); return; }
    S.transcribing = true; setOrb();
    const hint = S.micLang !== 'auto' ? S.micLang : '';
    let j = null, status = 0;
    const ctrl = new AbortController(); S.sttAbort = ctrl; const conversationAtStart = S.conversationToken;
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(`${WORKER}/stt${hint ? '?hint=' + encodeURIComponent(hint) : ''}`, { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': (blob.type || 'audio/webm').split(';')[0] }, body: blob });
      status = res.status;
      try { j = await res.json(); } catch (e) { j = null; }
    } catch (e) { j = null; } finally { clearTimeout(t); }
    if (S.sttAbort !== ctrl || conversationAtStart !== S.conversationToken) return;
    S.sttAbort = null;
    S.transcribing = false; setOrb();
    if (j && typeof j.text === 'string') {
      const text = j.text.trim();
      if (!text) { addBotNote('I didn’t catch any words — tap the mic and try again.'); return; }
      ask(text, { source: 'mic', lang: j.lang || '' });
      return;
    }
    if ((j && j.error === 'not_configured') || status === 404) {
      if (S.caps) S.caps.stt = false; syncMicLang();
      if (!SR) addBotNote('Speech recognition isn’t available here — please type your question (any language works).');
      return;
    }
    if (status === 429) { addBotNote('You’re speaking quickly — give me a moment and try again.'); return; }
    // v43: the speech service is down → use the browser's own recognition from now on (Chrome, Edge, Safari)
    if (SR) { if (S.caps) S.caps.stt = false; syncMicLang(); addBotNote('I missed that one — tap the mic and say it again.'); return; }
    addBotNote('I couldn’t recognise that just now. Please try again, or type your question.');
  }

  /* ---------------------------------------------------------------- the orb (canvas animation)
     "Neural Dust" from the approved design preview: a living point cloud that breathes while idle,
     emits listening ripples, gathers tightly while thinking and disperses in speech-like waves while speaking.
     The renderer reads --accent, --accent-2 and --hi from css/style.css, so a theme switch changes the live
     canvas without a reload. It draws only while the panel is open and the tab is visible; reduced-motion users
     receive a still frame. The existing state controller and microphone pulse hooks remain unchanged. */
  const Orb = (function () {
    const TAU = Math.PI * 2;
    const MOODS = ['idle', 'listening', 'thinking', 'speaking'];
    const SPEED = { idle: 0.22, listening: 0.62, thinking: 1.85, speaking: 0.82 };
    const w = { idle: 1, listening: 0, thinking: 0, speaking: 0 };
    const dustSeeds = Array.from({ length: 120 }, (_, i) => ({
      a: (i * 2.399963 + Math.sin(i) * 0.12) % TAU,
      z: 1 - 2 * (i + 0.5) / 120,
      r: 0.25 + 0.75 * ((i * 47) % 101) / 100,
      s: 0.6 + ((i * 29) % 17) / 17
    }));
    let cv = null, g = null, cw = 0, ch = 0, dpr = 1, raf = 0, last = 0, t = 0;
    let mood = 'idle', energy = 0.18, level = 0, broken = false, ro = null, themeObserver = null;
    let paletteKey = '', paletteCache = null;
    const reduce = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
    const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a).toFixed(3)})`;

    function parseCssColor(value) {
      const v = String(value || '').trim();
      let m = v.match(/^#([\da-f]{3}|[\da-f]{6})$/i);
      if (m) {
        const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
      }
      m = v.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
      return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    }

    function palette() {
      const cs = getComputedStyle(document.documentElement);
      const raw = ['--accent', '--accent-2', '--hi'].map((name) => cs.getPropertyValue(name).trim());
      const key = raw.join('|');
      if (key !== paletteKey || !paletteCache) {
        const next = raw.map(parseCssColor);
        if (next.every(Boolean)) { paletteCache = { a: next[0], b: next[1], hi: next[2] }; paletteKey = key; }
      }
      return paletteCache;
    }

    function fit() {
      if (!cv) return;
      const nw = cv.clientWidth, nh = cv.clientHeight;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.round(nw * dpr), ph = Math.round(nh * dpr);
      if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
      cw = nw; ch = nh;
      if (!raf) still();
    }

    function mount(canvas) {
      cv = canvas; try { g = cv.getContext('2d'); } catch (e) { g = null; }
      if (!g) { broken = true; return; }
      if (window.ResizeObserver) { ro = new ResizeObserver(fit); ro.observe(cv); } else window.addEventListener('resize', fit);
      if (window.MutationObserver) {
        themeObserver = new MutationObserver(() => { paletteKey = ''; if (!raf && cv) still(); });
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
      }
      fit();
    }

    function stateEnergy() {
      const idle = 0.18 + 0.045 * Math.sin(t * 1.25);
      const listening = 0.46 + 0.22 * Math.pow(Math.sin(t * 2.7), 4) + 0.08 * Math.sin(t * 8.1) + 0.18 * level;
      const thinking = 0.68 + 0.08 * Math.sin(t * 5.5);
      const speaking = 0.52 + 0.21 * (0.5 + 0.5 * Math.sin(t * 5.1)) + 0.1 * Math.sin(t * 12.8) + 0.12 * level;
      return w.idle * idle + w.listening * listening + w.thinking * thinking + w.speaking * speaking;
    }

    function step(dt) {
      t += dt;
      const k = 1 - Math.exp(-dt * 5);
      MOODS.forEach((m) => { w[m] += ((m === mood ? 1 : 0) - w[m]) * k; });
      const target = stateEnergy();
      energy += (target - energy) * (1 - Math.exp(-dt * (target > energy ? 16 : 6)));
      level = Math.max(0, level - dt * 1.8);
    }

    function draw() {
      const p = palette();
      if (!g || !p || broken || cw < 8 || ch < 8) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, cw, ch);
      g.save(); g.translate(cw / 2, ch / 2); g.globalCompositeOperation = 'lighter';

      const base = Math.min(cw, ch) * 0.258;
      const R = base * (1 + energy * 0.086);
      const speed = MOODS.reduce((sum, m) => sum + w[m] * SPEED[m], 0);
      const rot = t * speed;
      const points = [];

      dustSeeds.forEach((d, i) => {
        const rr = Math.sqrt(1 - d.z * d.z);
        const a = d.a + rot * (0.35 + d.r * 0.24);
        const x = Math.cos(a) * rr * R * (0.55 + 0.45 * d.r);
        const y = d.z * R;
        const z = Math.sin(a) * rr;
        const speakingScatter = 1 + w.speaking * 0.16 * Math.sin(t * 7 + i);
        const thinkingGather = 1 - w.thinking * (0.24 - 0.18 * d.r);
        points.push({ x: x * speakingScatter * thinkingGather, y: y * speakingScatter * thinkingGather, z, d, i });
      });

      points.sort((a, b) => a.z - b.z).forEach((q) => {
        const c = q.i % 7 === 0 ? p.b : p.a;
        const alpha = 0.08 + 0.68 * (q.z + 1) / 2;
        const size = 0.35 + q.d.s * 1.05 + energy * 0.35;
        g.fillStyle = rgba(c, alpha);
        g.shadowColor = rgba(c, 0.85); g.shadowBlur = 3 + 4 * q.d.s;
        g.beginPath(); g.arc(q.x, q.y, size, 0, TAU); g.fill();
      });
      g.shadowBlur = 0;

      const coreRadius = R * (0.47 + energy * 0.086);
      const core = g.createRadialGradient(0, 0, 0, 0, 0, coreRadius);
      core.addColorStop(0, rgba(p.hi, 0.32));
      core.addColorStop(0.4, rgba(p.a, 0.12));
      core.addColorStop(1, rgba(p.a, 0));
      g.fillStyle = core; g.beginPath(); g.arc(0, 0, R * 0.56, 0, TAU); g.fill();

      if (w.listening > 0.01) {
        g.strokeStyle = rgba(p.b, 0.3 * w.listening); g.lineWidth = Math.max(0.7, R * 0.011);
        for (let i = 0; i < 2; i++) {
          g.beginPath(); g.arc(0, 0, R + 4 + i * 7.5 + (t * 11 % 7), 0, TAU); g.stroke();
        }
      }
      g.restore();
    }

    function still() {
      MOODS.forEach((m) => { w[m] = m === mood ? 1 : 0; });
      energy = stateEnergy();
      draw();
    }
    function loop(now) {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000)); last = now;
      try { step(dt); draw(); } catch (e) { broken = true; raf = 0; return; }
      raf = requestAnimationFrame(loop);
    }
    return {
      mount, fit,
      setMood(m) { if (MOODS.indexOf(m) < 0 || m === mood) return; mood = m; if (!raf && cv) still(); },
      pulse(v) { level = Math.max(level, Math.min(1, v)); },
      start() { if (raf || !cv || broken) return; fit(); if (reduce()) { still(); return; } last = performance.now(); raf = requestAnimationFrame(loop); },
      stop() { if (raf) cancelAnimationFrame(raf); raf = 0; },
      get mood() { return mood; }, get running() { return !!raf; }
    };
  })();

  /* ---------------------------------------------------------------- UI */
  const ICON = {
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-7-6 16-3-6-7-3z"/></svg>',
    sound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path class="pv-waves" d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/><path class="pv-slash" d="M4 4l16 16"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/></svg>',
    minimize: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16h12"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>'
  };
  function build() {
    const fab = h('button', 'pv-fab hidden'); fab.type = 'button'; fab.id = 'pvFab';
    fab.setAttribute('aria-haspopup', 'dialog'); fab.setAttribute('aria-expanded', 'false'); fab.setAttribute('aria-controls', 'pvPanel');
    fab.innerHTML = `<span class="pv-orb">${ICON.mic}</span><span class="pv-fab-t">Ask Plutus</span>`;
    const panel = h('section', 'pv-panel hidden'); panel.id = 'pvPanel'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Plutus voice assistant');
    panel.innerHTML =
      `<header class="pv-head"><div class="pv-title"><span class="pv-orb sm" id="pvOrb"></span><b>PLUTUS</b><span class="pv-sub">Annual report &amp; con calls</span></div>` +
      `<div class="pv-hbtns"><button type="button" class="pv-ib" id="pvSpeak" aria-pressed="true" aria-label="Mute bot" title="Mute bot">${ICON.sound}</button>` +
      `<button type="button" class="pv-ib" id="pvGear" aria-expanded="false" aria-controls="pvSet" aria-label="Voice settings" title="Voice settings">${ICON.gear}</button>` +
      `<button type="button" class="pv-ib" id="pvMin" aria-label="Minimize Plutus" title="Minimize">${ICON.minimize}</button>` +
      `<button type="button" class="pv-ib" id="pvClose" aria-label="Close and delete conversation" title="Close and delete conversation">${ICON.close}</button></div></header>` +
      `<div class="pv-set hidden" id="pvSet" role="group" aria-label="Voice settings"></div>` +
      `<div class="pv-status" id="pvStatus" role="status" aria-live="polite"></div>` +
      `<div class="pv-stage" id="pvStage" data-state="idle"><button type="button" class="pv-orbbtn" id="pvOrbBtn" aria-label="Ask by voice" title="Tap to ask by voice"><canvas id="pvCanvas" aria-hidden="true"></canvas></button>` +
      `<div class="pv-stage-txt" role="status" aria-live="polite"><b class="pv-stt" id="pvStTitle">Ready</b><span class="pv-sth" id="pvStHint"></span></div>` +
        `<button type="button" class="pv-live hidden" id="pvLive" title="A live voice conversation: just talk, interrupt any time"><span class="pv-live-dot" aria-hidden="true"></span>Talk to Plutus<span class="pv-live-tag">LIVE</span></button></div>` +
      `<div class="pv-livebar hidden" id="pvLiveBar" role="group" aria-label="Live conversation"><span class="pv-live-dot" aria-hidden="true"></span><span class="pv-live-st" id="pvLiveSt" role="status" aria-live="polite">Live</span>` +
        `<button type="button" class="pv-btn ghost hidden" id="pvLiveSkip">Skip intro</button><button type="button" class="pv-btn ghost" id="pvLiveMute" aria-pressed="false">Mute</button><button type="button" class="pv-btn" id="pvLiveEnd">End</button></div>` +
      `<div class="pv-langbar hidden" id="pvLangBar" role="status"></div>` +
      `<div class="pv-log" id="pvLog" aria-live="polite"></div>` +
      `<div class="pv-scope" id="pvScope" role="radiogroup" aria-label="Which documents to answer from">` +
        `<span class="pv-scope-k">Answer from</span>` +
        `<button type="button" role="radio" data-sc="all" aria-checked="true">All</button>` +
        `<button type="button" role="radio" data-sc="ar" aria-checked="false">Annual report</button>` +
        `<button type="button" role="radio" data-sc="cc" aria-checked="false">Con calls</button></div>` +
      `<div class="pv-chips" id="pvChips"></div>` +
      `<div class="pv-stoprow"><button type="button" class="pv-stop hidden" id="pvStop">${ICON.stop}<span>Stop speaking</span></button></div>` +
      `<form class="pv-form" id="pvForm" autocomplete="off"><button type="button" class="pv-mic" id="pvMic" aria-pressed="false" aria-label="Ask by voice" title="Ask by voice">${ICON.mic}</button>` +
      `<select class="pv-lang" id="pvLang" aria-label="Language you speak in" title="Language you speak in (for the mic)">${MIC_LANGS.map(([v, short]) => `<option value="${v}">${short}</option>`).join('')}</select>` +
      `<input id="pvInput" type="text" maxlength="600" placeholder="Ask about this stock, its annual report or con calls…" enterkeyhint="send" aria-label="Your question" />` +
      `<button type="submit" class="pv-send" id="pvSend" aria-label="Send">${ICON.send}</button></form>` +
      `<p class="pv-foot" id="pvFoot">Answers come only from the company’s latest annual report and con-call transcripts. Not investment advice.</p>`;
    document.body.appendChild(fab); document.body.appendChild(panel);
    ui = { fab, panel, orb: $('#pvOrb', panel), sub: $('.pv-sub', panel), lang: $('#pvLang', panel), status: $('#pvStatus', panel), log: $('#pvLog', panel), chips: $('#pvChips', panel), form: $('#pvForm', panel),
      input: $('#pvInput', panel), mic: $('#pvMic', panel), send: $('#pvSend', panel), stop: $('#pvStop', panel), speak: $('#pvSpeak', panel), minimize: $('#pvMin', panel), close: $('#pvClose', panel),
      gear: $('#pvGear', panel), langbar: $('#pvLangBar', panel), set: $('#pvSet', panel), stage: $('#pvStage', panel), orbBtn: $('#pvOrbBtn', panel), canvas: $('#pvCanvas', panel), stTitle: $('#pvStTitle', panel), stHint: $('#pvStHint', panel), scope: $('#pvScope', panel),
      live: $('#pvLive', panel), liveBar: $('#pvLiveBar', panel), liveSt: $('#pvLiveSt', panel), liveSkip: $('#pvLiveSkip', panel), liveMute: $('#pvLiveMute', panel), liveEnd: $('#pvLiveEnd', panel) };
    ui.live.addEventListener('click', startLive);
    ui.liveEnd.addEventListener('click', stopLive);
    ui.liveMute.addEventListener('click', () => setLiveMuted(!L.muted));
    ui.liveSkip.addEventListener('click', () => { if (L.talk) L.talk.skipIntro(); });
    ui.placeholder = ui.input.placeholder;
    if (!SR && !canRecord()) { ui.mic.classList.add('off'); ui.mic.title = 'Voice input isn’t supported in this browser'; ui.lang.classList.add('hidden'); }
    syncMicLang();
    ui.lang.addEventListener('change', () => setMicLang(ui.lang.value));
    syncSpeakBtn();
    fab.addEventListener('click', () => (S.open ? minimizePanel() : openPanel(true)));
    ui.minimize.addEventListener('click', minimizePanel);
    ui.close.addEventListener('click', closePanel);
    ui.form.addEventListener('submit', (e) => {
      e.preventDefault(); const q = ui.input.value.replace(/\s+/g, ' ').trim(); if (!q) return;
      // v110: typing works during a voice conversation too — the question goes into the live session and Plutus answers out loud
      if (L.on && L.talk && L.talk.say && L.talk.say(q)) { ui.input.value = ''; addUser(q); if (window.PlutusTrack) window.PlutusTrack('ask_text', S.page === 'stock' ? (S.sym || 'stock') : (S.page || '')); return; }
      // v133: the live line is still opening (or waiting on the mic prompt): the question waits for it, so desktop and
      // phone get the same live answer — before, it went to the slower document-only answer path instead
      if (L.on && L.talk && L.talk.say) {
        ui.input.value = ''; const um = addUser(q); if (L.talk.skipMic) L.talk.skipMic();
        const t0 = Date.now(), tryIt = () => {
          if (!L.on) { um.remove(); ask(q); return; }
          if (L.talk.say(q)) { if (window.PlutusTrack) window.PlutusTrack('ask_text', S.page === 'stock' ? (S.sym || 'stock') : (S.page || '')); return; }
          if (Date.now() - t0 > 20000) { um.remove(); ask(q); return; }
          setTimeout(tryIt, 300);
        };
        setTimeout(tryIt, 300); return;
      }
      ui.input.value = ''; ask(q);
    });
    ui.mic.addEventListener('click', startListening);
    ui.orbBtn.addEventListener('click', () => { if (L.on) { if (L.state === 'intro') L.talk.skipIntro(); else setLiveMuted(!L.muted); return; } if (S.speaking) stopSpeaking(); else if (S.listening) stopListening(); else if (!S.busy) startListening(); });
    Orb.mount(ui.canvas); setOrb();
    ui.stop.addEventListener('click', stopSpeaking);
    ui.speak.addEventListener('click', () => setSpeakOn(!S.speakOn));
    ui.gear.addEventListener('click', () => toggleSettings());
    ui.chips.addEventListener('click', (e) => { const b = e.target.closest('button[data-q]'); if (b) ask(b.dataset.q); });
    ui.scope.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-sc]'); if (!b) return;
      if (b.dataset.sc === 'cc' && b.classList.contains('na')) { if (S.report) searchCallsAgain(); return; }
      if (b.classList.contains('pv-ld')) addBotNote(b.title + ' — I’ll use it as soon as it’s ready.');
      setScope(b.dataset.sc);
    });
    panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (!ui.set.classList.contains('hidden')) { toggleSettings(false); ui.gear.focus(); return; }
      closePanel(); ui.fab.focus();
    });
    // click outside the settings closes them (composedPath: the clicked button may already have been re-rendered away)
    panel.addEventListener('click', (e) => { const path = e.composedPath ? e.composedPath() : []; if (!ui.set.classList.contains('hidden') && !path.includes(ui.set) && !path.includes(ui.gear)) toggleSettings(false); });
    if (TTS) { loadVoices(); if (window.speechSynthesis.addEventListener) window.speechSynthesis.addEventListener('voiceschanged', () => { loadVoices(); if (!ui.set.classList.contains('hidden')) renderSettings(); }); }
  }
  // the language the visitor speaks in: picker next to the mic + ⚙ settings (kept in sync). Switching while listening restarts the mic.
  function setMicLang(v) {
    if (!MIC_LANGS.some((x) => x[0] === v)) return;
    S.micLang = v; store.set(K.mic, v); syncMicLang();
    if (S.listening) { abortListening(); setTimeout(startListening, 60); }
    if (ui && !ui.set.classList.contains('hidden')) renderSettings();
  }
  function syncMicLang() {
    if (!ui) return;
    if (ui.lang.value !== S.micLang) ui.lang.value = S.micLang;
    const full = (MIC_LANGS.find((x) => x[0] === S.micLang) || [])[2] || 'English';
    ui.lang.title = S.micLang === 'auto'
      ? (S.caps && S.caps.stt ? 'The mic detects the language you speak. Typed questions work in any language.' : `Auto: the mic listens for ${langLabel(langOfLocale(recLang()))} (the last language you used). Typed questions work in any language.`)
      : `The mic listens for ${full}. Typed questions work in any language.`;
    ui.lang.dataset.l = S.micLang;
  }
  function setSub() {
    if (!ui || !ui.sub) return;
    const c = window.__plutusCompany;
    if (onPage()) { ui.sub.textContent = S.page === 'screen' ? 'Screener · builds and runs screens for you' : 'Stress test · your portfolio’s results and what-ifs'; return; }
    ui.sub.textContent = c && c.symbol === S.sym && c.name ? `${c.name} · Annual report & con calls` : 'Annual report & con calls';
  }
  function setSpeakOn(on) {
    S.speakOn = !!on; store.set(K.speak, S.speakOn ? '1' : '0');
    if (!S.speakOn) stopSpeaking();
    syncSpeakBtn();
    if (ui && !ui.set.classList.contains('hidden')) renderSettings();
  }
  function syncSpeakBtn() {
    const label = S.speakOn ? 'Mute bot' : 'Unmute bot';
    ui.speak.setAttribute('aria-pressed', S.speakOn ? 'true' : 'false');
    ui.speak.setAttribute('aria-label', label); ui.speak.classList.toggle('muted', !S.speakOn); ui.speak.title = label;
  }

  /* ---- voice settings (⚙) ---- */
  function toggleSettings(force) {
    const open = typeof force === 'boolean' ? force : ui.set.classList.contains('hidden');
    ui.set.classList.toggle('hidden', !open); ui.gear.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) renderSettings();
  }
  function selectRow(label, options, current, onChange) {
    const row = h('div', 'pv-set-row'); const l = h('label', null, label); const id = 'pvSel' + Math.random().toString(36).slice(2, 7); l.htmlFor = id; row.appendChild(l);
    const sel = h('select'); sel.id = id;
    options.forEach(([val, txt]) => { const o = h('option', null, txt); o.value = val; if (val === current) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', () => onChange(sel.value)); row.appendChild(sel);
    return row;
  }
  function renderSettings() {
    const el = ui.set; el.textContent = '';
    const audio = h('div', 'pv-set-row'); audio.appendChild(h('div', 'pv-lbl', 'Read answers aloud'));
    const audioSeg = h('div', 'pv-seg'); audioSeg.setAttribute('role', 'group'); audioSeg.setAttribute('aria-label', 'Read answers aloud');
    [['on', 'On'], ['off', 'Muted']].forEach(([k, t]) => {
      const b = h('button', null, t); b.type = 'button'; b.setAttribute('aria-pressed', (S.speakOn ? 'on' : 'off') === k ? 'true' : 'false');
      b.addEventListener('click', () => setSpeakOn(k === 'on')); audioSeg.appendChild(b);
    });
    audio.appendChild(audioSeg); el.appendChild(audio);
    if (HD_ALLOWED) {
      const row = h('div', 'pv-set-row'); row.appendChild(h('div', 'pv-lbl', 'Voice type'));
      const seg = h('div', 'pv-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Voice type');
      [['hd', 'Natural (HD)'], ['device', 'This device']].forEach(([k, t]) => {
        const b = h('button', null, t); b.type = 'button'; b.setAttribute('aria-pressed', S.engine === k ? 'true' : 'false');
        b.addEventListener('click', () => { S.engine = k; store.set(K.engine, k); if (k === 'hd') { S.hdBlockedUntil = 0; S.hdNoted = ''; } renderSettings(); });
        seg.appendChild(b);
      });
      row.appendChild(seg); el.appendChild(row);
    }
    if (S.engine === 'hd') {
      el.appendChild(selectRow('Voice', HD_VOICES, S.hdVoice, (v) => { S.hdVoice = v; store.set(K.hd, v); }));
    } else {
      const vs = englishVoices();
      const cur = (pickVoice('en') || {}).voiceURI || '';
      const opts = vs.length ? vs.map((v) => [v.voiceURI, `${isIndian(v) ? '🇮🇳 ' : ''}${v.name} (${v.lang})`]) : [['', 'Default voice']];
      el.appendChild(selectRow('Voice', opts, cur, (v) => { S.devVoice = v; store.set(K.dev, v); }));
      const hv = hindiVoices();
      if (hv.length) el.appendChild(selectRow('Hindi voice', hv.map((v) => [v.voiceURI, `${v.name} (${v.lang})`]), (pickVoice('hi') || {}).voiceURI || '', (v) => { S.devVoiceHi = v; store.set(K.devHi, v); }));
    }
    // v11: the language you speak in (🌐 Auto = detected) and the language answers come back in
    const stt = !!(S.caps && S.caps.stt && canRecord());
    if (SR || stt) {
      el.appendChild(selectRow('I’ll speak in', MIC_LANGS.map(([k, , full]) => [k, k === 'auto' ? (stt ? '🌐 Auto-detect (any language)' : '🌐 Auto (my last / browser language)') : full]), S.micLang, (v) => setMicLang(v)));
    }
    el.appendChild(selectRow('Answer in', [['auto', 'The language I ask in']].concat(Object.keys(LANGS).map((c) => [c, langLabel(c)])), S.replyLang || S.answerPref, (v) => {
      S.answerPref = v; store.set(K.ans, v); setReplyLang('');
    }));
    el.appendChild(h('p', 'pv-set-note', (stt
      ? '🌐 Auto: speak in any language — it is detected for you. Background noise is filtered out before your speech is recognised. '
      : SR ? '🌐 Auto: I listen for the last language you used — pick another next to the mic. ' : '') +
      'Typed questions work in any language. You can also just say “answer in Tamil” (or any language) — or “answer in the same language” to switch back.'));
    if (SR || stt) {
      const row = h('div', 'pv-set-row'); const lbl = h('div', 'pv-lbl', 'When I stop talking, wait '); lbl.appendChild(h('span', null, (WAITS[S.wait] / 1000).toFixed(1) + ' s')); row.appendChild(lbl);
      const seg = h('div', 'pv-seg three'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'How long a pause ends your question');
      [['short', 'Short'], ['normal', 'Normal'], ['long', 'Long']].forEach(([k, t]) => {
        const b = h('button', null, t); b.type = 'button'; b.setAttribute('aria-pressed', S.wait === k ? 'true' : 'false');
        b.addEventListener('click', () => { S.wait = k; store.set(K.wait, k); renderSettings(); });
        seg.appendChild(b);
      });
      row.appendChild(seg); el.appendChild(row);
    }
    const rate = h('div', 'pv-set-row'); const rl = h('label', null, 'Speed '); rl.htmlFor = 'pvRate'; const rv = h('span', null, S.rate.toFixed(2) + '×'); rl.appendChild(rv); rate.appendChild(rl);
    const rng = h('input'); rng.type = 'range'; rng.id = 'pvRate'; rng.min = '0.75'; rng.max = '1.4'; rng.step = '0.05'; rng.value = String(S.rate);
    rng.addEventListener('input', () => { S.rate = clampRate(rng.value); rv.textContent = S.rate.toFixed(2) + '×'; if (audioEl && S.speaking) audioEl.playbackRate = S.rate; });
    rng.addEventListener('change', () => store.set(K.rate, String(S.rate)));
    rate.appendChild(rng); el.appendChild(rate);
    let note, warn = false;
    if (S.engine === 'hd') {
      if (S.hdBlockedUntil === Infinity) { note = 'The natural voice isn’t available right now, so I’m using your device’s voice.'; warn = true; }
      else if (Date.now() < S.hdBlockedUntil) { note = 'The natural voice is resting (daily allowance or a short hiccup). I’m using your device’s voice for now.'; warn = true; }
      else note = `Natural voices by Google Gemini (${S.caps && S.caps.v >= 11 ? 'English, Hindi, Bengali, Tamil, Telugu, Marathi, Gujarati, Kannada, Malayalam, Punjabi and Odia' : 'English'}), on a daily allowance. Other languages — and anything after the allowance runs out — use your device’s voice.`;
    } else note = `Uses the voices installed on this device. Indian-English voices (🇮🇳) come first, then the most natural-sounding ones.${hindiVoices().length ? '' : ' This device has no Hindi voice, so Hindi answers may not be read aloud — the Natural (HD) voice speaks Hindi.'}`;
    const n = h('p', 'pv-set-note' + (warn ? ' warn' : ''), note); el.appendChild(n);
    const act = h('div', 'pv-set-actions');
    const test = h('button', 'pv-btn', 'Play sample'); test.type = 'button';
    test.addEventListener('click', () => { if (S.engine === 'hd') { S.hdBlockedUntil = 0; S.hdNoted = ''; } speak(SAMPLE, true); });
    const done = h('button', 'pv-btn ghost', 'Done'); done.type = 'button'; done.addEventListener('click', () => { toggleSettings(false); ui.gear.focus(); });
    act.appendChild(test); act.appendChild(done); el.appendChild(act);
  }

  // The orb's mood (and the little caption next to it) is worked out from what is actually happening, in one place.
  function setOrb() {
    if (!ui) return;
    const ds = ui.status.dataset.s || '';
    if (L.on) {
      const ls = L.state, st = ls === 'listening' ? (L.muted ? 'idle' : 'listening') : ls === 'speaking' || ls === 'intro' ? 'speaking' : 'thinking';
      ui.orb.dataset.state = st; ui.fab.dataset.state = st; ui.panel.dataset.state = st; ui.stage.dataset.state = st; Orb.setMood(st);
      const title = { connecting: 'Connecting', intro: 'Hello', listening: L.muted ? 'Muted' : L.noMic ? 'Ready' : 'Listening', thinking: 'Thinking', speaking: 'Speaking' }[ls] || 'Live';
      const hint = { connecting: L.micWait ? 'Waiting for you to allow the microphone (see your browser’s prompt), or type below' : 'Opening the microphone and the live line…', intro: 'Tap the orb to skip', listening: L.muted ? 'Tap the orb to unmute' : L.noMic ? 'Type your question below — I’ll answer out loud' : 'Just talk — ask anything about this company', thinking: L.slow ? 'Searching the annual report and con calls…' : 'One moment…', speaking: 'Talk any time to interrupt' }[ls] || '';
      if (ui.stTitle.textContent !== title) ui.stTitle.textContent = title;
      if (ui.stHint.textContent !== hint) ui.stHint.textContent = hint;
      return;
    }
    const st = S.listening ? 'listening' : S.speaking ? 'speaking' : (S.busy || S.transcribing || ds === 'checking' || ds === 'preparing') ? 'thinking' : 'idle';
    ui.orb.dataset.state = st; ui.fab.dataset.state = st; ui.panel.dataset.state = st; ui.stage.dataset.state = st;
    Orb.setMood(st);
    let title, hint;
    if (st === 'listening') { title = 'Listening'; hint = S.listen && S.listen.heard ? 'Keep going — I’ll send it when you pause, or tap the orb' : 'Go ahead — take your time'; }
    else if (st === 'speaking') { title = 'Speaking'; hint = 'Tap the orb to stop'; }
    else if (S.transcribing) { title = 'Listening'; hint = 'Recognising your speech…'; }
    else if (S.busy && onPage()) { title = 'Thinking'; hint = S.page === 'screen' ? 'Building the screen…' : 'Reading your results…'; }
    else if (onPage()) { title = 'Ready'; hint = S.page === 'screen' ? 'Say or type the companies you want' : (window.PlutusStress && document.getElementById('sdRoot') ? 'Ask about your results, or try a what-if' : 'Add holdings and run the test, then ask me'); }
    else if (S.busy) { title = 'Thinking'; hint = { understanding: 'Understanding your question…', writing: 'Writing your answer…' }[S.phase] || 'Searching reports and conference calls…'; }
    else if (ds === 'checking') { title = 'Checking'; hint = 'Looking for reports and conference calls…'; }
    else if (ds === 'preparing') { title = 'Reading report'; hint = 'First time for this company — a few minutes'; }
    else if (ds === 'ready') { title = 'Ready'; hint = SR ? 'Tap the orb to ask, or type below' : 'Type your question below'; }
    // v28: usable before the whole bundle is in — never "Offline" while questions can be answered
    else if (ds === 'partial') { title = 'Ready'; hint = 'Con calls ready · the annual report is still loading'; }
    else if (S.report && S.quick) { title = 'Ready'; hint = 'Answering from the company’s financials while the documents load'; }
    else { title = 'Offline'; hint = 'The company documents aren’t available yet'; }
    if (ui.stTitle.textContent !== title) ui.stTitle.textContent = title;
    if (ui.stHint.textContent !== hint) ui.stHint.textContent = hint;
  }
  function openPanel(autoStartMic) {
    if (!S.sym && !onPage()) return;
    S.open = true; ui.panel.classList.remove('hidden'); ui.fab.setAttribute('aria-expanded', 'true'); document.documentElement.classList.add('pv-open');
    if (!onPage() && !S.report && !S.pollTimer && ui.status.dataset.s !== 'preparing') ensureReport();
    Orb.start();
    if (liveCan() && talker()) { if (!L.warmed) { L.warmed = true; L.talk.warm(); } L.talk.preload({ voice: LIVE_STYLE.voice, lang: liveLang(), page: S.page }); }
    if (autoStartMic && L.on) autoStartMic = false;
    // v68: tapping Ask Plutus starts Talk to Plutus straight away (the tap is what lets the browser open the mic and play
    // audio); the old mic + typed questions take over when Live is not available. After a live call ends, the button restarts it.
    if (autoStartMic && liveCan()) { autoStartMic = false; startLive(); return; }
    if (autoStartMic && onPage()) autoStartMic = false;      // no live voice: type on these pages
    if (autoStartMic) {
      if (S.report && !S.busy && !S.transcribing) startListening();
      else S.startMicWhenReady = true;
    } else if (window.matchMedia && window.matchMedia('(hover: hover)').matches) setTimeout(() => ui.input.focus(), 50);
  }
  function minimizePanel() {
    S.open = false; S.startMicWhenReady = false; ui.panel.classList.add('hidden'); ui.fab.setAttribute('aria-expanded', 'false'); document.documentElement.classList.remove('pv-open');
    toggleSettings(false); abortListening(); Orb.stop();   // a live conversation keeps going (the page is visible: show_section)
  }
  function deleteConversation() {
    S.conversationToken++;
    if (S.askAbort) { try { S.askAbort.abort(); } catch (e) { /* ignore */ } S.askAbort = null; }
    if (S.sttAbort) { try { S.sttAbort.abort(); } catch (e) { /* ignore */ } S.sttAbort = null; }
    S.history = []; S.pending = null; S.lastAsked = ''; S.replyLang = ''; S.busy = false; S.phase = ''; S.transcribing = false; S.startMicWhenReady = false;
    ui.input.value = ''; ui.log.textContent = ''; ui.chips.textContent = ''; ui.stage.classList.remove('compact');
    setReplyLang('');
    ui.send.disabled = ui.status.dataset.s !== 'ready';
    renderChips();
    setOrb();
  }
  function closePanel() {
    S.open = false; S.startMicWhenReady = false; ui.panel.classList.add('hidden'); ui.fab.setAttribute('aria-expanded', 'false'); document.documentElement.classList.remove('pv-open');
    toggleSettings(false); stopLive(); stopSpeaking(); abortListening(); deleteConversation(); Orb.stop();
  }

  function setStatus(state, info) {
    const el = ui.status; el.dataset.s = state; S.statusInfo = info; el.textContent = ''; el.classList.remove('hidden');
    const usable = state === 'ready' || state === 'partial' || !!(S.quick && S.report);
    ui.form.classList.toggle('disabled', !usable); ui.input.disabled = !usable; ui.send.disabled = !usable; ui.mic.disabled = !usable; ui.orbBtn.disabled = !usable;
    const retry = (label, fn) => { const b = h('button', 'pv-link', label); b.type = 'button'; b.addEventListener('click', fn); el.appendChild(b); };
    if (state === 'checking') { el.appendChild(h('span', 'pv-spin')); el.appendChild(h('span', 'pv-st', 'Checking for the annual report and conference calls…')); }
    else if (state === 'preparing') {
      el.appendChild(h('span', 'pv-spin'));
      const mins = Math.max(0, Math.round((Date.now() - (info && info.since || Date.now())) / 60000));
      el.appendChild(h('span', 'pv-st', `Plutus is reading ${S.sym}’s annual report and recent conference calls for the first time — con calls in about a minute, the full annual report in 2–4${mins ? ` (${mins} min so far)` : ''}. Keep this page open.`));
    }
    else if (state === 'ready') {
      const r = S.report.report || {}, calls = Array.isArray(S.report.transcripts) ? S.report.transcripts : [];
      const bits = [r.form || 'Annual report', r.period_label || (r.fy_end_year ? `FY${r.fy_end_year}` : null), calls.length ? `${calls.length} con call transcript${calls.length === 1 ? '' : 's'}` : 'no con call found'].filter(Boolean).join(' · ');
      el.appendChild(h('span', 'pv-doc', 'Sources: ' + bits + ' · '));
      if (/^https?:\/\//.test(r.url || '')) { const a = h('a', 'pv-link', (r.source || 'Annual report') + ' ↗'); a.href = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; el.appendChild(a); }
      if (!calls.length) { el.appendChild(document.createTextNode(' · ')); const sb = h('button', 'pv-link', 'Search again for con calls'); sb.type = 'button'; sb.addEventListener('click', () => { if (!S.open) openPanel(); searchCallsAgain(); }); el.appendChild(sb); }
      const latest = calls[0]; if (latest && /^https?:\/\//.test(latest.url || '')) { el.appendChild(document.createTextNode(' · ')); const when = latest.period_label || (latest.filed ? String(latest.filed).slice(0, 7) : ''); const a = h('a', 'pv-link', `Latest con call${when ? ' (' + when + ')' : ''} ↗`); a.href = latest.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; el.appendChild(a); }
      const w = (S.report.quality && S.report.quality.warnings) || [];
      if (w.length) el.appendChild(h('div', 'pv-warnline', 'Heads-up: ' + w.join('; ') + '. Some answers may be less complete.'));
    }
    else if (state === 'partial') {
      el.appendChild(h('span', 'pv-spin'));
      const n = (S.report.transcripts || []).length;
      el.appendChild(h('span', 'pv-st', `${n} con call transcript${n === 1 ? '' : 's'} ready — ask about them now. Still reading the annual report…`));
    }
    else if (state === 'failed') {
      el.appendChild(h('span', null, ((info && info.reason) || 'I couldn’t prepare this company’s annual report and conference calls.') + ' '));
      retry('Try again', () => ensureReport(true));
    }
    else if (state === 'unconfigured') el.appendChild(h('span', null, 'Company documents can’t be prepared right now. Please try again later.'));
    else if (state === 'busy') { el.appendChild(h('span', null, `Many company reports are being prepared on the site right now. Try again${info && info.minutes ? ` in about ${info.minutes} min` : ' later'}. `)); retry('Try again', () => ensureReport()); }
    else if (state === 'limit') { el.appendChild(h('span', null, `You’ve started several new company reports this hour. Try again${info && info.minutes ? ` in about ${info.minutes} min` : ' later'}. `)); retry('Try again', () => ensureReport()); }
    else if (state === 'setup') {
      // the technical reason goes to the browser console (for the site owner), not to visitors
      console.warn('[Ask Plutus] the document job could not be started — GitHub answered', info && info.status, '(check the Worker’s GITHUB_TOKEN / GITHUB_REPO)');
      el.appendChild(h('span', null, 'Company documents can’t be prepared right now. Please try again later.'));
    }
    else if (state === 'slow') { el.appendChild(h('span', null, 'This is taking longer than expected. ')); retry('Check again', () => ensureReport()); }
    else if (state === 'error') { el.appendChild(h('span', null, 'I couldn’t load the company documents just now. ')); retry('Try again', () => ensureReport()); }
    renderScope();
    if (S.quick && state !== 'ready') el.appendChild(h('div', 'pv-quickline', 'Meanwhile you can already ask about the business and its financials — answers come from its screener.in figures.'));
    setOrb();
  }

  function scrollLog() { ui.log.scrollTop = ui.log.scrollHeight; }
  function addUser(t, lang) { const m = h('div', 'pv-msg user'); m.appendChild(h('p', null, t)); if (lang && lang !== 'en' && lang !== 'auto') { m.lang = htmlLang(lang); } m.dir = 'auto'; ui.log.appendChild(m); ui.stage.classList.add('compact'); renderChips(); scrollLog(); return m; }
  function addUnderstood(after, q) {
    const n = h('div', 'pv-understood'); n.appendChild(h('span', 'pv-u-k', 'Understood as')); n.appendChild(h('span', 'pv-u-q', q));
    if (after && after.parentNode === ui.log) after.after(n); else ui.log.appendChild(n);
    scrollLog();
  }
  // scroll so the start of a long answer is in view (instead of jumping to its end)
  function scrollToMsg(m) { const d = m.getBoundingClientRect().top - ui.log.getBoundingClientRect().top - 8; ui.log.scrollTop += d; }
  function addBotNote(t) {
    const last = ui.log.lastElementChild;
    if (last && last.classList.contains('note') && last.textContent === t) return;   // the same note twice in a row → once
    const m = h('div', 'pv-msg bot note'); m.appendChild(h('p', null, t)); ui.log.appendChild(m); scrollLog(); }
  // lang: the language of the label; sayLang: the voice that reads it ('en' / 'hi')
  function listenBtn(text, lang, sayLang) {
    const play = h('button', 'pv-replay'); play.type = 'button'; play.innerHTML = ICON.play + `<span>${lang === 'hi' ? 'सुनें' : lang === 'hinglish' ? 'Suniye' : 'Listen'}</span>`;
    play.addEventListener('click', () => { unlockAudio(); speak(text, true, sayLang || (lang === 'hinglish' ? 'en' : lang)); });
    return play;
  }
  // a short reply; lang = the question's language (Hinglish replies are read by the English voice — they have no Devanagari copy)
  function addBotSimple(t, lang) {
    lang = lang || 'en';
    const m = h('div', 'pv-msg bot'); m.appendChild(h('p', 'pv-spoken', t));
    if (lang !== 'en') { m.lang = htmlLang(lang); m.dir = 'auto'; }
    const say = lang === 'hinglish' ? 'en' : lang;
    m.appendChild(listenBtn(t, lang, say)); ui.log.appendChild(m); scrollLog(); speak(t, false, say);
  }
  function addTyping() { const m = h('div', 'pv-msg bot typing'); m.innerHTML = '<span></span><span></span><span></span>'; ui.log.appendChild(m); scrollLog(); return m; }
  function pageLabel(p, kind) {
    const k = kind || (S.report && S.report.report && S.report.report.page_kind);
    if (!p || !k || k === 'none') return '';
    return k === 'pdf' ? `PDF page ${p}` : `≈ page ${p}`;
  }
  function withCites(text, container, onCite) {
    text.split(/(\[S\d+\])/).forEach((part) => {
      const m = part.match(/^\[S(\d+)\]$/);
      if (m) { const b = h('button', 'pv-cite', 'S' + m[1]); b.type = 'button'; b.setAttribute('aria-label', 'Show source ' + m[1]); b.addEventListener('click', () => onCite(+m[1])); container.appendChild(b); }
      else if (part) container.appendChild(document.createTextNode(part));
    });
  }
  /* The displayed answer is point-only by default. If the visitor explicitly asked for detail, it is rendered as
     paragraphs only. The separate SPOKEN field remains voice-friendly and is not duplicated in the chat. */
  /* v119: many Indian annual reports print the rupee sign with a font that comes out of the PDF as a backtick ("` 89,913 Crores").
     Shown and spoken as ₹. */
  function fixRupee(t) { return String(t == null ? '' : t).replace(/`\s?(?=[\d(.])/g, '₹'); }
  function renderAnswer(j, excerpts, lang) {
    lang = lang || 'en';
    const m = h('div', 'pv-msg bot answer');
    if (lang !== 'en') { m.lang = htmlLang(lang); m.dir = 'auto'; }
    const style = j.style === 'detailed' ? 'detailed' : 'points';
    const cites = Array.isArray(j.cites) ? j.cites.filter((n) => n >= 1 && n <= excerpts.length) : [];
    const srcEls = {}; let srcBox = null;
    const showSource = (n) => { if (srcBox) srcBox.open = true; const s = srcEls[n]; if (s) { s.open = true; s.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } };
    const raw = String(j.detailed || j.spoken || msg('noAnswer', uiLangOf(lang))).trim();
    const cleanLine = (line) => line.replace(/^#{1,4}\s*/, '').replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').replace(/^\*{1,2}|\*{1,2}$/g, '').trim();
    const isHeading = (line) => /^#{1,4}\s+/.test(line) || (!/\[S\d+\]/.test(line) && !/^\s*(?:[-•*]|\d+[.)])\s+/.test(line) && line.trim().length <= 60 && /:$/.test(line.trim()));
    if (raw && (j.answered !== false || cites.length)) {
      const wrap = h('div', `pv-detail ${style}`);
      if (style === 'detailed') {
        let blocks = raw.split(/\n\s*\n+/).map((block) => block.split(/\n+/).map((line) => line.trim()).filter((line) => line && !isHeading(line)).map(cleanLine).filter(Boolean).join(' ')).filter(Boolean);
        if (!blocks.length) blocks = [String(j.spoken || msg('noAnswer', uiLangOf(lang)))];
        blocks.forEach((text) => { const p = h('p', 'pv-paragraph'); withCites(text, p, showSource); wrap.appendChild(p); });
      } else {
        let points = raw.split(/\n+/).map((line) => line.trim()).filter((line) => line && !isHeading(line)).map(cleanLine).filter(Boolean);
        if (points.length < 2) points = String(j.spoken || raw).split(/(?<=[.!?।॥؟۔])\s+/).map(cleanLine).filter(Boolean);
        const ul = h('ul', 'pv-det');
        points.forEach((text) => { const li = h('li'); withCites(text, li, showSource); ul.appendChild(li); });
        wrap.appendChild(ul);
      }
      m.appendChild(wrap);
    }
    if (cites.length) {
      srcBox = h('details', 'pv-more'); srcBox.appendChild(h('summary', null, `Sources (${cites.length})`));
      const box = h('div', 'pv-srcs');
      cites.forEach((n) => {
        const e = excerpts[n - 1];
        const d = h('details', 'pv-src');
        const pg = pageLabel(e.page, e.page_kind);
        d.appendChild(h('summary', null, `S${n} · ${e.document || e.section}${e.document && e.section && e.section !== e.document ? ' · ' + e.section.replace(e.document + ' · ', '') : ''}${pg ? ' · ' + pg : ''}`));
        const et = fixRupee(e.text), q = h('blockquote', null, et.length > 600 ? et.slice(0, 600).replace(/\s+\S*$/, '') + '…' : et); d.appendChild(q);
        srcEls[n] = d; box.appendChild(d);
      });
      srcBox.appendChild(box);
      m.appendChild(srcBox);
    }
    if (Array.isArray(j.unverified) && j.unverified.length) {
      m.appendChild(h('p', 'pv-warn', `⚠ I couldn’t match ${j.unverified.length === 1 ? 'this figure' : 'these figures'} (${j.unverified.slice(0, 4).join(', ')}) to the source text — please check the source before relying on ${j.unverified.length === 1 ? 'it' : 'them'}.`));
    }
    const say = sayable(j, lang);
    const foot = h('div', 'pv-ansfoot'); foot.appendChild(listenBtn(say.text, lang, say.lang));
    const from = sourceLine(excerpts, cites); if (from) foot.appendChild(h('span', 'pv-from', 'From: ' + from));
    if (j.cached) foot.appendChild(h('span', 'pv-tag', 'Saved answer'));
    m.appendChild(foot);
    ui.log.appendChild(m);
    let q = m.previousElementSibling; while (q && !q.classList.contains('user')) q = q.previousElementSibling; // the question it answers
    scrollToMsg(q || m);
  }
  function renderChips() {
    ui.chips.textContent = '';
    if (L.on || !S.report || S.history.length || ui.log.querySelector('.pv-msg.user')) return;
    if (S.quick) {
      ['What does the company do?', 'How have sales and profit grown?', 'How much debt does it have?', 'What are its strengths and weaknesses?', 'How is its cash flow?'].forEach((q) => {
        const b = h('button', 'pv-chip pv-chip-ar'); b.type = 'button'; b.dataset.q = q;
        b.appendChild(h('span', 'pv-chip-k', 'Financials')); b.appendChild(document.createTextNode(q)); ui.chips.appendChild(b);
      });
      return;
    }
    // v16: half about the con call, half about the annual report (alternating), each marked with where it looks
    const CC = ['List all the questions asked in the latest con call', 'What did management say in the latest con call?', 'What guidance did management give on the con call?', 'What were analysts most concerned about on the con call?', 'Con call mein management ne kya kaha?'];
    const AR = ['How did revenue and profit change in the annual report?', 'Why did cash flow change?', 'What are the biggest risks in the annual report?', 'How much debt does it have?', 'कंपनी पर कितना कर्ज़ है?'];
    let mixed = []; CC.forEach((q, i) => { mixed.push(['cc', q]); if (AR[i]) mixed.push(['ar', AR[i]]); });
    if (!hasCalls()) mixed = mixed.filter(([k]) => k === 'ar');
    if (S.scope === 'cc') mixed = CC.concat(['What did management say about demand and pricing?', 'Which questions did management not answer clearly?']).map((q) => ['cc', q]);
    else if (S.scope === 'ar') mixed = AR.concat(['Are there any related-party transactions or contingent liabilities?', 'What is the capex plan and how will it be funded?', 'How much cash did operations generate compared with profit?']).map((q) => ['ar', q]);
    mixed.forEach(([k, q]) => {
      const b = h('button', 'pv-chip pv-chip-' + k); b.type = 'button'; b.dataset.q = q;
      b.appendChild(h('span', 'pv-chip-k', k === 'cc' ? 'Con call' : 'Annual report')); b.appendChild(document.createTextNode(q)); ui.chips.appendChild(b);
    });

  }

  /* ---------------------------------------------------------------- v68: Talk to Plutus (live voice, Gemini Live)
     A real conversation instead of ask → wait → hear: the visitor just talks, can interrupt, and the guide answers in
     about a second. js/talk.js holds the audio and the protocol; this part gives it Plutus's data and draws it:
       • the brief (facts only; the rules are fixed in the Worker): screener figures, the business model on the page,
         the news sidebar's events and filings, and which documents are on hand
       • search_report → the same passage search Ask Plutus uses (retrieve), or "still preparing" while the documents load
       • show_section → scrolls the stock page to the part being discussed and outlines it
       • live captions, the sources each answer used, and a ⚠ on any figure that is in none of its sources
     Anything that stops it (no mic, the hourly limit, Live switched off) falls back to the regular Ask Plutus. */
  // one voice for everyone (no picker): Charon, a male voice, with an Indian-English accent, natural pace, warm tone. The
  // Worker enforces the same voice and style (it ignores anything the page sends); the welcome clip is intro-Charon-<lang>.m4a.
  const LIVE_STYLE = Object.freeze({ voice: 'Charon', pace: 'natural', tone: 'warm', accent: 'indian' });
  const LIVE_SECTIONS = { about: ['#sec-about', 'About'], 'business-results': ['#periodToggle', 'Business results'], 'key-numbers': ['#sec-key', 'Key numbers'],
    'business-model': ['#sec-biz', 'Business model'], 'business-metrics': ['#sec-bm', 'Business metrics'], trajectory: ['#sec-trajectory', 'Trajectory'],
    shareholding: ['#sec-shareholding', 'Shareholding'], peers: ['#sec-peers', 'Peer arena'], 'strengths-weaknesses': ['#sec-sw', 'Strengths & weaknesses'], news: ['#newsSide', 'Latest in news'] };
  const L = { talk: null, on: false, state: 'idle', els: new Map(), done: new Set(), sources: [], turn: [], brief: '', muted: false, slow: false, left: null, };
  const liveCan = () => !!(window.PlutusTalk && S.caps && S.caps.live && window.WebSocket && (window.AudioContext || window.webkitAudioContext) && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const liveLang = () => ((S.replyLang || S.lastLang) === 'hi' || S.micLang === 'hi' ? 'hi' : 'en');
  function talker() {
    if (L.talk || !window.PlutusTalk) return L.talk;
    L.talk = window.PlutusTalk.createTalk({
      tokenUrl: WORKER + '/live-token', introBase: String(CFG.LIVE_AUDIO || 'audio/live/'), clipUrl: WORKER + '/live-clip',
      onState: (st) => { L.state = st; syncLive(); },
      onLevel: (v) => { if (v) Orb.pulse(Math.min(1, v * 9)); },
      onSlow: (v) => { L.slow = v; syncLive(); },
      // v133: no microphone on this device (blocked / none / prompt not answered): the same live guide answers typed questions
      onNoMic: (code) => { L.noMic = true; syncLive(); addBotNote(code === 'mic' ? 'The microphone is blocked here, so type your question below. I’ll answer out loud, the same way as on your phone. (To talk instead, allow the mic from the icon in the address bar.)' : 'Type your question below. I’ll answer out loud, the same way as on your phone.'); },
      // v119: still waiting for the visitor to allow the microphone (desktops show a small prompt by the address bar)
      onMicWait: (v) => { const was = L.micWait; L.micWait = v !== false; syncLive(); if (L.micWait && !was && !L.micNoted) { L.micNoted = true; addBotNote('Your browser is asking to use the microphone: click “Allow” in the box near the address bar (or the mic icon in the address bar). You can also just type your question below.'); } },
      onTranscript: liveCaptions,
      onTurnComplete: () => setTimeout(finishLiveLines, 60),
      onInterrupted: () => setTimeout(finishLiveLines, 60),
      onSearch: liveSearch,
      onConCall: liveConCall,
      onCall: (name, args) => pageCall(name, args, true),
      onShow: liveShow,
      onGrant: (g) => { L.left = g.left || null; },
      onMetric: (m) => { if (CFG.LIVE_DEBUG) console.log('[Talk to Plutus]', m); },
      onError: (e) => liveFailed(e.code, e),
      onEnd: (e) => liveEnded(e)
    });
    return L.talk;
  }
  async function liveBriefData() {
    const c = window.__plutusCompany || {}, P = window.PlutusApp || {};
    const [qd, prof] = await Promise.all([
      P.quickDocs ? P.quickDocs(S.sym).catch(() => null) : null,
      P.screenerProfile ? Promise.race([P.screenerProfile(S.sym).catch(() => null), new Promise((r) => setTimeout(() => r(null), 2500))]) : null
    ]);
    const tidy = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const facts = qd ? qd.chunks.map((x) => `${x.section}:\n${x.text}`).join('\n\n') : '';
    const biz = document.getElementById('bizWrap');
    const business = biz && !biz.querySelector('.peer-loading') ? tidy(biz.textContent, 3000) : '';
    const events = window.PlutusNews && window.PlutusNews.brief ? window.PlutusNews.brief(2500) : '';
    let docs = '';
    if (S.report && !S.quick) {
      const r = S.report.report || {}, calls = (S.report.transcripts || []);
      docs = [S.partial ? 'Annual report: still being read (a few minutes).' : `Annual report: ${r.form || 'annual report'}${r.period_label ? ' ' + r.period_label : r.fy_end_year ? ' FY' + r.fy_end_year : ''}.`,
        calls.length ? `Con-call transcripts: ${(window.PlutusConCall ? window.PlutusConCall.calls(S.report).map((x) => `${x.label}${x.date ? ' (held ' + x.date + ')' : ''}`) : calls.map((x) => x.period_label || x.title)).slice(0, 6).join('; ')} (newest first).` : 'Con-call transcripts: none found.'].join('\n');
    }
    // v128: the stock page's Key Numbers, Business Metrics and Efficiency & Returns, so the live guide can answer about them
    let pageTxt = ''; try { pageTxt = (P.pageFacts ? P.pageFacts(S.sym) : []).filter((f) => /Key numbers|Business metrics|Efficiency/.test(f.section)).map((f) => f.text).join('\n').slice(0, 9000); } catch (e) { /* page not ready */ }
    const brief = { symbol: S.sym, company: (qd && qd.company) || c.name || companyName(), sector: prof && prof.sector || '', industry: prof && prof.industry || '', facts: [facts, pageTxt ? 'ON THE STOCK PAGE:\n' + pageTxt : ''].filter(Boolean).join('\n\n'), business, events, docs };
    L.brief = [facts, business, events].join('\n');
    return brief;
  }
  function startLive() {
    if (L.on || (!S.sym && !onPage())) return;
    const t = talker(); if (!t) return;
    stopSpeaking(); abortListening(); unlockAudio();
    if (window.PlutusTrack) window.PlutusTrack('ask_voice', S.page === 'stock' ? (S.sym || 'stock') : (S.page || ''));
    L.on = true; L.els.clear(); L.done.clear(); L.sources = []; L.turn = []; L.muted = false; L.slow = false; L.micWait = false; L.micNoted = false; L.noMic = false;
    ui.panel.dataset.live = '1'; ui.stage.classList.remove('compact');
    ui.input.dataset.ph = ui.input.placeholder; ui.input.placeholder = 'Or type your question — Plutus answers out loud…';
    addBotNote('Live conversation — just talk. You can interrupt me any time.');
    if (!onPage() && !S.report && !S.pollTimer) ensureReport();
    syncLive();
    if (onPage()) {                                        // v71: the page's own brief (fields / the stress dashboard)
      const bot = pageBot(), page = S.page;
      const brief = Promise.race([bot ? bot.brief() : null, new Promise((r) => setTimeout(() => r(null), 2500))]).then((b) => { L.brief = b ? Object.values(b).join('\n') : ''; return b || { page }; }).catch(() => ({ page }));
      t.start({ brief, lang: liveLang(), style: LIVE_STYLE, page, allowNoMic: true });
      return;
    }
    // started inside the tap (the browser allows the mic and the audio then); the brief is gathered while the mic opens —
    // v70: a fresh one if it is ready within 0.6 s, else the one made when the page opened, so the token is never kept waiting
    const fresh = liveBriefData().catch(() => null), cached = L.prefetch && L.prefetch.sym === S.sym ? L.prefetch.brief : null;
    const brief = Promise.race([fresh, new Promise((r) => setTimeout(() => r(null), 600))])
      .then((b) => b || (cached ? cached.then((c) => c || fresh) : fresh))
      .then((b) => b || { symbol: S.sym, company: companyName() });
    t.start({ brief, lang: liveLang(), style: LIVE_STYLE, page: 'stock', allowNoMic: true });
  }
  function stopLive() { if (L.talk && L.on) L.talk.stop(); }
  // v71: the page's functions, for the live guide and the typed chat alike
  async function pageCall(name, args, live) {
    const bot = pageBot(); args = args || {};
    if (!bot) return { error: 'This page is not ready yet.' };
    let r;
    try {
      if (S.page === 'screen' && name === 'run_screen') r = await bot.run(args.query, args.sector, args.industry);
      else if (S.page === 'stress' && name === 'get_results') r = await bot.results();
      else if (S.page === 'stress' && name === 'set_scenario') r = await bot.setScenario(args.scenario);
      else if (S.page === 'stress' && name === 'set_custom_scenario') r = await bot.setCustom(args);
      else if (S.page === 'stress' && name === 'show_section') { liveShow(String(args.section || '')); r = { result: 'shown' }; }
      else r = { error: `No function called ${name} on this page.` };
    } catch (e) { r = { error: 'That could not be done just now.' }; }
    if (live && r && !r.error) { const src = { source: S.page, text: JSON.stringify(r).slice(0, 20000) }; L.sources.push(src); }
    if (r && r.ok && name === 'run_screen') viewNote(`Screen run: ${r.matches} of ${r.of} companies match${r.query && r.query !== '(none)' ? ` · ${r.query}` : ''}${r.sector && r.sector !== 'all' ? ` · ${r.sector}` : ''}${r.industry && r.industry !== 'all' ? ` · ${r.industry}` : ''}`);
    if (r && r.ok && name === 'set_scenario') viewNote(`Scenario shown: ${r.scenario} · ${r.loss}`);
    if (r && r.ok && name === 'set_custom_scenario') viewNote(`Your scenario set: ${r.portfolio_return} · ${r.portfolio_pnl}`);
    return r;
  }
  // a note about something the page just did; on a phone (the sheet covers the page) with a "View" link that tucks the panel away
  function viewNote(t) {
    const n = h('div', 'pv-msg bot note pv-showing'), p = h('p', null, t);
    if (window.matchMedia && window.matchMedia('(max-width: 900px)').matches) { const b = h('button', 'pv-link', 'View'); b.type = 'button'; b.addEventListener('click', minimizePanel); p.appendChild(document.createTextNode(' · ')); p.appendChild(b); }
    n.appendChild(p); ui.log.appendChild(n); scrollLog();
  }
  async function pageAsk(question) {
    S.busy = true; addUser(question, detectLang(question));
    const page = S.page, bot = pageBot(), token = S.conversationToken;
    const wait = h('div', 'pv-msg bot pv-wait'); wait.appendChild(h('span', 'pv-spin')); wait.appendChild(h('span', null, page === 'screen' ? 'Building the screen…' : 'Reading your results…')); ui.log.appendChild(wait); scrollLog();
    S.pchat = (S.pchat || []).concat([{ role: 'user', parts: [{ text: question }] }]).slice(-14);
    let answered = false;
    try {
      for (let round = 0; round < 5 && token === S.conversationToken && S.page === page; round++) {
        const brief = bot ? await bot.brief() : { page };
        // only the newest function results go in full (the brief has today's numbers anyway): keeps the request small
        const lastResp = S.pchat.map((c) => c.parts.some((x) => x.functionResponse)).lastIndexOf(true);
        const contents = S.pchat.map((c, i) => (i === lastResp || !c.parts.some((x) => x.functionResponse) ? c
          : { role: c.role, parts: c.parts.map((x) => (x.functionResponse ? { functionResponse: { name: x.functionResponse.name, response: { earlier: JSON.stringify(x.functionResponse.response).slice(0, 1200) } } } : x)) }));
        const r = await fetch(WORKER + '/page-chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page, brief, contents }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.parts) { addBotNote(r.status === 429 ? 'You’ve asked a lot today — the typed assistant on this page resets at midnight. The live voice still works.' : 'Plutus couldn’t answer just now. Please try again in a moment.'); break; }
        S.pchat.push({ role: 'model', parts: j.parts });
        const calls = j.parts.filter((x) => x.functionCall), text = j.parts.filter((x) => x.text).map((x) => x.text).join('').trim();
        if (!calls.length) { if (text) { wait.remove(); addBotSimple(text, detectLang(text) === 'hi' ? 'hi' : 'en'); answered = true; } break; }
        const resp = [];
        for (const c of calls) resp.push({ functionResponse: { name: c.functionCall.name, response: await pageCall(c.functionCall.name, c.functionCall.args, false) } });
        S.pchat.push({ role: 'user', parts: resp });
      }
    } catch (e) { addBotNote('Plutus couldn’t answer just now. Please try again in a moment.'); }
    finally { if (wait.parentNode) wait.remove(); S.busy = false; if (!answered) scrollLog(); }
  }
  // v70: when a stock page opens, get everything the first tap needs ready: the welcome recording, the Worker awake,
  // and the company brief — so "Ask Plutus" starts talking at once
  function livePrefetch() {
    if (onPage() && liveCan() && talker()) { L.talk.preload({ voice: LIVE_STYLE.voice, lang: liveLang(), page: S.page }); if (!L.warmed) { L.warmed = true; L.talk.warm(); } return; }
    if (!S.sym || !liveCan() || (L.prefetch && L.prefetch.sym === S.sym)) return;
    const sym = S.sym;
    L.prefetch = { sym, brief: null };
    setTimeout(() => {
      if (S.sym !== sym || !talker()) return;
      L.talk.preload({ voice: LIVE_STYLE.voice, lang: liveLang() });
      if (!L.warmed) { L.warmed = true; L.talk.warm(); }
      L.prefetch.brief = liveBriefData().catch(() => null);
    }, 1500);
  }
  function liveEnded(e) {
    if (!L.on) return;
    finishLiveLines();
    L.on = false; L.state = 'idle'; delete ui.panel.dataset.live;
    if (ui.input.dataset.ph) { ui.input.placeholder = ui.input.dataset.ph; delete ui.input.dataset.ph; }
    const why = { idle: 'The live conversation ended — nobody spoke for 45 seconds. Tap “Talk to Plutus” to start again.', time: 'That’s the 8-minute limit for one live conversation. Tap “Talk to Plutus” to start another.',
      closed: 'The live connection dropped. Tap “Talk to Plutus” to reconnect.', goaway: 'The live connection was closed by the server. Tap “Talk to Plutus” to reconnect.', stopped: 'Live conversation ended.' }[e && e.reason];
    if (why) addBotNote(why);
    syncLive(); renderChips();
  }
  function liveFailed(code, e) {
    const at = e && e.resetsAt ? new Date(e.resetsAt) : null;
    const when = at && !isNaN(at) ? at.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
    const fallback = 'You can still ask with the mic button or by typing.';
    const t = {
      mic_wait: 'The live conversation didn’t start because the browser is still waiting for permission to use your microphone. Click the mic icon in the address bar, choose “Allow”, then tap “Talk to Plutus” again. ' + fallback,
      mic: 'Live conversation needs your microphone. Allow it from the icon in your browser’s address bar, then tap “Talk to Plutus” again. ' + fallback,
      limit: `You’ve used your live conversations for this ${e && e.scope === 'day' ? 'day' : 'hour'}${when ? ` — more from ${when}` : ''}. ${fallback}`,
      busy: 'Live conversations are full right now (only a few run at once). Try again in a minute. ' + fallback,
      unsupported: 'This browser can’t hold a live voice conversation. ' + fallback,
      off: 'Live conversation is switched off right now. ' + fallback
    }[code] || 'Live conversation isn’t available just now — switching to the regular voice assistant.';
    addBotNote(t);
    // the old chain (/stt → /ask → /speak) still works: take over with it when the visitor's mic is fine
    if (!['mic', 'mic_wait', 'unsupported', 'limit', 'busy', 'off'].includes(code)) setTimeout(() => { if (S.open && !L.on && !S.busy && (S.report || S.quick)) startListening(); }, 400);
  }
  // live captions: one message per spoken turn, updated as the words arrive
  function liveCaptions(lines) {
    lines.forEach((l) => {
      let el = L.els.get(l.id);
      if (!el) {
        if (l.role === 'you') L.turn = [];
        el = h('div', `pv-msg ${l.role === 'you' ? 'user' : 'bot'} live`); el.appendChild(h('p', 'pv-cap')); el.dir = 'auto';
        ui.log.appendChild(el); L.els.set(l.id, el); ui.stage.classList.add('compact');
      }
      const p = el.firstChild, txt = l.text.replace(/\s+/g, ' ').trim();
      if (p.textContent !== txt) p.textContent = txt;
      el.classList.toggle('open', !!l.open);
      if (!l.open && l.role === 'guide') finishLine(l.id, el);
    });
    ui.chips.textContent = '';
    scrollLog();
  }
  // the guide's turn is over (or it was interrupted): every caption is final, and the guide's get their sources and the number check
  function finishLiveLines() { L.els.forEach((el, id) => { el.classList.remove('open'); if (el.classList.contains('bot')) finishLine(id, el); }); }
  function finishLine(id, el) {
    if (L.done.has(id)) return; L.done.add(id);
    const said = el.firstChild.textContent;
    const you = [...L.els.values()].filter((x) => x.classList.contains('user')).map((x) => x.textContent);
    if (!said || !you.length) return;                       // the welcome: nothing to source
    const foot = h('div', 'pv-ansfoot');
    const names = [...new Set(L.turn.map((x) => x.source))].slice(0, 4);
    if (names.length) foot.appendChild(h('span', 'pv-from', 'From: ' + names.join(' + ')));
    else if (onPage()) foot.appendChild(h('span', 'pv-from', S.page === 'screen' ? 'From: the screener' : 'From: your stress test'));
    else if (L.brief) foot.appendChild(h('span', 'pv-from', 'From: Screener figures & this page'));
    if (foot.childNodes.length) el.appendChild(foot);
    const bad = window.PlutusTalk.unverifiedNumbers(said, [L.brief].concat(L.sources.map((x) => x.text), you));
    if (bad.length) el.appendChild(h('p', 'pv-warn', `⚠ I couldn’t match ${bad.length === 1 ? 'this figure' : 'these figures'} (${bad.slice(0, 4).join(', ')}) to the company data or the documents — please check before relying on ${bad.length === 1 ? 'it' : 'them'}.`));
  }
  // get_con_call: a whole part of one call (every question asked, the opening remarks, the Q&A), read from the transcript
  async function liveConCall(call, part) {
    if (!S.report) { if (!S.pollTimer && ui.status.dataset.s !== 'preparing') ensureReport(); for (let i = 0; i < 12 && !S.report; i++) await new Promise((r) => setTimeout(r, 250)); }
    if (!S.report || S.quick) return { status: 'preparing', note: 'The con-call transcripts are still being prepared (a few minutes). Say so.' };
    if (!window.PlutusConCall) return { error: 'The transcript reader is not available. Use search_report.' };
    const r = window.PlutusConCall.read(S.report, call, part);
    if (r && !r.error) { const src = { source: `${r.call} call`, text: r.questions ? r.questions.map((q) => `${q.asked_by} ${q.firm} ${q.question}`).join('\n') : r.text || '' }; L.sources.push(src); L.turn.push(src); }
    return r;
  }
  const srcName = (e) => (e.doc_type === 'financials' ? 'Screener figures' : sourceLine([e], null) || e.document || 'Annual report');
  // search_report, answered here: the passages (numbered), or why there are none
  async function liveSearch(query, source) {
    const sc = source === 'con_calls' ? 'cc' : source === 'annual_report' ? 'ar' : 'all';
    if (!S.report) {
      if (!S.pollTimer && ui.status.dataset.s !== 'preparing') ensureReport();
      for (let i = 0; i < 12 && !S.report; i++) await new Promise((r) => setTimeout(r, 250));   // a first look may be in flight
    }
    const preparing = { status: 'preparing', note: 'The annual report and con-call transcripts are still being prepared (a few minutes). Answer from COMPANY DATA if it covers this, otherwise say the documents will be ready in a few minutes.' };
    if (!S.report || !S.index) return preparing;
    if (S.quick) return preparing;
    if (sc === 'cc' && !hasCalls()) return { passages: [], note: 'No con-call transcript was found for this company. Say so; offer what the annual report says instead.' };
    const prev = S.qScope; S.qScope = sc;
    let ex = [];
    try { ex = retrieve(query, '', null) || []; } catch (e) { ex = []; } finally { S.qScope = prev; }
    const passages = ex.slice(0, 8).map((e, i) => ({ n: i + 1, source: srcName(e), section: String(e.section || '').slice(0, 120), page: e.page || null, text: String(e.text || '').slice(0, 1200) }));
    passages.forEach((x) => { L.sources.push(x); L.turn.push(x); });
    if (L.sources.length > 80) L.sources.splice(0, L.sources.length - 80);
    const out = { passages };
    if (!passages.length) out.note = 'Nothing in the documents matched. Try once more with different English keywords, then say the documents do not cover it.';
    if (S.partial && sc !== 'cc') out.note = (out.note ? out.note + ' ' : '') + 'The annual report is still being read; only the con calls are searchable now.';
    return out;
  }
  // show_section: scroll the stock page there and outline it for a few seconds (on a phone the panel is in the way: a "View" link minimises it)
  function liveShow(key) {
    if (S.page === 'stress') {
      const bot = pageBot(), el = bot && bot.show(key); if (!el) return;
      document.querySelectorAll('.pv-spot').forEach((x) => x.classList.remove('pv-spot'));
      el.classList.add('pv-spot'); setTimeout(() => el.classList.remove('pv-spot'), 4500);
      const sec = (bot.sections.find((x) => x[0] === key) || [key, key])[1];
      const n = h('div', 'pv-msg bot note pv-showing'), p = h('p', null, `Showing ${sec} on the page`);
      if (window.matchMedia && window.matchMedia('(max-width: 720px)').matches) { const b = h('button', 'pv-link', 'View'); b.type = 'button'; b.addEventListener('click', minimizePanel); p.appendChild(document.createTextNode(' · ')); p.appendChild(b); }
      n.appendChild(p); ui.log.appendChild(n); scrollLog(); return;
    }
    const m = LIVE_SECTIONS[key]; if (!m) return;
    let el = document.querySelector(m[0]);
    if (key === 'business-results' && el) el = el.closest('.period-bar') || el;
    if (!el) return;
    if (key === 'news') { const rail = document.getElementById('newsRail'); if (rail && rail.getAttribute('aria-expanded') === 'false' && rail.offsetParent) rail.click(); }
    try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { el.scrollIntoView(); }
    document.querySelectorAll('.pv-spot').forEach((x) => x.classList.remove('pv-spot'));
    el.classList.add('pv-spot'); setTimeout(() => el.classList.remove('pv-spot'), 4500);
    const covering = window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
    const n = h('div', 'pv-msg bot note pv-showing'); const p = h('p', null, `Showing ${m[1]} on the page`);
    if (covering) { const b = h('button', 'pv-link', 'View'); b.type = 'button'; b.addEventListener('click', minimizePanel); p.appendChild(document.createTextNode(' · ')); p.appendChild(b); }
    n.appendChild(p); ui.log.appendChild(n); scrollLog();
  }
  function setLiveMuted(m) { L.muted = !!m; if (L.talk) L.talk.setMuted(L.muted); syncLive(); }
  // the panel while live: the orb, its caption, the live bar (mute · skip intro · end)
  function syncLive() {
    if (!ui) return;
    const can = liveCan();
    ui.live.classList.toggle('hidden', !can || L.on || (!S.sym && !onPage()));
    ui.liveBar.classList.toggle('hidden', !L.on);
    if (L.on) {
      const st = L.state;
      ui.liveSt.textContent = { connecting: 'Connecting…', intro: 'Saying hello…', listening: L.muted ? 'Muted' : L.noMic ? 'Ready — type below' : 'Listening', thinking: L.slow ? 'Working on it — a big one…' : 'Thinking…', speaking: 'Speaking', ended: 'Ended' }[st] || 'Live';
      ui.liveSkip.classList.toggle('hidden', st !== 'intro');
      ui.liveMute.setAttribute('aria-pressed', L.muted ? 'true' : 'false'); ui.liveMute.textContent = L.muted ? 'Unmute' : 'Mute';
    }
    setOrb();
  }

  /* ---------------------------------------------------------------- routing */
  function resetForSymbol(sym) {
    S.loadToken++; stopPolling(); stopLive(); stopSpeaking(); abortListening();
    if (S.askAbort) { try { S.askAbort.abort(); } catch (e) { /* ignore */ } }
    S.conversationToken++;
    if (S.sttAbort) { try { S.sttAbort.abort(); } catch (e) { /* ignore */ } S.sttAbort = null; }
    if (S.callTimer) { clearTimeout(S.callTimer); S.callTimer = null; } S.callSearch = false;
    S.sym = sym; S.report = null; S.index = null; S.quick = false; S.partial = false; S.lastListCall = null; S.history = []; S.greeted = false; S.busy = false; S.pending = null; S.lastAsked = ''; S.replyLang = ''; S.transcribing = false; S.startMicWhenReady = false;
    setSub();
    setReplyLang('');
    ui.log.textContent = ''; ui.chips.textContent = ''; ui.status.textContent = ''; ui.status.dataset.s = ''; ui.stage.classList.remove('compact');
    renderScope();
    ui.send.disabled = false; syncLive(); livePrefetch();
    if (S.open && sym) ensureReport();
  }
  function onRoute() {
    const sym = currentSymbol(), pg = sym ? 'stock' : pageKind();
    ui.fab.classList.toggle('hidden', !pg);
    if (!pg) { if (S.open) closePanel(); if (S.sym || S.page) { resetForSymbol(null); S.page = null; delete ui.panel.dataset.page; } return; }
    if (pg === 'stock') {
      if (sym !== S.sym || S.page !== 'stock') {
        const back = onPage(); S.page = 'stock'; ui.panel.dataset.page = 'stock'; resetForSymbol(sym);
        if (back) { const f = document.getElementById('pvFoot'); if (f) f.textContent = 'Answers come only from the company’s latest annual report and con-call transcripts. Not investment advice.'; ui.scope.classList.remove('hidden'); renderScope(); }
      }
      return;
    }
    if (S.page !== pg) resetForPage(pg);    // a new screen or a re-run keeps the conversation (#/screen/<query>, #/stress/<list>)
  }
  // v71: the Screener / Stress test: no documents to load, typed questions go to /page-chat, Talk to Plutus gets the page's tools
  function resetForPage(pg) {
    resetForSymbol(null);
    S.page = pg; S.pchat = []; ui.panel.dataset.page = pg;
    ui.status.classList.add('hidden'); ui.scope.classList.add('hidden');
    ui.form.classList.remove('disabled'); ui.input.disabled = false; ui.send.disabled = false; ui.mic.disabled = false; ui.orbBtn.disabled = false;
    const foot = document.getElementById('pvFoot');
    if (foot) foot.textContent = pg === 'screen' ? 'Plutus builds and runs screens; it doesn’t recommend companies. Not investment advice.' : 'Answers come only from your stress-test results on this page. Not investment advice.';
    ui.input.placeholder = ui.placeholder = pg === 'screen' ? 'Describe the companies you want, e.g. debt-free IT companies with ROE above 20…' : 'Ask about your stress test, or try a what-if…';
    setSub(); syncLive(); livePrefetch(); setOrb();
  }

  // v11: which voice features the Worker offers (speech-to-text with language detection, multi-language HD voice)
  async function loadCaps() {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 7000);
    try {
      const r = await fetch(WORKER + '/caps', { signal: ctrl.signal, cache: 'no-store' });
      const j = await r.json();
      S.caps = j && Number(j.v) >= 11 ? j : { v: 0, stt: false };   // an older Worker answers with its usage text
    } catch (e) { S.caps = { v: 0, stt: false }; } finally { clearTimeout(t); }
    if (!ui) return;
    if (!SR && canRecord() && S.caps.stt) { ui.mic.classList.remove('off'); ui.mic.title = 'Ask by voice'; ui.lang.classList.remove('hidden'); }
    syncMicLang(); syncLive(); livePrefetch();
    if (!ui.set.classList.contains('hidden')) renderSettings();
  }
  function init() {
    build();
    loadCaps();
    window.addEventListener('hashchange', onRoute);
    window.addEventListener('plutus:company', setSub);
    window.addEventListener('pagehide', () => { stopLive(); stopSpeaking(); abortListening(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { stopSpeaking(); Orb.stop(); }   /* a live call goes on in the background (like a phone call); its 45 s quiet timer ends it */ else if (S.open) Orb.start(); });
    onRoute();
    window.PlutusVoice = { open: openPanel, minimize: minimizePanel, close: closePanel, ask, askWhenReady, _deleteConversation: deleteConversation, _retrieve: retrieve, _detectLang: detectLang, _requestedLang: requestedLang, _searchText: searchText, _state: S, _orb: Orb, talk: startLive, endTalk: stopLive, _live: L, _liveSearch: liveSearch }; // handy for debugging / tests
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();

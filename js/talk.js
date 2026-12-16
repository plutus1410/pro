/* ============================================================
   PLUTUS — "Talk to Plutus" (v68): the browser side of a LIVE voice conversation with Gemini Live.
   The design is Nishpaksh's live/talk.js (the news app's voice guide), adapted to Plutus:
     • no logins: the Worker's POST /live-token counts conversations per visitor and site-wide, and mints a ONE-USE token
       locked to the Live model, the instruction and the tools (the Gemini key never reaches the browser)
     • the documents are big (annual reports, con-call transcripts) and may still be preparing, so the guide does not get
       them in its instruction: it calls search_report and THIS PAGE answers with the best passages (the same search Ask
       Plutus already uses), or "still preparing"
     • show_section scrolls the stock page to the part the guide is talking about
     • every number the guide says is checked here against what it was given (unverifiedNumbers): the captions flag a
       figure that is in none of its sources
   No design in here: voice.js draws the panel from the callbacks. Exposed as window.PlutusTalk (and module.exports for
   the node tests in tests/talk.test.js).

     const talk = PlutusTalk.createTalk({ tokenUrl, introBase: 'audio/live/', onState, onTranscript, onLevel, onSlow,
       onSearch: async (query, source) => ({ passages: [...] } | { status: 'preparing', ... }), onShow: (section) => ...,
       onMetric, onGrant, onEnd, onError });
     await talk.start({ brief, lang, style });     // from a tap (the browser asks for the microphone then)
     talk.skipIntro(); talk.setMuted(true); talk.nudge('Speak more slowly.'); talk.stop();

   Gemini's Live API: audio in 16 kHz 16-bit PCM, out 24 kHz. States: idle, connecting, intro, listening, thinking,
   speaking, ended.
   ============================================================ */
(function (root) {
  'use strict';
  const WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
  const IN_RATE = 16000, OUT_RATE = 24000;
  const CLIP_RATE = { slow: 0.88, natural: 1, fast: 1.12 };  // one recording per voice: the pace choice is its playback speed
  const CLIP_LEAD_S = 0.25;         // v70: was 1.2 s (room for a Bluetooth headset to switch to the mic); a quarter second is enough and feels instant
  const FILLERS = 3;                // filler-<Voice>-<lang>-1..3.m4a: "let me check the report" while search_report runs
  const FILLER_AFTER_MS = 700;      // a search that answers sooner than this needs no filler
  const BARGE = { minLevel: 0.03, ratio: 3, ms: 180 }; // v92: a clear voice for 0.18 s stops the welcome
  const CLIP_WAIT_MS = 4000, INTRO_WAIT_MS = 15000, INTRO_MAX_MS = 30000;
  const MIC_HINT_MS = 3500, MIC_GIVEUP_MS = 45000;   // v119: the microphone prompt
  const THINK_AFTER_MS = 500, THINK_MAX_MS = 60000, TOOL_STALL_MS = 1800, NO_ANSWER_MS = 7000, SLOW_AFTER_MS = 2500;
  const PING_SECONDS = 15, IDLE_SECONDS = 45, WRAP_UP_SECONDS = 20;
  const VOICES = ['Charon', 'Kore', 'Orus', 'Zephyr', 'Autonoe', 'Umbriel', 'Erinome', 'Laomedeia', 'Schedar', 'Achird', 'Sadachbia'];

  /* -------------------------------------------------- audio conversion (pure) */
  function floatTo16kPcm(float32, inRate) {
    const ratio = inRate / IN_RATE;
    const n = ratio <= 1 ? float32.length : Math.floor(float32.length / ratio);
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      let v;
      if (ratio <= 1) v = float32[i];
      else {
        const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.min(float32.length, Math.floor((i + 1) * ratio)));
        let sum = 0; for (let j = a; j < b; j++) sum += float32[j];
        v = sum / (b - a);
      }
      v = Math.max(-1, Math.min(1, v));
      out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
    }
    return out;
  }
  function pcm16ToFloat32(int16) {
    const out = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) out[i] = int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff);
    return out;
  }
  // 24 kHz guide audio -> the AudioContext's rate, chunk after chunk without seams (each chunk resampled alone clicks at the joins)
  class Resampler {
    constructor(inRate, outRate) { this.step = inRate / outRate; this.same = inRate === outRate; this.reset(); }
    reset() { this.pos = 0; this.last = 0; }
    process(f) {
      if (this.same || !f.length) return f;
      const n = f.length, out = new Float32Array(Math.ceil((n - this.pos) / this.step) + 2);
      let pos = this.pos, k = 0;
      for (;;) {
        const i = Math.floor(pos);
        if (i + 1 >= n) break;
        const a = i < 0 ? this.last : f[i];
        out[k++] = a + (f[i + 1] - a) * (pos - i);
        pos += this.step;
      }
      this.pos = pos - n; this.last = f[n - 1];
      return out.subarray(0, k);
    }
  }
  const b64enc = (s) => (typeof btoa === 'function' ? btoa(s) : Buffer.from(s, 'binary').toString('base64'));
  const b64dec = (s) => (typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary'));
  function int16ToBase64(int16) {
    const bytes = new Uint8Array(int16.length * 2), view = new DataView(bytes.buffer);
    for (let i = 0; i < int16.length; i++) view.setInt16(i * 2, int16[i], true);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return b64enc(s);
  }
  function bytesToInt16(s) {   // a binary string of little-endian 16-bit samples (even length)
    const n = s.length >> 1, out = new Int16Array(n);
    for (let i = 0; i < n; i++) { const v = s.charCodeAt(i * 2) | (s.charCodeAt(i * 2 + 1) << 8); out[i] = v >= 0x8000 ? v - 0x10000 : v; }
    return out;
  }
  function base64ToInt16(b64) {
    const s = b64dec(b64), n = s.length >> 1, view = new DataView(new ArrayBuffer(n * 2));
    for (let i = 0; i < n * 2; i++) view.setUint8(i, s.charCodeAt(i));
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true);
    return out;
  }
  const rms = (f) => { let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i]; return f.length ? Math.sqrt(s / f.length) : 0; };

  /* -------------------------------------------------- the noise gate (pure)
     Room noise sent as it is keeps Gemini's speech detector thinking "still talking", so it never answers. The gate learns
     how loud the room is and lets audio through only while something clearly louder happens; the rest goes as zeros. */
  const GATE = { minLevel: 0.012, ratio: 2, hangMs: 500, riseMs: 8000, maxFloor: 0.02, warmMs: 600 };
  class NoiseGate {
    constructor(opts) { this.c = Object.assign({}, GATE, opts || {}); this.floor = null; this.age = 0; this.lastOpen = -Infinity; this.open = false; }
    process(level, ms) {
      const c = this.c;
      this.age += ms;
      if (this.floor === null) this.floor = Math.min(level, c.maxFloor);
      else if (this.age < c.warmMs) this.floor = Math.min(c.maxFloor, this.floor + (level - this.floor) * 0.3);
      else if (level < this.floor) this.floor = this.floor + (level - this.floor) * 0.5;
      else this.floor = Math.min(c.maxFloor, this.floor + (level - this.floor) * Math.min(1, ms / c.riseMs));
      if (level > Math.max(c.minLevel, this.floor * c.ratio)) this.lastOpen = this.age;
      this.open = this.age - this.lastOpen <= c.hangMs;
      return this.open;
    }
  }

  /* -------------------------------------------------- numbers the guide said that none of its sources has (pure)
     The spoken transcript says numbers in words or digits ("4,200 crore", "21 percent", "twelve point five"). Digits are
     compared with the numbers in the brief and in every passage search_report returned; small whole numbers (years, counts
     up to 31, list positions) are left alone. Indian grouping (4,20,000) and Western (420,000) both normalise. */
  const numsIn = (text) => {
    const out = [];
    String(text || '').replace(/(\d[\d,]*(?:\.\d+)?)/g, (m) => { const v = m.replace(/,/g, ''); if (/^\d+(\.\d+)?$/.test(v)) out.push(v.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')); return m; });
    return out;
  };
  function unverifiedNumbers(said, sources) {
    const known = new Set();
    (Array.isArray(sources) ? sources : [sources]).forEach((s) => numsIn(s).forEach((n) => {
      known.add(n);
      const x = Number(n);
      if (isFinite(x)) { known.add(String(Math.round(x))); known.add(String(Math.round(x * 10) / 10)); known.add(String(Math.round(Math.abs(x)))); }
    }));
    const bad = [];
    numsIn(said).forEach((n) => {
      const x = Number(n);
      if (!isFinite(x)) return;
      if (Number.isInteger(x) && (x <= 31 || (x >= 1990 && x <= 2040))) return;          // counts, list positions, dates, years
      if (known.has(n) || known.has(String(Math.round(x))) || known.has(String(Math.round(x * 10) / 10))) return;
      if (!bad.includes(n)) bad.push(n);
    });
    return bad;
  }

  /* -------------------------------------------------- the protocol (pure) */
  function setupMessage(o) {
    const speech = { voiceConfig: { prebuiltVoiceConfig: { voiceName: o.voice || 'Kore' } } };
    const setup = {
      model: `models/${o.model}`,
      systemInstruction: { parts: [{ text: o.instruction }] },
      inputAudioTranscription: {}, outputAudioTranscription: {},
      tools: o.tools || [],
      realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: o.silenceMs || 500, prefixPaddingMs: 100 } },
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: speech }
    };
    if (o.thinking) setup.generationConfig.thinkingConfig = o.thinking;
    return { setup };
  }
  const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);

  // Understands the server's messages; no audio, no socket: `send(obj)` and the callbacks are all it touches.
  class LiveProtocol {
    constructor(o) {
      this.sections = new Set(o.sections || []);
      this.send = o.send; this.on = o.on || {};
      this.lines = [];                       // {role: 'you' | 'guide', text, open}
    }
    _said(role, text) {
      if (!text) return;
      const last = this.lines[this.lines.length - 1];
      if (last && last.role === role && last.open) last.text += text;
      else this.lines.push({ role, text, open: true, id: this.lines.length });
      if (this.on.transcript) this.on.transcript(this.lines.map((l) => ({ role: l.role, text: l.text, id: l.id, open: l.open })));
    }
    _close() { this.lines.forEach((l) => { l.open = false; }); }
    handle(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.setupComplete && this.on.ready) this.on.ready();
      const sc = msg.serverContent;
      if (sc) {
        ((sc.modelTurn && sc.modelTurn.parts) || []).forEach((p) => {
          const d = p.inlineData;
          if (d && d.data && String(d.mimeType || 'audio/pcm').indexOf('audio/') === 0 && this.on.audio) {
            // v131: a chunk with an odd number of bytes would shift every later sample by one byte (loud noise):
            // the spare byte waits for the next chunk
            const raw = (this._carry || '') + b64dec(d.data), even = raw.length & ~1;
            this._carry = raw.slice(even);
            if (even) this.on.audio(bytesToInt16(raw.slice(0, even)));
          }
        });
        if (sc.inputTranscription && sc.inputTranscription.text) this._said('you', sc.inputTranscription.text);
        if (sc.outputTranscription && sc.outputTranscription.text) this._said('guide', sc.outputTranscription.text);
        if (sc.interrupted) { this._carry = ''; this._close(); if (this.on.interrupted) this.on.interrupted(); }
        if (sc.turnComplete) { this._carry = ''; this._close(); if (this.on.turnComplete) this.on.turnComplete(); }
      }
      if (msg.toolCall) this._tools(msg.toolCall.functionCalls || []);
      if (msg.goAway && this.on.goAway) this.on.goAway(msg.goAway.timeLeft);
    }
    // Every function here is an ordinary (blocking) one: the guide stops and waits for the answer, so it is never sent
    // SILENT (that would leave it waiting until the visitor speaks again).
    _tools(calls) {
      const now = [], later = [];
      calls.forEach((fc) => {
        if (this.on.tool) this.on.tool(fc.name);
        const args = fc.args || {};
        if (fc.name === 'search_report') {
          const query = clean(args.query, 300), source = ['all', 'annual_report', 'con_calls'].includes(args.source) ? args.source : 'all';
          later.push(Promise.resolve().then(() => (query && this.on.search ? this.on.search(query, source) : null)).catch(() => null).then((r) => ({
            id: fc.id, name: fc.name,
            response: r && typeof r === 'object' ? r : { error: 'The search could not be run. Answer from the company data you have, and say the documents could not be searched just now.' }
          })));
          return;
        }
        if (fc.name === 'get_con_call') {
          const call = clean(args.call, 40) || 'latest', part = clean(args.part, 30) || 'questions';
          later.push(Promise.resolve().then(() => (this.on.conCall ? this.on.conCall(call, part) : null)).catch(() => null).then((r) => ({
            id: fc.id, name: fc.name,
            response: r && typeof r === 'object' ? r : { error: 'The transcript could not be read just now. Use search_report instead.' }
          })));
          return;
        }
        // v71: the page's own functions (run_screen, set_scenario, set_custom_scenario, get_results …) are answered by the page
        if (fc.name !== 'show_section' && this.on.call) {
          later.push(Promise.resolve().then(() => this.on.call(fc.name, args)).catch(() => null).then((r) => ({
            id: fc.id, name: fc.name, response: r && typeof r === 'object' ? r : { error: 'That could not be done just now.' }
          })));
          return;
        }
        let result = { error: 'unknown function' };
        if (fc.name === 'show_section') {
          const s = clean(args.section, 40);
          if (this.sections.has(s)) { if (this.on.show) this.on.show(s); result = { result: 'shown' }; }
          else result = { error: 'no such section; use one of: ' + [...this.sections].join(', ') };
        }
        now.push({ id: fc.id, name: fc.name, response: result });
      });
      if (now.length) { this.send({ toolResponse: { functionResponses: now } }); if (this.on.toolReplied) this.on.toolReplied(); }
      if (later.length) Promise.all(later).then((rs) => { this.send({ toolResponse: { functionResponses: rs } }); if (this.on.toolReplied) this.on.toolReplied(); });
    }
  }

  const WORKLET = `class PcmTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(0); }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) { const next = new Float32Array(this.buf.length + ch.length); next.set(this.buf); next.set(ch, this.buf.length); this.buf = next;
      if (this.buf.length >= 1600) { this.port.postMessage(this.buf); this.buf = new Float32Array(0); } }
    return true;
  }
}
registerProcessor("pcm-tap", PcmTap);`;

  class TalkError extends Error { constructor(code, message, extra) { super(message || code); this.code = code; Object.assign(this, extra || {}); } }

  /* -------------------------------------------------- the controller (needs a browser) */
  function createTalk(opts) {
    const o = Object.assign({ introBase: 'audio/live/', onState() {}, onTranscript() {}, onLevel() {}, onEnd() {}, onError() {} }, opts);
    let state = 'idle', ctx = null, stream = null, ws = null, proto = null, grant = null, outRs = null;
    let tapNode = null, tapSource = null, silent = null, muted = false, micOn = false, ending = false;
    let thinkTimer = null, voiced = false, lastVoice = 0, thinkSince = 0, pingTimer = null, introDone = false, ready = false;
    let introStop = null, introWake = null, readyWake = null, wsOpenAt = 0;
    let toolReplyAt = 0, silentAt = 0, nudged = false, askEnd = 0, firstTool = 0, toolCount = 0, searching = 0;
    let nextAt = 0, quietTimer = null, idleTimer = null, maxTimer = null, wrapTimer = null, lastActive = 0, slow = false;
    let curVoice = 'Charon', curLang = 'en', lastFiller = 0, runId = 0;
    let noMic = false, skipMicNow = null;   // v133: a conversation without a microphone (typed questions, spoken answers)
    const playing = new Set(), clipBytes = new Map();
    // v131: everything the guide says goes through one gain node, so the end of an answer can fade out (no click or
    // burst when the last stretch stops mid-wave) and the next answer starts clean
    let outGain = null;
    const out = () => { if (!outGain && ctx) { outGain = ctx.createGain(); outGain.connect(ctx.destination); } return outGain || ctx.destination; };
    function fadeOutEnd() {
      if (!ctx || !outGain || !playing.size) return;
      const end = nextAt, g = outGain.gain, t0 = Math.max(ctx.currentTime, end - 0.03);
      try { g.cancelScheduledValues(ctx.currentTime); g.setValueAtTime(1, t0); g.linearRampToValueAtTime(0, end); g.setValueAtTime(0, end + 0.005); g.linearRampToValueAtTime(1, end + 0.06); } catch (e) { /* no fade */ }
      if (outRs) outRs.reset();
    }

    const set = (s) => {
      if (state === s) return;
      state = s;
      if (slow && s !== 'thinking') { slow = false; if (o.onSlow) o.onSlow(false); }
      o.onState(s);
    };
    const touch = () => { lastActive = Date.now(); };

    // v132: the voice model sometimes sends a short burst of clipped noise (full-scale, hiss-like) at the end of an
    // answer — the "strange sound" after Plutus stops talking. Such stretches are silenced (with short fades), speech
    // never reaches full scale with that much hiss, so it is left alone.
    function quietBursts(int16) {
      const W = 480, n = int16.length; let out = null;
      for (let i = 0; i < n; i += W) {
        const e = Math.min(n, i + W); let m = 0, z = 0, p = 0;
        for (let k = i; k < e; k++) { const x = int16[k]; const ax = x < 0 ? -x : x; if (ax > m) m = ax; if ((x >= 0) !== (p >= 0)) z++; p = x; }
        if (m >= 30500 && z / (e - i) >= 0.1) {
          if (!out) out = Int16Array.from(int16);
          for (let k = i; k < e; k++) out[k] = 0;
          const f0 = Math.max(0, i - 48); for (let k = f0; k < i; k++) out[k] = Math.round(out[k] * (i - k) / 48);
        }
      }
      return out || int16;
    }
    function playPcm(int16) {
      if (!ctx || ending) return;
      touch();
      if (askEnd) { if (o.onMetric) o.onMetric({ firstAudioMs: Date.now() - askEnd, firstToolMs: firstTool ? firstTool - askEnd : null, tools: toolCount }); askEnd = 0; firstTool = 0; toolCount = 0; }
      if (!outRs) outRs = new Resampler(OUT_RATE, ctx.sampleRate);
      const f = outRs.process(pcm16ToFloat32(quietBursts(int16)));
      if (!f.length) return;
      const at = Math.max(ctx.currentTime + 0.02, nextAt);
      if (at > nextAt + 1e-4) { const m = Math.min(f.length, Math.floor(ctx.sampleRate * 0.003)); for (let i = 0; i < m; i++) f[i] *= i / m; }   // a new stretch: 3 ms fade-in, no click
      const buf = ctx.createBuffer(1, f.length, ctx.sampleRate);
      buf.copyToChannel(f, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(out()); src.start(at);
      nextAt = at + buf.duration;
      playing.add(src);
      voiced = false;
      set('speaking');
      src.onended = () => { playing.delete(src); clearTimeout(quietTimer); quietTimer = setTimeout(() => { if (!playing.size && !ending && (micOn || noMic)) set('listening'); }, 250); };
    }
    function interrupt() {
      if (o.onInterrupted) o.onInterrupted();
      playing.forEach((s) => { try { s.onended = null; s.stop(); } catch (e) { /* stopped */ } });
      playing.clear(); nextAt = 0; if (outRs) outRs.reset();
      if (outGain) { try { outGain.gain.cancelScheduledValues(ctx.currentTime); outGain.gain.setValueAtTime(1, ctx.currentTime); } catch (e) { /* fine */ } }
      if ((micOn || noMic) && !ending) set('listening');
    }
    // the question was heard but nothing came back: "Go ahead and answer now." once per question (it always unsticks the model)
    function watchdog(now) {
      if (!askEnd || nudged || !ready || ending || searching || playing.size || !ws || ws.readyState !== 1) return;
      const afterTool = toolReplyAt > askEnd && now - toolReplyAt > TOOL_STALL_MS;
      const noAnswer = silentAt <= askEnd && now - askEnd > NO_ANSWER_MS;
      if (!afterTool && !noAnswer) return;
      nudged = true;
      if (o.onMetric) o.onMetric({ nudged: afterTool ? 'after-tool' : 'no-answer', afterMs: now - askEnd });
      proto.send({ realtimeInput: { text: 'Go ahead and answer now.' } });
    }
    let micStarting = false;
    async function startMic() {
      if (micOn || micStarting || ending || !ctx || !stream) return;
      micStarting = true; // v92: it's now called early, so two calls must not open two taps
      tapSource = ctx.createMediaStreamSource(stream);
      silent = ctx.createGain(); silent.gain.value = 0; silent.connect(ctx.destination);
      const gate = new NoiseGate(), gateOn = !grant || grant.noise_gate !== false;
      let bargeMs = 0; const early = [];
      const pcmMsg = (f32) => JSON.stringify({ realtimeInput: { audio: { data: int16ToBase64(floatTo16kPcm(f32, ctx.sampleRate)), mimeType: `audio/pcm;rate=${IN_RATE}` } } });
      const onChunk = (f32) => {
        if (muted) return;
        const ms = (f32.length / ctx.sampleRate) * 1000, level = rms(f32), voice = gate.process(level, ms);
        o.onLevel(voice ? level : 0);
        // v92: talking over the welcome stops it at once. The welcome is a recording the browser plays (not the AI), so the
        // AI can't hear it to stop; this listens for a clear voice (louder than any echo left after echo cancellation).
        if (introPlaying) {
          if (level > Math.max(BARGE.minLevel, (gate.floor || 0) * BARGE.ratio)) { bargeMs += ms; if (bargeMs >= BARGE.ms) stopIntro(); }
          else bargeMs = Math.max(0, bargeMs - ms / 2);
        }
        if (voice) { touch(); if (!playing.size && state !== 'speaking') { voiced = true; lastVoice = Date.now(); if (state === 'thinking') set('listening'); } }
        const chunk = voice || !gateOn ? f32 : new Float32Array(f32.length);
        // v92: the mic opens while the welcome plays; until the line is ready, speech is kept (up to 8 s) and sent first
        if (!ws || ws.readyState !== 1 || !ready) { if (voice || early.length) { early.push(chunk); if (early.length * ms > 8000) early.shift(); } return; }
        while (early.length) ws.send(pcmMsg(early.shift()));
        ws.send(pcmMsg(chunk));
      };
      try {
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url);
        tapNode = new AudioWorkletNode(ctx, 'pcm-tap'); tapNode.port.onmessage = (e) => onChunk(e.data);
      } catch (e) {
        tapNode = ctx.createScriptProcessor(2048, 1, 1);
        tapNode.onaudioprocess = (ev) => onChunk(new Float32Array(ev.inputBuffer.getChannelData(0)));
      }
      tapSource.connect(tapNode); tapNode.connect(silent);
      micStarting = false; micOn = true; touch(); if (introDone && !playing.size) set('listening'); // v92: during the welcome the state stays 'intro'
      thinkTimer = setInterval(() => {
        const now = Date.now();
        if (state === 'listening' && voiced && !playing.size && now - lastVoice > THINK_AFTER_MS) { voiced = false; thinkSince = now; askEnd = lastVoice; firstTool = 0; toolCount = 0; nudged = false; set('thinking'); }
        else if (state === 'thinking') {
          touch();
          if (!slow && now - thinkSince > SLOW_AFTER_MS) { slow = true; if (o.onSlow) o.onSlow(true); }
          if (now - thinkSince > THINK_MAX_MS) set('listening');
        }
        watchdog(now);
      }, 150);
    }
    const maybeOpenMic = () => { if (introDone && ready && !ending) startMic(); };

    const post = (body, extra) => fetch(o.tokenUrl, Object.assign({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, extra || {}));
    async function grantFor(brief, lang, style, page) {
      let r; const t0 = Date.now();
      try { r = await post({ brief, lang, style, page: page || 'stock' }); } catch (e) { throw new TalkError('network', 'could not reach Plutus'); }
      let j = {}; try { j = await r.json(); } catch (e) { /* no body */ }
      if (r.ok && j.token) { if (o.onMetric) o.onMetric({ grantMs: Date.now() - t0 }); return j; }
      const code = r.status === 429 ? 'limit' : r.status === 503 && j.error === 'busy' ? 'busy' : r.status === 503 && (j.error === 'off' || j.error === 'not_configured') ? 'off' : r.status === 403 ? 'origin' : 'unavailable';
      throw new TalkError(code, j.error || `HTTP ${r.status}`, code === 'limit' ? { resetsAt: j.resets_at || null, scope: j.scope || 'hour' } : {});
    }

    // the intro recording (intro-<Voice>-<lang>.m4a, scripts/live_clips.py): it starts at the tap while mic, token and socket happen behind it
    const safeVoice = (v) => (VOICES.includes(v) ? v : 'Charon');
    const clipLang = (l) => (l === 'hi' ? 'hi' : 'en');
    // v71: one welcome per kind of page: intro (a stock), intro_screen (the screener), intro_stress (the stress test)
    let introKind = 'intro';
    const kindOf = (k) => (k === 'screen' || k === 'stress' ? 'intro_' + k : 'intro');
    const clipName = (voice, lang, kind) => `${kind || introKind}-${safeVoice(voice)}-${clipLang(lang)}.m4a`;
    const fillerName = (voice, lang, n) => `filler-${safeVoice(voice)}-${clipLang(lang)}-${n}.m4a`;
    // the recording from the site (audio/live/*.m4a, made by the live-clips Action); if it isn't there, the Worker makes it
    // once with Gemini text-to-speech and keeps it (GET /live-clip). Fetched when a stock page opens, so the tap is instant.
    const clipReady = new Set();
    function fetchClip(name) {
      if (!clipBytes.has(name)) clipBytes.set(name, (async () => {
        const get = async (u) => { try { const r = await fetch(u); return r.ok ? await r.arrayBuffer() : null; } catch (e) { return null; } };
        let b = await get(o.introBase + name);
        if (!b && o.clipUrl) b = await get(`${o.clipUrl}?name=${encodeURIComponent(name.replace(/\.m4a$/, ''))}&v=3`); // v93: &v=3 skips the browser's copy of older welcomes
        if (b && b.byteLength > 1000) clipReady.add(name); else { clipBytes.delete(name); return null; }   // try again next time
        return b;
      })());
      return clipBytes.get(name);
    }
    // the tap is answered at once: a soft two-note chime, only when the welcome recording isn't ready to play yet
    function chime() {
      try {
        const t = ctx.currentTime + 0.01;
        [[660, 0], [880, 0.09]].forEach(([f, d]) => {
          const osc = ctx.createOscillator(), g = ctx.createGain();
          osc.type = 'sine'; osc.frequency.value = f; osc.connect(g); g.connect(ctx.destination);
          g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.12, t + d + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.22);
          osc.start(t + d); osc.stop(t + d + 0.25);
        });
      } catch (e) { /* no chime */ }
    }
    function warm() { post({ warm: 1 }).catch(() => {}); }
    function preload(p) { p = p || {}; fetchClip(clipName(p.voice, p.lang, kindOf(p.page))); }   // the voice is fixed (Charon) by the page and the Worker
    async function playBytes(bytes, rate, lead) {
      const buf = await ctx.decodeAudioData(bytes.slice(0));
      if (!ctx || ending) return 0;
      if (ctx.state !== 'running') { try { await ctx.resume(); } catch (e) { /* below */ } }
      const src = ctx.createBufferSource();
      src.buffer = buf; src.playbackRate.value = rate || 1; src.connect(out());
      const at = Math.max(ctx.currentTime + (lead || 0.02), nextAt);
      src.start(at); nextAt = at + buf.duration / (rate || 1);
      playing.add(src);
      src.onended = () => { playing.delete(src); clearTimeout(quietTimer); quietTimer = setTimeout(() => { if (!playing.size && !ending && (micOn || noMic)) set('listening'); }, 250); };
      return { at, seconds: buf.duration / (rate || 1), src };
    }
    async function playFiller() {
      if (!ctx || ending || playing.size) return;
      let n = 1 + Math.floor(Math.random() * FILLERS); if (n === lastFiller) n = (n % FILLERS) + 1; lastFiller = n;
      const bytes = await fetchClip(fillerName(curVoice, curLang, n));
      if (!bytes || !ctx || ending || !searching || playing.size) return;    // no recording, or the answer already started
      try { await playBytes(bytes, 1, 0.02); touch(); set('speaking'); } catch (e) { /* the answer follows anyway */ }
    }
    async function search(query, source, run) {
      searching++;
      const t0 = Date.now(), filler = source === 'page' ? 0 : setTimeout(playFiller, FILLER_AFTER_MS);   // "let me check the report" fits documents only
      let r = null;
      const job = run ? run() : o.onSearch ? o.onSearch(query, source) : null;
      try { r = job ? await Promise.race([Promise.resolve(job), new Promise((res) => setTimeout(() => res(null), 9000))]) : null; }
      catch (e) { r = null; }
      finally { clearTimeout(filler); searching--; }
      touch();
      if (o.onMetric) o.onMetric({ searchMs: Date.now() - t0, query, source, found: r && r.passages ? r.passages.length : r && r.questions ? r.questions.length : 0 });
      return r;
    }
    // v92: the welcome recording can be stopped by the visitor's voice (see onChunk) or by "skip"
    let introPlaying = false;
    function stopIntro() {
      if (!introPlaying) return;
      introPlaying = false;
      interrupt();
      if (o.onMetric) o.onMetric({ introStoppedByVoice: true });
    }
    function startClip(lang, voice, after, pace) {
      const run = { cancelled: false, seconds: 0 };
      run.started = (async () => {
        const bytes = await fetchClip(clipName(voice, lang));
        if (!bytes || run.cancelled || ending || !ctx) return false;
        try {
          await after;
          if (run.cancelled || ending || !ctx) return false;
          const p = await playBytes(bytes, CLIP_RATE[pace] || 1, CLIP_LEAD_S);
          if (!p) return false;
          run.seconds = p.seconds;
          introPlaying = true;
          const prev = p.src.onended; p.src.onended = (e) => { introPlaying = false; if (prev) prev.call(p.src, e); };
          setTimeout(() => { if (!ending && playing.has(p.src)) set('intro'); }, Math.max(0, (p.at - ctx.currentTime) * 1000));
          return true;
        } catch (e) { return false; }
      })();
      return run;
    }
    const sleep = (ms, stopper) => new Promise((resolve) => { const t = setTimeout(resolve, ms); stopper(() => { clearTimeout(t); resolve(); }); });
    // no recording: the guide says the welcome itself (the words in intro.json), in its own voice, before the mic opens
    async function playIntro(lang) {
      let words = null;
      try { const j = await (await fetch(o.introBase + 'intro.json')).json(); words = j && (introKind === 'intro' ? j[clipLang(lang)] || j.en : j[`${introKind.slice(6)}_${clipLang(lang)}`] || j[`${introKind.slice(6)}_en`]); } catch (e) { /* none */ }
      if (ending || !Array.isArray(words) || !words.length) return;
      set('intro');
      if (!ready) await sleep(INTRO_WAIT_MS, (stop) => { readyWake = stop; });
      readyWake = null;
      if (ending || !ready) return;
      proto.send({ realtimeInput: { text: `${lang === 'hi' ? 'In Hindi, say' : 'Say'} this aloud now, exactly as written, and nothing else. Do not call any function. "${words.join(' ')}"` } });
      // v70: the mic opens straight away (the visitor can talk over the welcome; echo cancellation keeps the guide's own voice out)
    }
    function openSocket() {
      wsOpenAt = Date.now();
      ws = new WebSocket(`${o.wsUrl || WS_URL}?access_token=${encodeURIComponent(grant.token)}`);
      proto = new LiveProtocol({
        sections: grant.sections,
        send: (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m)),
        on: {
          ready: () => { ready = true; if (o.onMetric) o.onMetric({ socketReadyMs: Date.now() - wsOpenAt }); if (readyWake) readyWake(); maybeOpenMic(); },
          audio: playPcm,
          interrupted: interrupt,
          toolReplied: () => { toolReplyAt = Date.now(); },
          turnComplete: () => { touch(); fadeOutEnd(); if (askEnd) silentAt = Date.now(); if (introWake) introWake(); if (state === 'thinking' && !playing.size) set('listening'); if (o.onTurnComplete) o.onTurnComplete(); },
          tool: (name) => { if (askEnd && !firstTool) firstTool = Date.now(); toolCount++; if (o.onTool) o.onTool(name); },
          search,
          call: (name, args) => search(name, 'page', () => (o.onCall ? o.onCall(name, args) : null)),
          conCall: (call, part) => search(call + ' ' + part, 'con_call', () => (o.onConCall ? o.onConCall(call, part) : null)),
          show: (s) => { touch(); if (o.onShow) o.onShow(s); },
          transcript: (lines) => { touch(); o.onTranscript(lines); },
          goAway: () => end('goaway')
        }
      });
      ws.onopen = () => ws.send(JSON.stringify(setupMessage({ model: grant.model, instruction: grant.instruction, voice: grant.voice, tools: grant.tools, silenceMs: Number(grant.silence_ms) || 500, thinking: grant.thinking || null })));
      ws.onmessage = async (e) => { try { proto.handle(JSON.parse(typeof e.data === 'string' ? e.data : await e.data.text())); } catch (err) { /* one bad frame does not end it */ } };
      ws.onerror = () => {};
      ws.onclose = (e) => { if (!ending) end(ready ? 'closed' : 'refused', `${e.code} ${e.reason || ''}`.trim()); };
    }
    function endSession() {
      clearInterval(pingTimer);
      const id = grant && grant.session; if (!id) return;
      grant.session = null;
      post({ end: id }, { keepalive: true }).catch(() => {});
    }
    function startPings() {
      const id = grant && grant.session; if (!id) return;
      pingTimer = setInterval(() => { post({ ping: id }).catch(() => {}); }, PING_SECONDS * 1000);
    }
    function end(reason, detail, extra) {
      if (ending) return;
      ending = true;
      clearTimeout(quietTimer); clearInterval(thinkTimer); clearInterval(idleTimer); clearTimeout(maxTimer); clearTimeout(wrapTimer);
      try { if (introStop) introStop(); if (readyWake) readyWake(); if (introWake) introWake(); } catch (e) { /* done */ }
      try { playing.forEach((s) => { s.onended = null; s.stop(); }); } catch (e) { /* done */ }
      playing.clear();
      try { if (ws && ws.readyState <= 1) ws.close(1000); } catch (e) { /* done */ }
      try { if (tapNode) { if (tapNode.port) tapNode.port.onmessage = null; else tapNode.onaudioprocess = null; tapNode.disconnect(); } if (tapSource) tapSource.disconnect(); } catch (e) { /* done */ }
      try { if (stream) stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* done */ }
      try { if (ctx && ctx.state !== 'closed') ctx.close(); } catch (e) { /* done */ }
      micOn = false;
      endSession();
      set('ended');
      if (reason === 'refused' || reason === 'error') o.onError({ code: reason, message: detail || reason });
      o.onEnd(Object.assign({ reason, detail }, extra || {}));
    }
    async function start(p) {
      p = p || {};
      const style = p.style || {}, lang = p.lang || 'en';
      if (state !== 'idle' && state !== 'ended') return;
      ending = false; muted = false; micOn = false; voiced = false; noMic = false; skipMicNow = null; introDone = false; ready = false; nextAt = 0; searching = 0; askEnd = 0;
      const run = ++runId, stale = () => ending || run !== runId;
      introKind = kindOf(p.page);
      set('connecting');
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.WebSocket) throw new TalkError('unsupported', 'this browser cannot hold a live voice conversation');
        ctx = new AC(); outRs = null; outGain = null;
        const resumed = ctx.resume();
        if (!clipReady.has(clipName(style.voice, lang))) resumed.then(chime);
        let micOpened; const micAsked = new Promise((r) => { micOpened = r; });
        const clip = startClip(lang, style.voice, micAsked, style.pace);
        // v70: the token is asked for at the same moment as the microphone (not after it), so the line is open sooner
        const granting = Promise.resolve(p.brief).then((b) => grantFor(b || {}, lang, style, p.page));
        granting.catch(() => {});
        let mic;
        // v119: on a desktop the browser's microphone prompt is a small box by the address bar, easy to miss (or shown only
        // as an icon). Say so after a few seconds, and stop waiting after 45 s instead of "Connecting…" for ever.
        const micReq = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
        let micWaitT = null, micGiveUpT = null, gaveUp = false;
        const micLate = new Promise((res, rej) => {
          skipMicNow = () => { gaveUp = true; rej(new TalkError('mic_wait', 'the visitor typed instead')); };   // v133: typing while the mic prompt waits
          micWaitT = setTimeout(() => { if (!stale() && o.onMicWait) o.onMicWait(); }, MIC_HINT_MS);
          micGiveUpT = setTimeout(() => { gaveUp = true; rej(new TalkError('mic_wait', 'no answer to the microphone prompt')); }, MIC_GIVEUP_MS);
        });
        micReq.then((st) => { if (gaveUp) try { st.getTracks().forEach((t) => t.stop()); } catch (e) { /* done */ } }, () => {});   // allowed after we stopped waiting: let it go
        try { mic = await Promise.race([micReq, micLate]); }
        catch (e) {
          clearTimeout(micWaitT); clearTimeout(micGiveUpT); skipMicNow = null;
          const code = e instanceof TalkError ? e.code : 'mic';
          // v133: no microphone (blocked, none plugged in, or the prompt not answered) — the conversation still goes ahead
          // without it: typed questions go to the same live guide and it answers out loud, exactly as on a phone
          if (p.allowNoMic && (code === 'mic' || code === 'mic_wait')) { mic = null; noMic = true; if (o.onMicWait) o.onMicWait(false); if (o.onNoMic) o.onNoMic(code); }
          else { micOpened(); granting.then((g) => { if (g && g.session) post({ end: g.session }).catch(() => {}); }).catch(() => {}); if (e instanceof TalkError) throw e; throw new TalkError('mic', 'the microphone is blocked'); } }
        clearTimeout(micWaitT); clearTimeout(micGiveUpT); if (o.onMicWait) o.onMicWait(false);
        micOpened();
        await resumed;
        if (stale()) { try { if (mic) mic.getTracks().forEach((t) => t.stop()); } catch (e) { /* done */ } granting.then((g) => { if (g && g.session) post({ end: g.session }).catch(() => {}); }).catch(() => {}); return; }
        stream = mic;
        startMic(); // v92: listen from the start, so talking during the welcome stops it
        grant = await granting;
        if (stale()) { endSession(); return; }
        curLang = lang; curVoice = grant.voice || style.voice || 'Charon';
        for (let n = 1; n <= FILLERS; n++) fetchClip(fillerName(curVoice, curLang, n));
        if (o.onGrant) o.onGrant({ instruction: grant.instruction, maxSeconds: grant.max_seconds, left: grant.left, model: grant.model, sections: grant.sections });
        openSocket(); startPings();
        const played = await Promise.race([clip.started, new Promise((r) => setTimeout(() => r(false), CLIP_WAIT_MS))]);
        if (played && !ready) await sleep(INTRO_WAIT_MS, (stop) => { readyWake = stop; });   // the welcome is playing; wait for the line
        readyWake = null;
        if (!played) clip.cancelled = true;
        if (stale()) return;
        // v70: the mic opens as soon as the line is ready — the visitor can start talking during the welcome
        if (!played) await playIntro(lang);
        if (stale()) return;
        introDone = true; maybeOpenMic(); touch();
        if ((micOn || noMic) && !playing.size && state !== 'speaking' && state !== 'thinking') set('listening');
        idleTimer = setInterval(() => { if (!muted && Date.now() - lastActive > IDLE_SECONDS * 1000) end('idle'); }, 2000);
        const max = (Number(grant.max_seconds) || 480) * 1000;
        wrapTimer = setTimeout(() => proto && proto.send({ realtimeInput: { text: 'The conversation is about to end. Say a short goodbye in one sentence.' } }), Math.max(0, max - WRAP_UP_SECONDS * 1000));
        maxTimer = setTimeout(() => end('time'), max);
      } catch (e) {
        if (stale()) return;
        const code = e instanceof TalkError ? e.code : 'error';
        end(code, e.message, e instanceof TalkError ? { resetsAt: e.resetsAt, scope: e.scope } : {});
        if (code !== 'error') o.onError({ code, message: e.message, resetsAt: e.resetsAt || null, scope: e.scope || null });
      }
    }
    return {
      start, preload, warm,
      stop: () => end('stopped'),
      nudge: (text) => { if (ws && ws.readyState === 1 && ready && !ending && text) ws.send(JSON.stringify({ realtimeInput: { text: String(text).slice(0, 300) } })); },
      // v110: a typed question during a voice conversation — sent as the visitor's turn; Plutus answers it out loud.
      // Stops the welcome and anything Plutus is still saying, like speaking over it would. Returns false if not connected.
      say: (text) => {
        const t = String(text || '').trim().slice(0, 1000);
        if (!t || !ws || ws.readyState !== 1 || !ready || ending) return false;
        try { if (introPlaying) stopIntro(); interrupt(); } catch (e) { /* nothing playing */ }
        touch(); ws.send(JSON.stringify({ realtimeInput: { text: t } })); return true;
      },
      skipMic: () => { if (skipMicNow) { skipMicNow(); return true; } return false; },   // v133
      get noMic() { return noMic; },
      skipIntro: () => { try { introPlaying = false; if (introWake) introWake(); if (introStop) introStop(); interrupt(); } catch (e) { /* done */ } },
      setMuted: (m) => { muted = !!m; if (!muted) touch(); if (muted && ws && ws.readyState === 1) ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); },
      get muted() { return muted; },
      get state() { return state; }
    };
  }

  const api = { WS_URL, IN_RATE, OUT_RATE, GATE, VOICES, IDLE_SECONDS, WRAP_UP_SECONDS, floatTo16kPcm, pcm16ToFloat32, Resampler, int16ToBase64, base64ToInt16, rms,
    NoiseGate, setupMessage, LiveProtocol, unverifiedNumbers, TalkError, createTalk };
  root.PlutusTalk = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);

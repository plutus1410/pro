// node tests/talk.test.js — the pure parts of js/talk.js (Talk to Plutus)
const assert = require('assert');
const T = require('../js/talk.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };

ok('48k float -> 16k pcm, clipped and averaged', () => {
  const f = new Float32Array(480).fill(0.5); f[0] = 2;
  const p = T.floatTo16kPcm(f, 48000);
  assert.strictEqual(p.length, 160);
  assert.ok(Math.abs(p[5] - Math.round(0.5 * 0x7fff)) <= 1);
});
ok('base64 round trip, little-endian', () => {
  const a = new Int16Array([0, 1, -1, 32767, -32768, 1234]);
  assert.deepStrictEqual([...T.base64ToInt16(T.int16ToBase64(a))], [...a]);
});
ok('resampler joins chunks without a seam', () => {
  const r = new T.Resampler(24000, 48000), whole = new T.Resampler(24000, 48000);
  const sig = Float32Array.from({ length: 600 }, (_, i) => Math.sin(i / 7));
  const a = r.process(sig.subarray(0, 300)), b = r.process(sig.subarray(300));
  const w = whole.process(sig);
  const joined = Float32Array.from([...a, ...b]);
  for (let i = 0; i < Math.min(joined.length, w.length) - 2; i++) assert.ok(Math.abs(joined[i] - w[i]) < 1e-6, 'sample ' + i);
});
ok('noise gate: room noise closed, voice open, hangover', () => {
  const g = new T.NoiseGate();
  for (let i = 0; i < 20; i++) g.process(0.005, 100);
  assert.strictEqual(g.open, false);
  assert.strictEqual(g.process(0.1, 100), true);
  assert.strictEqual(g.process(0.005, 100), true);      // within 500 ms
  for (let i = 0; i < 6; i++) g.process(0.005, 100);
  assert.strictEqual(g.open, false);
});
ok('setup message: audio, voice, tools, VAD, thinking', () => {
  const m = T.setupMessage({ model: 'gemini-x', instruction: 'hi', voice: 'Orus', tools: [{ functionDeclarations: [] }], silenceMs: 500, thinking: { thinkingBudget: 0 } });
  assert.strictEqual(m.setup.model, 'models/gemini-x');
  assert.deepStrictEqual(m.setup.generationConfig.responseModalities, ['AUDIO']);
  assert.strictEqual(m.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Orus');
  assert.deepStrictEqual(m.setup.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.strictEqual(m.setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 500);
});
ok('protocol: audio, transcripts, interrupted, turnComplete', () => {
  const ev = []; const sent = [];
  const p = new T.LiveProtocol({ sections: ['peers'], send: (m) => sent.push(m), on: { audio: (a) => ev.push(['audio', a.length]), transcript: (l) => ev.push(['t', l.map((x) => x.role + ':' + x.text).join('|')]), interrupted: () => ev.push(['int']), turnComplete: () => ev.push(['done']), ready: () => ev.push(['ready']) } });
  p.handle({ setupComplete: {} });
  p.handle({ serverContent: { inputTranscription: { text: 'kitna ' } } });
  p.handle({ serverContent: { inputTranscription: { text: 'debt?' } } });
  p.handle({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: T.int16ToBase64(new Int16Array(10)) } }] }, outputTranscription: { text: 'Debt is ' } } });
  p.handle({ serverContent: { outputTranscription: { text: '120 crore.' }, turnComplete: true } });
  p.handle({ serverContent: { outputTranscription: { text: 'Next' }, interrupted: true } });
  assert.deepStrictEqual(ev[0], ['ready']);
  assert.ok(ev.some((e) => e[0] === 'audio' && e[1] === 10));
  assert.ok(ev.some((e) => e[0] === 't' && e[1] === 'you:kitna debt?|guide:Debt is 120 crore.'));
  assert.ok(ev.some((e) => e[1] === 'you:kitna debt?|guide:Debt is 120 crore.|guide:Next'));
  assert.ok(ev.some((e) => e[0] === 'int') && ev.some((e) => e[0] === 'done'));
});
ok('show_section: valid shown, unknown refused, never SILENT', () => {
  const shown = [], sent = [];
  const p = new T.LiveProtocol({ sections: ['peers', 'news'], send: (m) => sent.push(m), on: { show: (s) => shown.push(s) } });
  p.handle({ toolCall: { functionCalls: [{ id: 'a', name: 'show_section', args: { section: 'peers' } }, { id: 'b', name: 'show_section', args: { section: 'javascript:alert(1)' } }] } });
  assert.deepStrictEqual(shown, ['peers']);
  const r = sent[0].toolResponse.functionResponses;
  assert.strictEqual(r[0].response.result, 'shown'); assert.ok(r[1].response.error);
  assert.ok(r.every((x) => !x.scheduling));
});
(async () => {
  const sent = [], asked = [];
  const p = new T.LiveProtocol({ sections: [], send: (m) => sent.push(m), on: { search: async (q, s) => { asked.push([q, s]); if (/boom/.test(q)) throw new Error('x'); return { passages: [{ n: 1, source: 'FY26 annual report', text: 'Revenue grew 12%' }] }; } } });
  p.handle({ toolCall: { functionCalls: [{ id: '1', name: 'search_report', args: { query: 'revenue growth', source: 'annual_report' } }] } });
  p.handle({ toolCall: { functionCalls: [{ id: '2', name: 'search_report', args: { query: 'boom', source: 'evil' } }] } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepStrictEqual(asked, [['revenue growth', 'annual_report'], ['boom', 'all']]);
  assert.strictEqual(sent[0].toolResponse.functionResponses[0].response.passages[0].text, 'Revenue grew 12%');
  assert.ok(sent[1].toolResponse.functionResponses[0].response.error);
  console.log('ok search_report async');
  ok('unverified numbers', () => {
    const src = ['Revenue 4,200 crore; OPM 21%; debt 1,20,000 lakh; EPS 12.46', 'Net profit fell 12 percent to 340 crore'];
    assert.deepStrictEqual(T.unverifiedNumbers('Sales were 4,200 crore with margins of 21 percent and EPS of 12.5', src), []);
    assert.deepStrictEqual(T.unverifiedNumbers('Profit was 512 crore in 2025, the third year', src), ['512']);
    assert.deepStrictEqual(T.unverifiedNumbers('Debt is 120000 lakh', src), []);
  });
  console.log(`\n${n} groups passed`);
})().catch((e) => { console.error(e); process.exit(1); });

// node tests/concall.test.js — js/concall.js on the real prepared reports in data/reports
const assert = require('assert'), fs = require('fs'), path = require('path');
const C = require('../js/concall.js');
const rep = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'reports', f)));
const b = rep('BAJFINANCE.NS.json');
assert.deepStrictEqual(C.calls(b).map((x) => x.label), ['Q2 FY2027', 'Q1 FY2027', 'Q4 FY2026', 'Q3 FY2026']);
const q = C.read(b, 'latest', 'questions');
assert.strictEqual(q.call, 'Q2 FY2027'); assert.strictEqual(q.count, 8);
assert.strictEqual(q.questions[3].asked_by, 'Kunal Shah'); assert.strictEqual(q.questions[3].firm, 'Citi');
assert.ok(/growth guidance/.test(q.questions[3].question));
assert.strictEqual(C.read(b, 'Q4 FY26', 'questions').call, 'Q4 FY2026');
assert.strictEqual(C.read(b, 'previous', 'questions').call, 'Q1 FY2027');
assert.ok(C.read(b, 'Q1 FY2020', 'questions').error);
const r = C.read(rep('RELIANCE.NS.json'), 'latest', 'questions');       // inline "Questioner (Name, Firm)" format
assert.ok(r.count >= 6 && r.questions[0].firm, 'reliance');
assert.strictEqual(C.intent('list the questions asked in the last con call'), 'questions');
assert.strictEqual(C.intent('what was the opening remarks on the earnings call'), 'opening_remarks');
assert.strictEqual(C.intent('what is the revenue'), null);
console.log('concall: all passed');

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// The page's helper is an ES module with no imports: load its source as it is,
// without the export keywords.
function helpers() {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/utils/screenPatterns.js'), 'utf8').replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  return new Function(`${source}\nreturn { DEFAULT_CHOICES, validChoices, patternsOf, STATE_TEXT, judgeValue, formatScore, foldsToCsv };`)();
}

test('the choices become the patterns the server takes', () => {
  const m = helpers();
  assert.deepStrictEqual(m.patternsOf(m.DEFAULT_CHOICES), [{ kind: 'as_defined' }]);
  const all = {
    asDefined: true, baitMonomer: true, candidateOligomer: { on: true, copies: '2' }, mixed: { on: true, total: 3 },
    free: [{ bait: 2, candidate: 3 }, { bait: 'x', candidate: 1 }]
  };
  assert.deepStrictEqual(m.patternsOf(all).map(p => p.kind), ['as_defined', 'bait_monomer', 'candidate_oligomer', 'mixed', 'free']);
  assert.deepStrictEqual(m.patternsOf(all)[2], { kind: 'candidate_oligomer', copies: 2 });
  assert.deepStrictEqual(m.patternsOf(all)[4], { kind: 'free', bait: 2, candidate: 3 });
});

test('a remembered choice that no longer fits is refused', () => {
  const m = helpers();
  assert.strictEqual(m.validChoices(m.DEFAULT_CHOICES), true);
  assert.strictEqual(m.validChoices({ asDefined: 1 }), false);
  assert.strictEqual(m.validChoices(null), false);
});

test('AlphaJudge columns are found by name whatever the case', () => {
  const m = helpers();
  assert.strictEqual(m.judgeValue({ ipSAE_max: 0.5, pDockQ2: 0.3 }, ['ipsae']), 0.5);
  assert.strictEqual(m.judgeValue({ IPSAE: 0.4, ipsae_d0: 0.9 }, ['ipsae']), 0.4);
  assert.strictEqual(m.judgeValue(null, ['ipsae']), null);
  assert.strictEqual(m.judgeValue({ ipsae: 'x' }, ['ipsae']), null);
  assert.strictEqual(m.formatScore(0.7123), '0.71');
  assert.strictEqual(m.formatScore(null), '');
});

test('the results export quotes what needs it', () => {
  const m = helpers();
  const csv = m.foldsToCsv([{ spec: 'A,1;B,1', candidate: 'B', candidateDescription: 'x, "y"', pattern: 'p', control: null, residues: 10, state: 'done', seconds: 5, scores: { iptm: 0.5, judge: { ipsae: 0.2 } } }]);
  const lines = csv.split('\n');
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[1], '"A,1;B,1",B,"x, ""y""",p,,10,done,5,0.5,,,,,,0.2,,');
});

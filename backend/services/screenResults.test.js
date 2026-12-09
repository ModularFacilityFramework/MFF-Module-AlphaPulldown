const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseCsv, readFoldResult } = require('./screenResults');

test('a csv becomes rows of numbers and text, empty cells become null', () => {
  const rows = parseCsv('jobs,ipsae,note,pdockq\nA_B,0.71,"x,y",\nC_D,nan,ok,0.3\n');
  assert.deepStrictEqual(rows, [
    { jobs: 'A_B', ipsae: 0.71, note: 'x,y', pdockq: null },
    { jobs: 'C_D', ipsae: null, note: 'ok', pdockq: 0.3 }
  ]);
  assert.deepStrictEqual(parseCsv('only a header\n'), []);
});

test('a fold folder is read: summary, chains from the model, AlphaJudge row', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenres-'));
  try {
    const fold = path.join(root, 'folds', '5');
    fs.mkdirSync(path.join(fold, 'out', 'job', 'seed-1_sample-0'), { recursive: true });
    fs.writeFileSync(path.join(fold, 'out', 'job', 'job_summary_confidences.json'), JSON.stringify({
      iptm: 0.8, ptm: 0.9, ranking_score: 0.85, has_clash: 0, chain_pair_iptm: [[0.9, 0.7], [0.6, 0.9]], chain_pair_pae_min: [[1, 3], [3, 1]]
    }));
    fs.writeFileSync(path.join(fold, 'out', 'job', 'seed-1_sample-0', 'summary_confidences.json'), '{"iptm": 0.1}');
    fs.writeFileSync(path.join(fold, 'out', 'job', 'job_model.cif'), [
      'loop_', '_atom_site.label_atom_id', '_atom_site.label_asym_id', '_atom_site.label_seq_id', 'N A 1', 'N A 2', 'N B 1', 'N B 2', 'N B 3', ''
    ].join('\n'));
    fs.writeFileSync(path.join(fold, 'scores_summary.csv'), 'jobs,ipsae\njob,0.66\n');
    const foldChains = [{ name: 'bait', copies: 1, length: 2, role: 'bait' }, { name: 'c', copies: 1, length: 3, role: 'candidate' }];
    const r = await readFoldResult(root, fold, foldChains);
    assert.strictEqual(r.scores.iptm, 0.8);
    assert.strictEqual(r.scores.chainsMatched, true);
    assert.ok(Math.abs(r.scores.interfaceIptmBest - 0.65) < 1e-9);
    assert.deepStrictEqual(r.judge, { jobs: 'job', ipsae: 0.66 });
    assert.strictEqual(r.model, path.join('out', 'job', 'job_model.cif'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an empty folder gives nothing, not an error', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenres-'));
  try {
    const r = await readFoldResult(root, path.join(root, 'nope'), []);
    assert.deepStrictEqual(r, { scores: null, judge: null, model: null });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an AlphaFold-Multimer fold is read from its ranking file and AlphaJudge row', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenres-'));
  try {
    const fold = path.join(root, 'folds', '2');
    fs.mkdirSync(path.join(fold, 'out', 'A_and_B'), { recursive: true });
    fs.writeFileSync(path.join(fold, 'out', 'A_and_B', 'ranking_debug.json'), JSON.stringify({ 'iptm+ptm': { m1: 0.41, m2: 0.77, m3: 0.6 }, order: ['m2', 'm3', 'm1'] }));
    fs.writeFileSync(path.join(fold, 'out', 'A_and_B', 'ranked_0.pdb'), 'ATOM\n');
    fs.writeFileSync(path.join(fold, 'scores_summary.csv'), 'jobs,iptm,ipsae\nA_and_B,0.8,0.5\n');
    const result = await readFoldResult(root, fold, []);
    assert.strictEqual(result.scores.rankingScore, 0.77);
    assert.strictEqual(result.scores.iptm, 0.8);
    assert.strictEqual(result.scores.predictor, 'multimer');
    assert.strictEqual(result.judge.ipsae, 0.5);
    assert.match(result.model, /ranked_0\.pdb$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const test = require('node:test');
const assert = require('node:assert');
const plan = require('./modelPlan');

const fold = {
  ord: 7, candidate: 'P12345', control: null,
  chains: [{ name: 'OmpF', copies: 3, sequence: 'MKK', role: 'bait' }, { name: 'P12345', copies: 1, sequence: 'MAAA', role: 'candidate' }]
};

test('options keep only known engines and sane seeds', () => {
  assert.deepStrictEqual(plan.cleanOptions({ engines: ['boltz', 'nope', 'alphafold3'], seeds: 99 }), { engines: ['alphafold3', 'boltz'], seeds: 1, templates: true });
  assert.strictEqual(plan.cleanOptions({}).engines.length, 0);
});

test('templates are sent only when AlphaFold 3 is the only engine', () => {
  assert.strictEqual(plan.effectiveTemplates({ engines: ['alphafold3'], templates: true }), true);
  assert.strictEqual(plan.effectiveTemplates({ engines: ['alphafold3', 'boltz'], templates: true }), false);
  assert.strictEqual(plan.effectiveTemplates({ engines: ['alphafold3'], templates: false }), false);
});

test('one entry per protein with its copies and its features file', () => {
  const body = plan.buildJobBody({
    screenId: 2, fold, projectId: 9, options: { engines: ['alphafold3'], seeds: 2, templates: true },
    featuresFor: name => (name === 'OmpF' ? '/lib/set/OmpF_af3_input.json.xz' : null)
  });
  assert.deepStrictEqual(body.sequences, [
    { type: 'protein', id: 'A', sequence: 'MKK', copies: 3, featuresPath: '/lib/set/OmpF_af3_input.json.xz' },
    { type: 'protein', id: 'D', sequence: 'MAAA' }
  ]);
  assert.strictEqual(body.projectId, 9);
  assert.deepStrictEqual(body.modelSeeds, [1, 2]);
  assert.deepStrictEqual(body.models, ['alphafold3']);
  assert.strictEqual(body.templates, true);
  assert.strictEqual(body.mmseqs2, false);
  assert.strictEqual(body.name, 'ap2-7-P12345');
  assert.strictEqual('copies' in body, false);
});

test('chain letters go on after Z', () => {
  assert.strictEqual(plan.chainLetter(0), 'A');
  assert.strictEqual(plan.chainLetter(25), 'Z');
  assert.strictEqual(plan.chainLetter(26), 'AA');
});

test('a run needs engines and folds', () => {
  assert.match(plan.problemsOf({ engines: [] }, [1]).join(' '), /at least one engine/);
  assert.match(plan.problemsOf({ engines: ['boltz'] }, []).join(' '), /shortlist is empty/);
  assert.deepStrictEqual(plan.problemsOf({ engines: ['boltz'] }, [1]), []);
});

test('scores of the best model, with the interface between bait and candidate chains', () => {
  const pair = [
    [0.9, 0.9, 0.9, 0.2],
    [0.9, 0.9, 0.9, 0.3],
    [0.9, 0.9, 0.9, 0.7],
    [0.4, 0.5, 0.6, 0.9]
  ];
  const answer = {
    engines: [{ engine: 'alphafold3', rankingScoreName: 'ranking_score', best: { seed: 1, sample: 0 }, models: [
      { seed: 1, sample: 0, iptm: 0.8, ptm: 0.9, rankingScore: 0.85, clash: false, modelFile: 'm.cif', chainPairIptm: pair },
      { seed: 1, sample: 1, iptm: 0.1, ptm: 0.1, rankingScore: 0.1, chainPairIptm: null }
    ] }, { engine: 'boltz', models: [] }]
  };
  const s = plan.summariseScores(answer, fold.chains);
  assert.strictEqual(s.engines[0].iptm, 0.8);
  assert.strictEqual(s.engines[0].rankingScore, 0.85);
  assert.ok(Math.abs(s.engines[0].interfaceIptm - 0.7) < 1e-9);
  assert.strictEqual(s.engines[0].interfaceChecked, false);
  assert.strictEqual(s.engines[1].iptm, null);
  // a matrix that does not fit the fold gives no interface value
  assert.strictEqual(plan.summariseScores({ engines: [{ engine: 'x', models: [{ chainPairIptm: [[1]] }] }] }, fold.chains).engines[0].interfaceIptm, null);
});

test('finished states', () => {
  assert.strictEqual(plan.isFinishedState('COMPLETED'), true);
  assert.strictEqual(plan.isFinishedState('CANCELLED by 12'), true);
  assert.strictEqual(plan.isFinishedState('RUNNING'), false);
  assert.strictEqual(plan.isFinishedState('queued'), false);
});

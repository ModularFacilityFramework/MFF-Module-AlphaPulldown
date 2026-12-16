const test = require('node:test');
const assert = require('node:assert');
const { screenMethods } = require('./screenMethods');

const screen = {
  name: 'Screen 1', predictor: 'alphafold3', options: { seeds: 2, diffusionSamples: 5, recycles: 10 },
  patterns: [{ kind: 'as_defined' }, { kind: 'candidate_oligomer', copies: 2 }], maxResidues: 3000,
  provenance: { module: { version: '0.1.141' }, proteome: { upid: 'UP000000589', release: '2026_01', subset: 'reviewed' }, list: { name: 'Hits', entries: ['a', 'b', 'c'] }, environment: 'af3', createdAt: '2026-12-01T10:00:00Z' }
};
const environment = { software: { alphapulldown: '2.1.0', alphafold3: '3.0.1' }, databases: [{ name: 'uniref90_2022_05.fa', bytes: 1, modified: '2022-05-01' }] };

test('the passage names what was recorded, the real versions and the settings', () => {
  const { text, missing } = screenMethods({ screen, environment, counts: { total: 12, done: 10, failed: 2, oom: 0, stopped: 0, too_big: 0 }, runs: [{ engines: ['alphafold3'], options: { seeds: 1, templates: true, source: 'auto-best' }, total: 4 }] });
  assert.match(text, /UP000000589/);
  assert.match(text, /AlphaPulldown 2\.1\.0/);
  assert.match(text, /3 candidate proteins/);
  assert.match(text, /2 model seeds/);
  assert.match(text, /10 finished and 2 failed/);
  assert.match(text, /interface ipTM of at least 0\.6/);
  assert.match(text, /please cite/);
  assert.ok(missing.some(m => /AlphaJudge/.test(m)));
});

test('what was not recorded is listed, not made up', () => {
  const { text, missing } = screenMethods({ screen: { ...screen, provenance: {} }, environment: null, counts: { total: 1, done: 1 } });
  assert.doesNotMatch(text, /UP0/);
  assert.ok(missing.some(m => /proteome/.test(m)));
  assert.ok(missing.some(m => /database versions/.test(m)));
});

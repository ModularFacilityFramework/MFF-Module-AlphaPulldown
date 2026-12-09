const test = require('node:test');
const assert = require('node:assert');
const { screenMethod, screenHardware, samplesFromTimings, estimateFolds } = require('./screenSpeed');
const { sanitiseSample } = require('./speedRecorder');

const site = { gres: 'gpu:a100:1', gresLarge: 'gpu:h100:1', smallMaxResidues: 1500 };
const options = { seeds: 1, diffusionSamples: 5, recycles: 10 };

test('labels name the settings and the cards, and the recorder accepts them', () => {
  assert.strictEqual(screenMethod(options), 'af3-s1-d5-r10');
  assert.strictEqual(screenHardware('gpu:a100:1'), 'gpu-a100-1');
  const [sample] = samplesFromTimings([{ index: 1, length: 800, seconds: 120, exit: 0, status: 'ok' }], { options, site });
  assert.ok(sanitiseSample(sample, '2026-12-09'));
});

test('only real folds become samples: not skipped ones, not the job’s own set-up failures', () => {
  const rows = [
    { index: 1, length: 800, seconds: 120, exit: 0, status: 'ok' },
    { index: 2, length: 900, seconds: 0, exit: 0, status: 'skipped' },
    { index: 3, length: 1800, seconds: 0, exit: 1, status: 'failed' },
    { index: 4, length: 1800, seconds: 300, exit: 137, status: 'oom' },
    { index: 5, length: 700, seconds: 50, exit: 1, status: 'failed' }
  ];
  const samples = samplesFromTimings(rows, { options, site });
  assert.deepStrictEqual(samples.map(s => [s.lenA, s.outcome, s.hardware]), [
    [800, 'ok', 'gpu-a100-1'], [1800, 'oom', 'gpu-h100-1'], [700, 'failed', 'gpu-a100-1']
  ]);
});

test('no estimate without enough samples, then an estimate by size class', () => {
  const folds = [{ residues: 700 }, { residues: 800 }, { residues: 900 }];
  assert.strictEqual(estimateFolds({ samples: [], folds: [], options, site }), null);
  const none = estimateFolds({ samples: [], folds, options, site });
  assert.strictEqual(none.available, false);
  const samples = Array.from({ length: 6 }, (_, i) => ({ method: 'af3-s1-d5-r10', hardware: 'gpu-a100-1', totalLen: 700 + i * 50, runSeconds: 100 + i * 10, queueSeconds: null, outcome: 'ok' }));
  const e = estimateFolds({ samples, folds, options, site });
  assert.strictEqual(e.available, true);
  assert.ok(e.wallSeconds.typical >= 100 && e.wallSeconds.typical < 600);
  assert.ok(e.gpuHours.typical > 0);
  // a large fold has no samples on the big cards yet: the same settings on other cards are used, flagged low
  const mixed = estimateFolds({ samples, folds: [...folds, { residues: 2500 }], options, site });
  assert.strictEqual(mixed.available, true);
  assert.strictEqual(mixed.confidence, 'low');
  assert.strictEqual(mixed.lowerBound, true);
  // other settings have no samples at all
  assert.strictEqual(estimateFolds({ samples, folds, options: { ...options, seeds: 5 }, site }).available, false);
});

test('multimer samples carry their own method label', () => {
  assert.strictEqual(screenMethod(options, 'multimer'), 'af2m-s1-r10');
  const [sample] = samplesFromTimings([{ index: 1, length: 800, seconds: 120, exit: 0, status: 'ok' }], { options, predictor: 'multimer', site });
  assert.strictEqual(sample.method, 'af2m-s1-r10');
  assert.ok(sanitiseSample(sample, '2026-12-09'));
});

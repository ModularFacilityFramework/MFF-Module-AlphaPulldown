// Speed samples and time estimates for screens. A screen fold is one
// AlphaFold 3 prediction on one GPU; each finished fold adds one anonymised
// sample (length, seconds, outcome, and labels for the settings and the cards)
// to the speed database, stage 'screen', and the estimate for the next screen
// reads them back. Pure functions; the route does the reading and writing.
const { estimateRun } = require('./speedEstimator');
const { describeLengths } = require('./cofoldPlan');
const { splitBatches } = require('./screenPlan');

// What was run: seeds, samples per seed and recycles change the time.
function screenMethod(options, predictor) {
  const o = options || {};
  if (predictor === 'multimer') return `af2m-s${Number(o.seeds) || 1}-r${Number(o.recycles) || 1}`;
  return `af3-s${Number(o.seeds) || 1}-d${Number(o.diffusionSamples) || 1}-r${Number(o.recycles) || 1}`;
}

// Where it ran: the Slurm gres of the folds' size class ('gpu:a100:1' reads 'gpu-a100-1').
function screenHardware(gres) {
  return String(gres || 'default').replace(/[^A-Za-z0-9_.+/-]/g, '-').slice(0, 80);
}

// The cards a fold of this size is sent to (the same cut as splitBatches).
function foldHardware(residues, site) {
  const large = site.gresLarge && site.smallMaxResidues > 0 && residues > site.smallMaxResidues;
  return screenHardware(large ? site.gresLarge : site.gres);
}

// parsed rows of timings.tsv -> samples. A fold that was skipped (it already
// had its result) took no time; a "failed" row of 0 seconds is the job's own
// set-up check failing, which says nothing about the fold.
function samplesFromTimings(timings, { options, predictor, site }) {
  const method = screenMethod(options, predictor);
  return timings
    .filter(t => t.status === 'ok' || t.status === 'oom' || (t.status === 'failed' && t.seconds > 0))
    .map(t => ({
      stage: 'screen',
      lenA: t.length,
      method,
      hardware: foldHardware(t.length, site),
      outcome: t.status,
      runSeconds: t.seconds
    }));
}

// folds: [{ residues }] that still have to run. Returns the time they need,
// working on each size class with its own cards and its own jobs: the folds of
// a job run one after the other, jobs run side by side. null when there is
// nothing to run, { available: false } when there are too few samples.
function estimateFolds({ samples, folds, options, predictor, site }) {
  const todo = folds.filter(f => f.residues > 0);
  if (todo.length === 0) return null;
  const smallMax = site.gresLarge ? site.smallMaxResidues : 0;
  const batches = splitBatches(todo, smallMax);
  const classes = new Map();
  for (const batch of batches) {
    const hardware = batch.klass === 'large' ? screenHardware(site.gresLarge) : screenHardware(site.gres);
    const entry = classes.get(hardware) || { hardware, lengths: [], jobs: 0 };
    entry.lengths.push(...batch.folds.map(f => f.residues));
    entry.jobs += 1;
    classes.set(hardware, entry);
  }
  const method = screenMethod(options, predictor);
  const parts = [...classes.values()].map(c => estimateRun({
    samples, profile: { method, hardware: c.hardware }, complexes: describeLengths(c.lengths), slots: c.jobs, unitsPerJob: 1
  }));
  const missing = parts.find(p => !p.available);
  if (missing) return { available: false, reason: missing.reason, samples: missing.samples || 0, needed: missing.needed || 0 };
  const sum = key => parts.reduce((acc, p) => acc + p[key], 0);
  return {
    available: true,
    confidence: parts.some(p => p.confidence === 'low') ? 'low' : 'good',
    samples: Math.min(...parts.map(p => p.samples)),
    jobs: sum('jobs'),
    lowerBound: parts.some(p => p.lowerBound),
    failedShare: parts.reduce((acc, p) => acc + p.failedShare * p.jobs, 0) / sum('jobs'),
    wallSeconds: {
      typical: Math.max(...parts.map(p => p.wallSeconds.typical)),
      slow: Math.max(...parts.map(p => p.wallSeconds.slow))
    },
    gpuHours: {
      typical: parts.reduce((acc, p) => acc + p.resourceHours.typical, 0),
      slow: parts.reduce((acc, p) => acc + p.resourceHours.slow, 0)
    },
    slots: batches.length
  };
}

module.exports = { screenMethod, screenHardware, foldHardware, samplesFromTimings, estimateFolds };

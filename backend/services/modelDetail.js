// What a finished modelling job holds, read from the ABCFold module for the
// page: every model of every engine with its numbers, the model's structure
// file, the logs. ABCFold's answers are only data here: a file name it gives is
// used only when it is one of the model files it named for that job, and a log
// is one of two fixed names.
const model = require('./modelPlan');

const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const MAX_MODELS_PER_ENGINE = 100;
const SEGMENT = /^[A-Za-z0-9_.-]{1,120}$/;
const MAX_MODEL_BYTES = 40 * 1024 * 1024;
const LOG_TAIL_BYTES = 256 * 1024;
const LOGS = { out: 'slurm.out', err: 'slurm.err' };

// A file name as ABCFold gives them: relative to the job's folder, each part of
// simple characters, never a step up.
function safeFile(file) {
  if (typeof file !== 'string' || file.length === 0 || file.length > 400) return false;
  return file.split('/').every(part => SEGMENT.test(part) && part !== '.' && part !== '..');
}

// ABCFold's scores answer in the page's own shape: for each engine its models,
// with the interface ipTM of the bait's and the candidate's chains (the fold's
// chains in the order they were sent) and which one ABCFold calls the best.
function describeModels(answer, foldChains) {
  const expected = model.chainRoles(foldChains);
  return (answer && Array.isArray(answer.engines) ? answer.engines : []).map(engine => {
    const models = (Array.isArray(engine.models) ? engine.models : []).slice(0, MAX_MODELS_PER_ENGINE);
    const best = engine.best || null;
    return {
      engine: String(engine.engine || ''),
      rankingScoreName: engine.rankingScoreName || null,
      models: models.map(m => ({
        seed: m.seed === undefined ? null : m.seed,
        sample: m.sample === undefined ? null : m.sample,
        best: !!best && m.seed === best.seed && m.sample === best.sample,
        iptm: finite(m.iptm),
        ptm: finite(m.ptm),
        rankingScore: finite(m.rankingScore),
        clash: m.clash === undefined ? null : m.clash,
        plddt: finite(m.plddt),
        interfaceIptm: model.interfaceIptm(m.chainPairIptm, expected),
        chains: Array.isArray(m.chains) ? m.chains.map(String).slice(0, 200) : [],
        chainPlddt: m.chainPlddt && typeof m.chainPlddt === 'object' ? Object.fromEntries(Object.entries(m.chainPlddt).slice(0, 200).map(([k, v]) => [String(k), finite(v)])) : {},
        file: safeFile(m.modelFile) ? m.modelFile : null
      }))
    };
  });
}

// The model files ABCFold named in its scores for the job.
function modelFilesOf(answer) {
  const names = new Set();
  for (const engine of (answer && Array.isArray(answer.engines) ? answer.engines : [])) {
    for (const m of (Array.isArray(engine.models) ? engine.models : [])) if (safeFile(m.modelFile)) names.add(m.modelFile);
  }
  return names;
}

// The last `max` bytes of a log, from a whole-character start.
function tail(bytes, max = LOG_TAIL_BYTES) {
  if (bytes.length <= max) return { text: bytes.toString('utf8'), truncated: false };
  let start = bytes.length - max;
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1;
  return { text: bytes.subarray(start).toString('utf8'), truncated: true };
}

module.exports = { safeFile, describeModels, modelFilesOf, tail, LOGS, MAX_MODEL_BYTES, LOG_TAIL_BYTES };

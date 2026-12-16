// Step 4: sending the shortlisted folds to the ABCFold module, and reading what
// it reports back. Pure functions.
//
// One fold is one ABCFold job that runs every chosen engine. Each distinct
// protein is one entry with its own `copies` (ABCFold 0.1.130 or later) and, when
// the stored features are on disk, the file of its features (`featuresPath`,
// the exact sequence only), so nothing is searched again. ABCFold keeps its own
// queue: it runs a few jobs per user at a time and holds the rest.
const ENGINES = ['alphafold3', 'boltz', 'chai1', 'openfold3', 'protenix'];
const ENGINE_LABELS = { alphafold3: 'AlphaFold 3', boltz: 'Boltz', chai1: 'Chai-1', openfold3: 'OpenFold 3', protenix: 'Protenix' };
const MAX_SEEDS = 10;
const MAX_JOBS = 200;

function cleanOptions(raw = {}) {
  const engines = Array.isArray(raw.engines) ? ENGINES.filter(e => raw.engines.includes(e)) : [];
  const seeds = Number.isInteger(raw.seeds) && raw.seeds >= 1 && raw.seeds <= MAX_SEEDS ? raw.seeds : 1;
  return { engines, seeds, templates: raw.templates === undefined ? true : !!raw.templates };
}

// Templates only help when AlphaFold 3 is the only engine: with any other engine
// ABCFold ignores the MSAs it was given, so the job is sent without templates.
function effectiveTemplates(options) {
  return options.engines.length === 1 && options.engines[0] === 'alphafold3' && options.templates;
}

function problemsOf(options, members, { chosen = false } = {}) {
  const problems = [];
  if (options.engines.length === 0) problems.push('Choose at least one engine.');
  if (members.length === 0) problems.push(chosen ? 'No finished fold is chosen.' : 'The shortlist is empty. Choose folds first.');
  if (members.length > MAX_JOBS) problems.push(chosen ? `A run holds at most ${MAX_JOBS} folds; choose fewer.` : `A run holds at most ${MAX_JOBS} folds; shorten the shortlist.`);
  return problems;
}

function jobName(screenId, fold) {
  const who = (fold.candidate || fold.control || 'fold').replace(/[^A-Za-z0-9_.-]/g, '_');
  return `ap${screenId}-${fold.ord}-${who}`.slice(0, 60);
}

function chainLetter(n) {
  let text = '';
  let k = n;
  do {
    text = String.fromCharCode(65 + (k % 26)) + text;
    k = Math.floor(k / 26) - 1;
  } while (k >= 0);
  return text;
}

// fold: { ord, candidate, control, chains: [{ name, copies, sequence, role }] };
// featuresFor(name) -> absolute path of the protein's features file or null.
function buildJobBody({ screenId, fold, options, projectId, featuresFor }) {
  let next = 0;
  const sequences = fold.chains.map(c => {
    // ABCFold names the extra copies of a protein with the following letters, so
    // each entry takes as many letters as it has copies.
    const entry = { type: 'protein', id: chainLetter(next), sequence: c.sequence };
    next += c.copies;
    if (c.copies > 1) entry.copies = c.copies;
    const features = featuresFor ? featuresFor(c.name) : null;
    if (features) entry.featuresPath = features;
    return entry;
  });
  return {
    name: jobName(screenId, fold),
    projectId,
    sequences,
    modelSeeds: Array.from({ length: options.seeds }, (_, i) => i + 1),
    models: options.engines,
    templates: effectiveTemplates(options),
    // every protein brings its own MSA; nothing is searched on the MMseqs2 server
    mmseqs2: false
  };
}

const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ABCFold's scores answer -> what is kept per engine: its best model's numbers,
// with the interface ipTM between the bait's and the candidate's chains. The
// chains of the model are assumed to follow the order the fold was sent in
// (checked on one chain only by the ABCFold module, so the interface value is
// shown as unchecked until a real multi-chain job has been compared).
// The interface ipTM of one model: the best bait-to-candidate entry of its
// chain-pair matrix (the diagonal is a chain's own score and is never used;
// an engine whose matrix is not symmetric gives the higher of the two), or
// null when the matrix does not fit the chains. expected: the role of each chain, in order.
function interfaceIptm(pair, expected) {
  if (!Array.isArray(pair) || pair.length !== expected.length || !pair.every(r => Array.isArray(r) && r.length === expected.length)) return null;
  const values = [];
  for (let i = 0; i < expected.length; i += 1) {
    for (let j = 0; j < expected.length; j += 1) {
      if (expected[i] === 'bait' && expected[j] === 'candidate') {
        const both = [finite(pair[i][j]), finite(pair[j][i])].filter(v => v !== null);
        if (both.length) values.push(Math.max(...both));
      }
    }
  }
  return values.length ? Math.max(...values) : null;
}

// The role of each chain of a fold, in the order ABCFold gives them.
function chainRoles(foldChains) {
  const expected = [];
  for (const c of foldChains) for (let k = 0; k < c.copies; k += 1) expected.push(c.role);
  return expected;
}

function summariseScores(answer, foldChains) {
  const expected = chainRoles(foldChains);
  const engines = (answer && Array.isArray(answer.engines) ? answer.engines : []).map(engine => {
    const models = Array.isArray(engine.models) ? engine.models : [];
    const best = engine.best
      ? models.find(m => m.seed === engine.best.seed && m.sample === engine.best.sample) || models[0]
      : models[0];
    const out = { engine: engine.engine, rankingScoreName: engine.rankingScoreName || null, models: models.length, iptm: null, ptm: null, rankingScore: null, clash: null, interfaceIptm: null, interfaceChecked: false, modelFile: null };
    if (!best) return out;
    out.iptm = finite(best.iptm);
    out.ptm = finite(best.ptm);
    out.rankingScore = finite(best.rankingScore);
    out.clash = best.clash === undefined ? null : best.clash;
    out.modelFile = typeof best.modelFile === 'string' ? best.modelFile : null;
    const value = interfaceIptm(best.chainPairIptm, expected);
    if (value !== null) { out.interfaceIptm = value; out.interfaceChecked = false; }
    return out;
  });
  return { engines };
}

const FINISHED = ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMEOUT', 'OUT_OF_MEMORY', 'SUBMIT_FAILED', 'NODE_FAIL'];
function isFinishedState(state) {
  return FINISHED.includes(String(state || '').trim().split(/[\s+]/)[0].toUpperCase());
}

module.exports = { ENGINES, ENGINE_LABELS, MAX_JOBS, cleanOptions, effectiveTemplates, problemsOf, jobName, chainLetter, buildJobBody, summariseScores, interfaceIptm, chainRoles, isFinishedState };

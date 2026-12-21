// The "Materials and methods" passage of one screen, written from what was
// recorded: the screen's own record (module version, predictor, options,
// patterns, list and proteome), the environment its features were made in
// (software and database versions), the folds' outcome and the modelling runs
// made from it. Whatever was not recorded is not guessed: it is listed in
// `missing`. Pure function.
const provenance = require('./provenance');
const { formatDate } = require('./dates');
const best = require('./bestPick');

const ENGINE_NAMES = { alphafold3: 'AlphaFold 3', boltz: 'Boltz', chai1: 'Chai-1', openfold3: 'OpenFold 3', protenix: 'Protenix' };
const PREDICTOR_NAMES = { alphafold3: 'AlphaFold 3', multimer: 'AlphaFold-Multimer' };
const plural = (n, word) => `${n.toLocaleString('en-GB')} ${word}${n === 1 ? '' : 's'}`;

function patternText(p) {
  if (!p) return '';
  if (p.kind === 'as_defined') return 'the complex as defined (the bait with each candidate)';
  if (p.kind === 'bait_monomer') return 'the bait alone, as a control';
  if (p.kind === 'candidate_oligomer') return `the bait with a ${p.copies}-copy oligomer of each candidate`;
  if (p.kind === 'mixed') return `mixed complexes of ${p.total} chains`;
  return '';
}

// screen: { name, predictor, options, patterns, maxResidues, provenance }
// environment: the feature set's environment record (cleanEnvironment) or null
// counts: { total, done, failed, oom, stopped, too_big }
// runs: [{ engines, options: { seeds, templates, source }, total, done }]
function screenMethods({ screen, environment, counts, runs = [], moduleVersion = null }) {
  const missing = [];
  const record = screen.provenance || {};
  const sentences = [];

  const proteome = record.proteome;
  const list = record.list;
  if (proteome && proteome.upid) {
    sentences.push(`Protein sequences were taken from the UniProt proteome ${proteome.upid}${proteome.release ? ` (release ${proteome.release}${proteome.subset === 'reviewed' ? ', reviewed entries only' : ''})` : ''}.`);
  } else {
    missing.push('The proteome of this screen was not recorded.');
  }

  if (environment) {
    const text = provenance.featureSentence({ environment, proteomes: [], settings: {}, msa: record.msa || null });
    sentences.push(text);
  } else {
    missing.push('The software and database versions of the features were not recorded for this screen (its feature set has no environment record), so they are not named.');
  }

  const predictor = PREDICTOR_NAMES[screen.predictor] || screen.predictor;
  const version = (record.module && record.module.version) || moduleVersion;
  const options = screen.options || {};
  const patterns = (screen.patterns || []).map(patternText).filter(Boolean);
  const total = counts.total - (counts.too_big || 0);
  const finished = counts.done;
  const lost = (counts.failed || 0) + (counts.oom || 0) + (counts.stopped || 0);
  const setting = [];
  if (options.seeds) setting.push(plural(options.seeds, 'model seed'));
  if (options.diffusionSamples && screen.predictor === 'alphafold3') setting.push(`${plural(options.diffusionSamples, 'diffusion sample')} per seed`);
  if (options.recycles) setting.push(`${plural(options.recycles, 'recycle')}`);
  const size = screen.maxResidues ? `, up to ${screen.maxResidues.toLocaleString('en-GB')} residues per complex` : '';
  sentences.push(
    `Complexes of the bait with ${list ? `${plural(Array.isArray(list.entries) ? list.entries.length : Number(list.entries) || 0, 'candidate protein')} (list "${list.name}")` : 'the candidate proteins'} were predicted with ${predictor} through AlphaPulldown${version ? ` (module version ${version})` : ''}${patterns.length > 0 ? `, as ${patterns.join('; ')}` : ''}${setting.length > 0 ? `, with ${setting.join(', ')}` : ''}${size}${record.environment ? `, in the software environment "${record.environment}"` : ''}. `
    + `${plural(total, 'prediction')} were planned, ${finished.toLocaleString('en-GB')} finished${lost > 0 ? ` and ${lost.toLocaleString('en-GB')} failed, ran out of memory or were stopped` : ''}${counts.too_big ? `, and ${plural(counts.too_big, 'complex')} larger than the size limit ${counts.too_big === 1 ? 'was' : 'were'} not run` : ''}.`
  );
  sentences.push('Each model was scored by its interface ipTM (the best ipTM of the pairs of one bait chain and one candidate chain, taken from the prediction\'s own confidence summary), and, with AlphaJudge, by ipSAE and pDockQ2.');
  missing.push('The version of AlphaJudge was not recorded, so it is not named.');

  const made = runs.filter(r => r.total > 0);
  if (made.length > 0) {
    const bits = made.map(r => {
      const engines = (r.engines || []).map(e => ENGINE_NAMES[e] || e).join(', ');
      const why = r.options.source === 'auto-best' || r.options.source === 'best'
        ? `the folds with ${best.ruleText()}`
        : r.options.source === 'hand' ? 'folds chosen by hand' : 'the shortlist of the screen';
      return `${plural(r.total, 'fold')} (${why}) with ${engines}${r.options.seeds ? `, ${plural(r.options.seeds, 'seed')}` : ''}${r.options.templates === false ? ', without templates' : ''}`;
    });
    sentences.push(`Selected folds were predicted again through the ABCFold module: ${bits.join('; ')}.`);
    missing.push('The version of the ABCFold module was not recorded, so it is not named.');
  }

  if (record.createdAt) sentences.push(`The screen was started on ${formatDate(record.createdAt)}.`);
  sentences.push(`If you use AlphaPulldown, please cite ${provenance.CITATION}.`);
  return { text: sentences.join(' '), missing };
}

module.exports = { screenMethods, patternText };

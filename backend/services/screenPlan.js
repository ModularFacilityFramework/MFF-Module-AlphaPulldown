/* eslint-disable no-template-curly-in-string -- shell snippets are written as plain strings */
// What a screen's GPU jobs are and the scripts they run. Pure functions - no
// database, no disk, no Slurm.
//
// A screen's folds are shared out in batches; each batch is ONE Slurm job
// (the Slurm module takes single jobs) that folds its share one after the
// other on one GPU with AlphaPulldown's run_multimer_jobs.py (custom mode, the
// AlphaFold 3 backend, reading the features already stored: nothing is
// searched here). Each fold is made under a temporary name and renamed into
// folds/<n>/ when whole, so a job put back in the queue or cancelled never
// leaves a half fold that looks done, and a fold that is there is skipped.
// AlphaJudge, from its own environment, then scores the fold. One fold
// failing does not stop the batch. Each fold appends one line to timings.tsv in
// the same layout as feature runs (index, residues, seconds, exit, status,
// start, end, node, job).
const fs = require('fs');
const path = require('path');
const { shellQuote, activationLines, parseSlurmTime, formatSlurmTime } = require('./msaPlan');

const DEFAULT_OPTIONS = { seeds: 1, diffusionSamples: 5, recycles: 10 };
// per fold: how long one may take before it is stopped (seconds)
const FOLD_SECONDS_LIMIT = 4 * 3600;
const RESOURCES = { cpus: 8, mem: '64G' };
const FOLDS_PER_BATCH = 20;
const MAX_BATCHES = 40;
const MAX_JOB_SECONDS = 7 * 86400;
const MAIL_ADDRESS = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+$/;

// The options a user may change, each held to a sane range.
function cleanOptions(raw = {}) {
  const whole = (v, min, max, fallback) => (Number.isInteger(v) && v >= min && v <= max ? v : fallback);
  return {
    seeds: whole(raw.seeds, 1, 20, DEFAULT_OPTIONS.seeds),
    diffusionSamples: whole(raw.diffusionSamples, 1, 20, DEFAULT_OPTIONS.diffusionSamples),
    recycles: whole(raw.recycles, 1, 20, DEFAULT_OPTIONS.recycles)
  };
}

const PREDICTORS = ['alphafold3', 'multimer'];
const PREDICTOR_NAMES = { alphafold3: 'AlphaFold 3', multimer: 'AlphaFold-Multimer' };
// The converter that builds AlphaFold 2 features from the stored AlphaFold 3 ones;
// each multimer batch gets its own copy in its folder.
const CONVERTER_FILE = 'af3_to_af2_features.py';

// The line AlphaPulldown reads for AlphaFold 3: the stored features are JSON
// files (<name>_af3_input.json.xz), and the parser finds those only when the
// chain is given by that file name; a plain name is looked up as a pickle and
// is never found. 'A,1;B,2' -> 'A_af3_input.json,1;B_af3_input.json,2'.
function inputSpecOf(spec) {
  return String(spec).split(';').map(chain => {
    const at = chain.indexOf(',');
    const name = at < 0 ? chain : chain.slice(0, at);
    return `${name}_af3_input.json${at < 0 ? '' : chain.slice(at)}`;
  }).join(';');
}

function cleanPredictor(value) {
  return PREDICTORS.includes(value) ? value : 'alphafold3';
}

// How many folds go into each of at most MAX_BATCHES jobs.
function batchSize(foldCount) {
  return Math.max(FOLDS_PER_BATCH, Math.ceil(foldCount / MAX_BATCHES));
}

// folds: [{ ord, spec, residues }] -> [{ klass, folds }] in order. With a size
// class set (smallMax, in residues) the folds above it go to batches of their
// own, which ask for the big cards; klass is 'small', 'large' or 'all'.
function splitBatches(folds, smallMax = 0) {
  const size = batchSize(folds.length);
  const groups = smallMax > 0
    ? [['small', folds.filter(f => f.residues <= smallMax)], ['large', folds.filter(f => f.residues > smallMax)]]
    : [['all', folds]];
  const batches = [];
  for (const [klass, list] of groups) {
    for (let at = 0; at < list.length; at += size) batches.push({ klass, folds: list.slice(at, at + size) });
  }
  return batches;
}

function batchResources(count) {
  const seconds = Math.min(FOLD_SECONDS_LIMIT * count, MAX_JOB_SECONDS);
  return { cpus: RESOURCES.cpus, mem: RESOURCES.mem, timeSeconds: seconds, time: formatSlurmTime(seconds) };
}

// The part of a run's problems that does not depend on the folds.
function screenProblems({ site, settings, predictor = 'alphafold3' }) {
  const problems = [];
  if (predictor === 'multimer') {
    if (site.af2WeightsProblem) problems.push(site.af2WeightsProblem);
  } else if (site.weightsProblem) problems.push(site.weightsProblem);
  if (!settings.env_name) problems.push('The software environment is not set in Setup.');
  return problems;
}

function judgeCommand(settings, judgeEnv) {
  return settings.env_manager === 'conda'
    ? `"$CONDA_EXE" run -n ${shellQuote(judgeEnv)} alphajudge`
    : `"$MAMBA_EXE" run -n ${shellQuote(judgeEnv)} alphajudge`;
}

// The script xargs calls once per fold ($1 = its position in the batch).
function buildRunFoldScript({ settings, site, options, featureDirs, predictor = 'alphafold3' }) {
  const o = cleanOptions(options);
  const multimer = cleanPredictor(predictor) === 'multimer';
  const lines = [
    '#!/bin/bash',
    '# Folds one fold of this batch: $1 is its 1-based position in folds.txt.',
    'i="$1"',
    'ord=$(sed -n -e "$i p" fold_ords.txt)',
    'spec=$(sed -n -e "$i p" folds.txt)',
    'input=$(sed -n -e "$i p" fold_inputs.txt)',
    'len=$(sed -n -e "$i p" fold_residues.txt)',
    // Everything stays inside this batch's own folder: it is the one folder the job's
    // account is given access to, never the screen's folder above it.
    'final="folds/$ord"',
    `limit=${FOLD_SECONDS_LIMIT}`,
    'node=$(hostname -s 2>/dev/null || echo unknown)',
    'job=${SLURM_JOB_ID:-0}',
    'note() { printf \'%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n\' "$i" "$len" "$1" "$2" "$3" "$4" "$5" "$node" "$job" >> timings.tsv; }',
    'umask 002',
    'dest="work/$ord.$job"',
    // a fold that cannot even start says why (in its log and on the error output) and counts as failed
    'fail() { printf \'%s\\n\' "$1" >&2; printf \'%s\\n\' "$1" >> "logs/$i.log" 2> /dev/null; now=$(date +%s); note 0 1 failed "$now" "$now"; exit 1; }',
    'trap \'exit 143\' TERM INT HUP',
    '# A fold that is already whole is left alone (this job may be a second start).',
    'if [ -f "$final/.done" ]; then now=$(date +%s); note 0 0 skipped "$now" "$now"; exit 0; fi',
    '[ -n "$ord" ] && [ -n "$spec" ] || fail "Fold $i is not in this batch\'s lists (folds.txt, fold_ords.txt)."',
    'mkdir -p folds work && rm -rf -- "$dest" && mkdir -p "$dest/out" || fail "Could not make the folder of this fold: $(id -un) cannot write in $(pwd)/work."',
    multimer
      ? 'printf \'%s\\n\' "$spec" > "$dest/fold.txt" || fail "Could not write the fold\'s input file in $dest."'
      : 'printf \'%s\\n\' "$input" > "$dest/fold.txt" || fail "Could not write the fold\'s input file in $dest."',
    'dirs=$(paste -sd, feature_dirs.txt)',
    'start=$(date +%s)',
    'note 0 0 running "$start" 0',
    ...(multimer ? multimerConvertLines() : []),
    // never the user's own files for the weights: the site's folder
    // AlphaFold 3 refuses --num_seeds=1 ("must be greater than 1"): one seed is what it does when the flag is left out
    multimer
      // the AlphaFold 2 features are the ones this job just built in its own folder (af2feat), never a shared folder
      ? `timeout "$limit" run_multimer_jobs.py --mode=custom --protein_lists="$dest/fold.txt" --monomer_objects_dir="$PWD/af2feat" --output_path="$dest/out" --data_dir=${shellQuote(site.af2WeightsDir)} --fold_backend=alphafold2 --model_preset=multimer --skip_templates=True --convert_to_modelcif=False --num_cycle=${o.recycles} --num_predictions_per_model=${o.seeds} >> "logs/$i.log" 2>&1`
      : `timeout "$limit" run_multimer_jobs.py --mode=custom --protein_lists="$dest/fold.txt" --monomer_objects_dir="$dirs" --output_path="$dest/out" --data_dir=${shellQuote(site.weightsDir)} --fold_backend=alphafold3 --num_cycle=${o.recycles} --num_diffusion_samples=${o.diffusionSamples}${o.seeds > 1 ? ` --num_seeds=${o.seeds}` : ''} > "logs/$i.log" 2>&1`,
    'code=$?',
    // stopped from outside (put back in the queue, or cancelled): neither done nor failed
    '[ "$code" -ne 143 ] || exit 143',
    'end=$(date +%s)',
    '# A timeout is reported as out of time, a kill as out of memory.',
    multimer
      ? 'if [ "$code" -eq 0 ] && ! find "$dest/out" -name \'ranking_debug.json\' -print -quit | grep -q .; then'
      : 'if [ "$code" -eq 0 ] && ! find "$dest/out" -name \'*summary_confidences*.json\' -print -quit | grep -q .; then',
    '  echo "The prediction ended but left no confidence file." >> "logs/$i.log"; code=1',
    'fi',
    'if [ "$code" -eq 0 ]; then',
    `  ${judgeCommand(settings, site.judgeEnv)} "$dest/out" -r --skip_pae_png --skip_biophysical_scores -o "$dest/scores_summary.csv" >> "logs/$i.log" 2>&1 || echo "AlphaJudge could not score this fold; its own numbers are kept." >> "logs/$i.log"`,
    '  touch "$dest/.done"',
    '  rm -rf -- "$final"',
    '  mv -T -- "$dest" "$final" || { echo "The finished fold could not be put in place." >> "logs/$i.log"; code=1; }',
    'fi',
    '[ "$code" -eq 0 ] || rm -rf -- "$dest"',
    'status=ok',
    'if [ "$code" -eq 137 ]; then status=oom; elif [ "$code" -ne 0 ]; then status=failed; fi',
    'note "$((end - start))" "$code" "$status" "$start" "$end"',
    '[ "$code" -eq 0 ]',
    multimer
      ? `# AlphaFold-Multimer: ${o.seeds} prediction(s) per model, ${o.recycles} recycle(s); features converted from the stored AlphaFold 3 ones (${featureDirs.length} folder(s))`
      : `# options: ${o.seeds} seed(s), ${o.diffusionSamples} diffusion sample(s), ${o.recycles} recycle(s); features from ${featureDirs.length} folder(s)`,
    ''
  ];
  return lines.join('\n');
}

// AlphaFold-Multimer reads AlphaFold 2 monomer features, which are made here
// from the stored AlphaFold 3 ones, inside this batch's own folder (a pickle
// runs code when it is read, so none is ever taken from a folder others write in).
function multimerConvertLines() {
  return [
    'names=$(printf \'%s\' "$spec" | tr \';\' \'\\n\' | cut -d, -f1 | sort -u)',
    'items=""',
    'for n in $names; do',
    '  src=""',
    '  while IFS= read -r d; do',
    '    for f in "$d/${n}_af3_input.json.xz" "$d/${n}_af3_input.json"; do [ -f "$f" ] && { src="$f"; break 2; }; done',
    '  done < feature_dirs.txt',
    '  [ -n "$src" ] || fail "No AlphaFold 3 features for $n in this screen\'s feature folders."',
    '  items="$items $n=$src"',
    'done',
    'mkdir -p af2feat && python3 ./af3_to_af2_features.py --out af2feat $items >> "logs/$i.log" 2>&1 || fail "The features of this fold could not be converted to AlphaFold 2 form; see logs/$i.log."'
  ];
}

function buildSubmitScript({ slug, settings, site, email, resources, count, gres }) {
  const lines = [
    '#!/bin/bash',
    `#SBATCH --job-name=${slug}`,
    '#SBATCH --nodes=1',
    '#SBATCH --ntasks=1',
    `#SBATCH --partition=${site.partition}`,
    `#SBATCH --gres=${gres || site.gres}`,
    // a fold that was running when the job was put back in the queue starts again, whole folds are kept
    '#SBATCH --requeue',
    `#SBATCH --cpus-per-task=${resources.cpus}`,
    `#SBATCH --mem=${resources.mem}`,
    `#SBATCH --time=${resources.time}`,
    '#SBATCH --output=slurm.out',
    '#SBATCH --error=slurm.err'
  ];
  if (email && MAIL_ADDRESS.test(email)) {
    lines.push(`#SBATCH --mail-user=${email}`);
    if (settings.slurm_mail_type) lines.push(`#SBATCH --mail-type=${settings.slurm_mail_type}`);
  }
  lines.push(
    '',
    // No -e: one fold failing must not stop the others.
    'set -uo pipefail',
    '',
    ...activationLines(settings),
    '',
    'umask 002',
    'mkdir -p logs folds work || { echo "Stopped before folding: $(id -un) cannot make folders in $(pwd)." >&2; exit 5; }',
    'printf \'%s\\n\' "${SLURM_RESTART_COUNT:-0}" > restarts',
    `echo "Folding ${count} folds, one after the other"`,
    `seq 1 ${count} | xargs -P 1 -n 1 bash ./run_fold.sh`,
    ''
  );
  return lines.join('\n');
}

// Everything written into one batch's folder, as { name: content }.
// featureDirs: the folders AlphaPulldown looks the features up in.
function buildBatchFiles({ slug, settings, site, email, options, featureDirs, folds, klass = 'all', predictor = 'alphafold3' }) {
  const resources = batchResources(folds.length);
  const gres = klass === 'large' && site.gresLarge ? site.gresLarge : site.gres;
  const multimer = cleanPredictor(predictor) === 'multimer';
  return {
    ...(multimer ? { [CONVERTER_FILE]: fs.readFileSync(path.join(__dirname, '..', 'python', CONVERTER_FILE), 'utf8') } : {}),
    'submit.sh': buildSubmitScript({ slug, settings, site, email, resources, count: folds.length, gres }),
    'run_fold.sh': buildRunFoldScript({ settings, site, options, featureDirs, predictor }),
    'folds.txt': folds.map(f => `${f.spec}\n`).join(''),
    'fold_ords.txt': folds.map(f => `${f.ord}\n`).join(''),
    'fold_inputs.txt': folds.map(f => `${inputSpecOf(f.spec)}\n`).join(''),
    'fold_residues.txt': folds.map(f => `${f.residues}\n`).join(''),
    'feature_dirs.txt': featureDirs.map(d => `${d}\n`).join('')
  };
}

module.exports = {
  DEFAULT_OPTIONS, PREDICTORS, PREDICTOR_NAMES, cleanPredictor, inputSpecOf, FOLD_SECONDS_LIMIT, FOLDS_PER_BATCH, MAX_BATCHES,
  cleanOptions, batchSize, splitBatches, batchResources, screenProblems,
  buildRunFoldScript, buildSubmitScript, buildBatchFiles, parseSlurmTime
};

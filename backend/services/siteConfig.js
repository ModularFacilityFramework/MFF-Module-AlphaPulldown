// The two folders that belong to the site, not to a user: the shared library
// and the genetic databases. They come from core's one .env as
// MODULE_ALPHAPULLDOWN_LIBRARY_DIR and MODULE_ALPHAPULLDOWN_GENETIC_DB_DIR,
// read through coreApi.getModuleConfig() - never from the database, the Setup
// tab or a default in this code. A missing or unusable value is reported as
// such; no path is ever guessed. (A value added to .env is seen after core's
// backend restarts.)
const fs = require('fs');
const path = require('path');
const paths = require('./libraryPaths');

const KEYS = { library: 'LIBRARY_DIR', geneticDb: 'GENETIC_DB_DIR' };
const ENV_PREFIX = 'MODULE_ALPHAPULLDOWN_';
// Optional: where jobs find micromamba. See msaPlan.activationLines.
const MAMBA_KEYS = { mamba_exe: 'MAMBA_EXE', mamba_root: 'MAMBA_ROOT_PREFIX' };

let getConfig = () => ({});
// Site settings saved in Setup (alphapulldown_site_settings), kept here so the
// synchronous readers below see them; see siteSettings.js.
let stored = {};

function setStored(values) {
  stored = { ...values };
}

// Called once from register(coreApi).
function init(coreApi) {
  getConfig = () => coreApi.getModuleConfig() || {};
}

// One value, as { dir, problem }. problem is words for people, naming the key.
function resolveDir(cfg, key, what) {
  const raw = cfg[key];
  if (raw === undefined || String(raw).trim() === '') {
    return { dir: '', problem: `${what} is not set: add ${ENV_PREFIX}${key} to core's .env and restart core's backend.` };
  }
  const dir = String(raw).trim().replace(/\/+$/, '');
  if (!paths.isValidLibraryDir(dir)) {
    return { dir: '', problem: `${ENV_PREFIX}${key} is not usable: it must be an absolute path of letters, digits, dots, dashes and underscores.` };
  }
  return { dir, problem: '' };
}

function read(cfg = getConfig()) {
  return {
    library: resolveDir(cfg, KEYS.library, 'The library folder'),
    geneticDb: resolveDir(cfg, KEYS.geneticDb, 'The genetic database folder')
  };
}

function libraryDir() {
  return read().library.dir;
}

function geneticDbDir() {
  return read().geneticDb.dir;
}

// <genetic db>/pdb_seqres/pdb_seqres.txt when it is there, otherwise '' (the
// pipeline then looks in the database folder itself).
function pdbSeqresPath(dbDir = geneticDbDir()) {
  if (!dbDir) return '';
  const file = path.join(dbDir, 'pdb_seqres', 'pdb_seqres.txt');
  try {
    return fs.statSync(file).isFile() ? file : '';
  } catch (err) {
    return '';
  }
}

// { mamba_exe, mamba_root }: '' for one that is not set or is not a plain
// absolute path.
function mambaSettings(cfg = getConfig()) {
  return Object.fromEntries(Object.entries(MAMBA_KEYS).map(([name, key]) => [name, resolveDir(cfg, key, key).dir]));
}

// What the screen's GPU jobs need from the site. The weights folder has no
// default (it is never guessed); the partition, GPU request and AlphaJudge
// environment have the defaults named in the manifest.
const SCREEN_DEFAULTS = { partition: 'gpu', gres: 'gpu:1', gresLarge: '', judgeEnv: 'alphajudge', smallMaxResidues: 0 };
const WORD = /^[\w.:,=-]{1,100}$/;

function screenSettings(cfg = getConfig()) {
  const word = (key, fallback) => {
    const raw = cfg[key];
    return raw !== undefined && WORD.test(String(raw).trim()) ? String(raw).trim() : fallback;
  };
  const weights = resolveDir(cfg, 'AF3_WEIGHTS_DIR', 'The AlphaFold 3 model parameters folder');
  // core's .env overrides the folder saved in Setup
  const fromEnv = cfg.AF2_WEIGHTS_DIR !== undefined && String(cfg.AF2_WEIGHTS_DIR).trim() !== '';
  const af2 = fromEnv || stored.af2WeightsDir
    ? resolveDir(fromEnv ? cfg : { AF2_WEIGHTS_DIR: stored.af2WeightsDir }, 'AF2_WEIGHTS_DIR', 'The AlphaFold 2 model parameters folder')
    : { dir: '', problem: 'The AlphaFold 2 model parameters folder is not set: an administrator sets it in Setup.' };
  return {
    weightsDir: weights.dir,
    weightsProblem: weights.problem,
    af2WeightsDir: af2.dir,
    af2WeightsProblem: af2.problem,
    af2WeightsFromEnv: fromEnv,
    partition: word('SCREEN_PARTITION', SCREEN_DEFAULTS.partition),
    gres: word('SCREEN_GRES', SCREEN_DEFAULTS.gres),
    // folds above smallMaxResidues ask for gresLarge (the big cards); both must be set
    gresLarge: word('SCREEN_GRES_LARGE', SCREEN_DEFAULTS.gresLarge),
    smallMaxResidues: Number.isInteger(Number(cfg.SCREEN_SMALL_MAX_RESIDUES)) && Number(cfg.SCREEN_SMALL_MAX_RESIDUES) >= 100 && Number(cfg.SCREEN_SMALL_MAX_RESIDUES) <= 20000 ? Number(cfg.SCREEN_SMALL_MAX_RESIDUES) : 0,
    judgeEnv: word('ALPHAJUDGE_ENV', SCREEN_DEFAULTS.judgeEnv)
  };
}

// How the precompute's Slurm jobs are placed. The partition is one whose jobs
// no other job takes the place of (a job that has started is left to finish);
// at most `atOnce` of the jobs are in Slurm together, one for each protein.
// (msa: the CPU-only nodes; msa-gpu2/5/6: the CPUs of one GPU node each that its GPUs leave free; one list, so the first that can start the job takes it)
// (the msa partitions are open to the service by QOS msa: a job without it is refused)
const PRECOMPUTE_DEFAULTS = { partition: 'msa,msa-gpu2,msa-gpu5,msa-gpu6', qos: 'msa', atOnce: 200 };

function precomputePartition(cfg = getConfig()) {
  const raw = cfg.PRECOMPUTE_PARTITION;
  return raw !== undefined && WORD.test(String(raw).trim()) ? String(raw).trim() : PRECOMPUTE_DEFAULTS.partition;
}

function precomputeQos(cfg = getConfig()) {
  const raw = cfg.PRECOMPUTE_QOS;
  return raw !== undefined && WORD.test(String(raw).trim()) ? String(raw).trim() : PRECOMPUTE_DEFAULTS.qos;
}

function precomputeAtOnce(cfg = getConfig()) {
  const n = Number(cfg.PRECOMPUTE_MAX_JOBS);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : PRECOMPUTE_DEFAULTS.atOnce;
}

module.exports = { precomputePartition, precomputeQos, precomputeAtOnce, PRECOMPUTE_DEFAULTS, setStored, KEYS, MAMBA_KEYS, ENV_PREFIX, init, read, resolveDir, libraryDir, geneticDbDir, pdbSeqresPath, mambaSettings, screenSettings, SCREEN_DEFAULTS };

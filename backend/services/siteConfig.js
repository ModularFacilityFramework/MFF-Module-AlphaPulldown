// The folders that belong to the site, not to a user: the shared library, the
// genetic databases and the AlphaFold 3 parameters. An administrator sets them
// in Setup (saved in alphapulldown_site_settings, see siteSettings.js). Until
// one is saved there, the value in core's one .env (MODULE_ALPHAPULLDOWN_
// LIBRARY_DIR, _GENETIC_DB_DIR, _AF3_WEIGHTS_DIR, read through
// coreApi.getModuleConfig()) is the one in force, so nothing changes for a site
// that has only the .env. No default is written in this code; a missing or
// unusable value is reported as such and no path is ever guessed. (A value
// added to .env is seen after core's backend restarts.)
const fs = require('fs');
const path = require('path');
const paths = require('./libraryPaths');

const KEYS = { library: 'LIBRARY_DIR', geneticDb: 'GENETIC_DB_DIR', af3Weights: 'AF3_WEIGHTS_DIR' };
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
  getConfig = () => (typeof coreApi.getModuleConfig === 'function' ? coreApi.getModuleConfig() || {} : {});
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

// A site folder: the one saved in Setup when there is one, else core's .env.
// { dir, problem, source } with source 'setup', 'env' or '' (nothing set).
function folder(cfg, saved, key, what) {
  const own = String(saved || '').trim();
  if (own !== '') {
    const found = resolveDir({ [key]: own }, key, what);
    return found.dir
      ? { dir: found.dir, problem: '', source: 'setup' }
      : { dir: '', problem: `${what} saved in Setup is not usable: it must be an absolute path of letters, digits, dots, dashes and underscores.`, source: 'setup' };
  }
  const found = resolveDir(cfg, key, what);
  const unset = cfg[key] === undefined || String(cfg[key]).trim() === '';
  return {
    dir: found.dir,
    problem: unset ? `${what} is not set: an administrator sets it in Setup (or ${ENV_PREFIX}${key} in core's .env, then restart core's backend).` : found.problem,
    source: found.dir ? 'env' : ''
  };
}

function read(cfg = getConfig(), saved = stored) {
  return {
    library: folder(cfg, saved.libraryDir, KEYS.library, 'The library folder'),
    geneticDb: folder(cfg, saved.geneticDbDir, KEYS.geneticDb, 'The genetic database folder')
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
  const weights = folder(cfg, stored.af3WeightsDir, KEYS.af3Weights, 'The AlphaFold 3 model parameters folder');
  // core's .env overrides the folder saved in Setup
  const fromEnv = cfg.AF2_WEIGHTS_DIR !== undefined && String(cfg.AF2_WEIGHTS_DIR).trim() !== '';
  const af2 = fromEnv || stored.af2WeightsDir
    ? resolveDir(fromEnv ? cfg : { AF2_WEIGHTS_DIR: stored.af2WeightsDir }, 'AF2_WEIGHTS_DIR', 'The AlphaFold 2 model parameters folder')
    : { dir: '', problem: 'The AlphaFold 2 model parameters folder is not set: an administrator sets it in Setup.' };
  return {
    weightsDir: weights.dir,
    weightsProblem: weights.problem,
    weightsSource: weights.source,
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

module.exports = { setStored, folder, KEYS, MAMBA_KEYS, ENV_PREFIX, init, read, resolveDir, libraryDir, geneticDbDir, pdbSeqresPath, mambaSettings, screenSettings, SCREEN_DEFAULTS };

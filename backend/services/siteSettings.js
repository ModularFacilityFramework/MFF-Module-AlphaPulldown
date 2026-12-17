// The settings that belong to the site and are saved by staff in Setup
// (table alphapulldown_site_settings): the shared library folder, the genetic
// database folder, the AlphaFold 3 parameters folder (a saved value is used;
// until one is saved, core's .env value is, see siteConfig.js) and where the
// AlphaFold 2 parameters are, for the AlphaFold-Multimer predictor (there a
// value in core's .env, MODULE_ALPHAPULLDOWN_AF2_WEIGHTS_DIR, overrides the
// saved one). The saved values are kept in siteConfig too, which the
// synchronous readers use.
const fs = require('fs').promises;
const path = require('path');
const paths = require('./libraryPaths');
const siteConfig = require('./siteConfig');

const AF2_NAME = 'af2_weights_dir';
// the folders: request field, setting name, siteConfig's name for it, words
const FOLDERS = [
  { field: 'libraryDir', name: 'library_dir', stored: 'libraryDir', what: 'The library folder' },
  { field: 'geneticDbDir', name: 'genetic_databases_dir', stored: 'geneticDbDir', what: 'The genetic database folder' },
  { field: 'af3WeightsDir', name: 'af3_weights_dir', stored: 'af3WeightsDir', what: 'The AlphaFold 3 parameters folder' }
];
const AF2_FILES = [1, 2, 3, 4, 5].map(n => `params_model_${n}_multimer_v3.npz`);
let loaded = false;

// The folder that holds params/: a path ending in /params is taken as that
// folder's parent. '' when it is not a usable absolute path.
function normaliseWeightsDir(value) {
  let dir = String(value || '').trim().replace(/\/+$/, '');
  if (dir.endsWith('/params')) dir = dir.slice(0, -'/params'.length);
  return paths.isValidLibraryDir(dir) ? dir : '';
}

// { ok, problem }: whether <dir>/params/ holds the five multimer v3 files.
async function checkAf2Weights(dir, files = fs) {
  if (!dir) return { ok: false, problem: 'The AlphaFold 2 model parameters folder is not set.' };
  const missing = [];
  for (const name of AF2_FILES) {
    const info = await files.stat(path.join(dir, 'params', name)).catch(() => null);
    if (!info || !info.isFile()) missing.push(name);
  }
  if (missing.length === 0) return { ok: true, problem: '' };
  return {
    ok: false,
    problem: `${dir}/params does not hold the AlphaFold-Multimer v3 parameters (missing ${missing.length > 2 ? `${missing.slice(0, 2).join(', ')} and ${missing.length - 2} more` : missing.join(', ')}). Choose the folder that holds params/.`
  };
}

async function load(conn) {
  const rows = await conn.query('SELECT name, value FROM alphapulldown_site_settings');
  const byName = new Map(rows.map(r => [r.name, r.value]));
  siteConfig.setStored({ af2WeightsDir: byName.get(AF2_NAME) || '', ...Object.fromEntries(FOLDERS.map(f => [f.stored, byName.get(f.name) || ''])) });
  loaded = true;
}

// Reads the saved values once; later calls cost nothing (a save refreshes them).
async function ensure(conn) {
  if (!loaded) await load(conn);
}

// The values as Setup shows them: what is saved, what is in force and why.
async function describe(conn) {
  await load(conn);
  const site = siteConfig.screenSettings();
  const check = await checkAf2Weights(site.af2WeightsDir);
  const rows = await conn.query('SELECT name, value FROM alphapulldown_site_settings');
  const saved = new Map(rows.map(r => [r.name, r.value]));
  const found = siteConfig.read();
  const folders = {
    libraryDir: { ...found.library, saved: saved.get('library_dir') || '' },
    geneticDbDir: { ...found.geneticDb, saved: saved.get('genetic_databases_dir') || '' },
    af3WeightsDir: { dir: site.weightsDir, problem: site.weightsProblem, source: site.weightsSource, saved: saved.get('af3_weights_dir') || '' }
  };
  return {
    folders,
    af2WeightsDir: saved.get(AF2_NAME) || '',
    inForce: site.af2WeightsDir,
    fromEnv: site.af2WeightsFromEnv,
    ok: check.ok,
    problem: check.ok ? '' : (site.af2WeightsProblem || check.problem)
  };
}

// Saves the folder after checking it holds the files; { error } otherwise.
// An empty value clears the setting.
async function saveAf2WeightsDir(conn, value, userId) {
  const raw = String(value || '').trim();
  const dir = raw === '' ? '' : normaliseWeightsDir(raw);
  if (raw !== '' && !dir) return { error: 'The folder must be an absolute path of letters, digits, dots, dashes and underscores.' };
  if (dir) {
    const check = await checkAf2Weights(dir);
    if (!check.ok) return { error: check.problem };
  }
  await conn.query(
    'INSERT INTO alphapulldown_site_settings (name, value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)',
    [AF2_NAME, dir, userId]
  );
  await load(conn);
  return { dir };
}

// Saves the folders of `body` that are named in it (a missing field is left
// as it is; an empty one clears the saved value, so core's .env counts again).
// Each saved folder must exist on the server. Nothing is saved when one is
// refused: { error }, else { saved: [names] }.
async function saveFolders(conn, body, userId, files = fs) {
  const todo = [];
  for (const f of FOLDERS) {
    if (body[f.field] === undefined) continue;
    const raw = String(body[f.field] || '').trim().replace(/\/+$/, '');
    if (raw !== '' && !paths.isValidLibraryDir(raw)) return { error: `${f.what} must be an absolute path of letters, digits, dots, dashes and underscores.` };
    if (raw !== '') {
      const info = await files.stat(raw).catch(() => null);
      if (!info || !info.isDirectory()) return { error: `${f.what}: ${raw} is not a folder the server can see.` };
    }
    todo.push([f.name, raw]);
  }
  for (const [name, value] of todo) {
    await conn.query(
      'INSERT INTO alphapulldown_site_settings (name, value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)',
      [name, value, userId]
    );
  }
  await load(conn);
  return { saved: todo.map(t => t[0]) };
}

module.exports = { FOLDERS, saveFolders, AF2_FILES, normaliseWeightsDir, checkAf2Weights, ensure, describe, saveAf2WeightsDir };

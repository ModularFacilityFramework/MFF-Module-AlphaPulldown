// The settings that belong to the site and are saved by staff in Setup
// (table alphapulldown_site_settings). Today one: where the AlphaFold 2
// parameters are, for the AlphaFold-Multimer predictor. A value in core's .env
// (MODULE_ALPHAPULLDOWN_AF2_WEIGHTS_DIR) overrides it. The saved value is kept
// in siteConfig too, which the synchronous screen readers use.
const fs = require('fs').promises;
const path = require('path');
const paths = require('./libraryPaths');
const siteConfig = require('./siteConfig');

const AF2_NAME = 'af2_weights_dir';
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
  siteConfig.setStored({ af2WeightsDir: byName.get(AF2_NAME) || '' });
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
  const rows = await conn.query('SELECT value FROM alphapulldown_site_settings WHERE name = ?', [AF2_NAME]);
  return {
    af2WeightsDir: rows[0] ? rows[0].value : '',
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

module.exports = { AF2_FILES, normaliseWeightsDir, checkAf2Weights, ensure, describe, saveAf2WeightsDir };

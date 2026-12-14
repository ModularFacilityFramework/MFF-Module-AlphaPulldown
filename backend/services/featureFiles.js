// Which proteins of a project already have AlphaFold 3 features on disk.
// Shared by the Features tab (what is left to search) and the Prediction tab
// (what is missing before a run can start).
const fs = require('fs').promises;
const path = require('path');
const workspaceFiles = require('./workspaceFiles');
const { featureNameOf } = require('./msaPlan');

// Names with a <name>_af3_input.json or <name>_af3_input.json.xz in `dir`,
// which must really be inside `root`.
// A folder that does not exist yet holds none.
async function namesWithFeatures(root, dir) {
  try {
    const entries = await workspaceFiles.readdir(root, dir);
    return new Set(entries.map(featureNameOf).filter(Boolean));
  } catch (err) {
    if (err.code === 'ENOENT') return new Set();
    throw err;
  }
}

// A file of `dir` that is a link whose target is gone (a store that moved).
async function isBrokenLink(file) {
  const info = await fs.lstat(file).catch(() => null);
  return !!info && info.isSymbolicLink() && !(await fs.stat(file).catch(() => null));
}

// namesWithFeatures, without the names whose files are all links to nothing: a
// feature file that cannot be opened is not a feature.
async function namesWithWorkingFeatures(root, dir) {
  const names = await namesWithFeatures(root, dir);
  if (names.size === 0) return names;
  const entries = (await workspaceFiles.readdir(root, dir)).filter(entry => featureNameOf(entry));
  const dead = new Set(names);
  for (let at = 0; at < entries.length; at += 256) {
    const slice = entries.slice(at, at + 256);
    const state = await Promise.all(slice.map(async entry => (await fs.stat(path.join(dir, entry)).catch(() => null)) !== null));
    slice.forEach((entry, i) => { if (state[i]) dead.delete(featureNameOf(entry)); });
  }
  for (const name of dead) names.delete(name);
  return names;
}

// name -> when its compressed feature file was last written (ms).
async function featureTimes(root, dir) {
  const times = new Map();
  let entries;
  try {
    entries = await workspaceFiles.readdir(root, dir);
  } catch (err) {
    if (err.code === 'ENOENT') return times;
    throw err;
  }
  const files = entries.filter(entry => entry.endsWith('_af3_input.json.xz') && featureNameOf(entry));
  for (let at = 0; at < files.length; at += 256) {
    const slice = files.slice(at, at + 256);
    const infos = await Promise.all(slice.map(file => fs.lstat(path.join(dir, file)).catch(() => null)));
    infos.forEach((info, i) => { if (info && info.isFile()) times.set(featureNameOf(slice[i]), info.mtimeMs); });
  }
  return times;
}

// The folders of the list that are there, in their order. AlphaPulldown stops
// with an error on a features folder that does not exist, so none is passed.
async function existingFolders(dirs) {
  const found = [];
  for (const dir of dirs) {
    const info = await fs.stat(dir).catch(() => null);
    if (info && info.isDirectory()) found.push(dir);
  }
  return found;
}

module.exports = { namesWithFeatures, namesWithWorkingFeatures, isBrokenLink, featureTimes, existingFolders };

// Which proteins of a project already have AlphaFold 3 features on disk.
// Shared by the Features tab (what is left to search) and the Prediction tab
// (what is missing before a run can start).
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

module.exports = { namesWithFeatures };

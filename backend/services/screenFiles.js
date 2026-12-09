// The files a screen start writes into the user's workspace, through
// workspaceFiles (nothing leaves the workspace). Kept apart from the route so
// the real file code can be tested on an empty folder.
const path = require('path');
const workspaceFiles = require('./workspaceFiles');

// The screen's own folder is made here, first: nothing else creates it before
// provenance.json is written, and a missing folder makes the start fail.
async function writeProvenance(root, screenDir, record) {
  await workspaceFiles.mkdir(root, screenDir);
  await workspaceFiles.writeFile(root, path.join(screenDir, 'provenance.json'), `${JSON.stringify(record, null, 2)}\n`);
}

// One batch's folder: the three folders its job writes in, and its scripts and lists.
async function writeBatchFiles(root, batchDir, files) {
  for (const sub of ['logs', 'folds', 'work']) await workspaceFiles.mkdir(root, path.join(batchDir, sub));
  for (const [fileName, content] of Object.entries(files)) {
    await workspaceFiles.writeFile(root, path.join(batchDir, fileName), content, { mode: fileName.endsWith('.sh') ? 0o755 : 0o644 });
  }
}

module.exports = { writeProvenance, writeBatchFiles };

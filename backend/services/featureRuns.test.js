// Where a precompute job's folder is made: the Slurm module takes a job only
// from under this module's own folder in the user's workspace.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const createFeatureRuns = require('./featureRuns');
const { MODULE_DIRNAME } = require('./projectPaths');
const { DEFAULT_SETTINGS } = require('../routes/settingsRoutes');

test('a batch folder is written under the module folder of the workspace', async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'apfeat-'));
  const saved = [];
  const conn = { query: async (sql, values) => { saved.push([sql, values]); return { insertId: 7 }; } };
  const runs = createFeatureRuns({}, fn => fn(conn));
  try {
    await runs.prepareJobs({
      run: { id: 3 },
      proteins: [{ name: 'P1', sequence: 'MKT', length: 3 }],
      setDir: path.join(workspace, 'set'),
      settings: { ...DEFAULT_SETTINGS, data_dir: '/db', pdb_seqres_path: '/db/seqres.fasta' },
      user: { id: 1 },
      email: '',
      workspace: { path: workspace },
      method: 'af3',
      hardware: 'cpu/8cpu'
    });
    const runDir = path.join(MODULE_DIRNAME, 'features-runs', 'run-3', 'batch-7');
    assert.deepStrictEqual(saved[saved.length - 1][1], [runDir, 7]);
    const script = fs.readFileSync(path.join(workspace, runDir, 'submit.sh'), 'utf8');
    assert.match(script, /#SBATCH --partition=cpu/);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

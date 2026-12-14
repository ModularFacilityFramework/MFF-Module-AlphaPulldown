// The shared store: what a job writes there, what a second job skips, and how
// a job queued before the store existed is turned to it.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const plan = require('./msaPlan');
const msaStore = require('./msaStore');
const createFeatureRuns = require('./featureRuns');

const A = 'MKTAYIAKQRQISFVKSHFSRQ';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const settings = { data_dir: '/db', max_template_date: '2026-12-14', msa_time: '1:00:00' };

// a stand-in for the search: writes the file AlphaPulldown would
const SEARCH = `#!/bin/bash
for a in "$@"; do case "$a" in --output_dir=*) dest=\${a#--output_dir=} ;; --seq_index=*) i=\${a#--seq_index=} ;; esac; done
name=$(sed -n -e "$i p" msa_names.txt)
echo "$name" >> "$SEARCHED"
echo features > "$dest/\${name}_af3_input.json.xz"
`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apstore-'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'create_individual_features.py'), SEARCH, { mode: 0o755 });
  const kept = path.join(root, 'features', 'msa_v1_0123abcd');
  for (const dir of [path.join(kept, 'index'), path.join(kept, '.locks')]) fs.mkdirSync(dir, { recursive: true });
  return { root, bin, kept };
}

function runJob(dir, bin, proteins, outDir, featuresDir) {
  const files = plan.buildRunFiles({
    slug: 'x', settings, email: '', resources: { parallel: 1, cpus: 1, mem: '1G', time: '1:00:00' },
    proteins: proteins.map(p => ({ ...p, length: p.sequence.length, outDir })), featuresDir, redo: false
  });
  for (const sub of ['logs', 'index']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return proteins.map((p, i) => spawnSync('bash', ['run_one.sh', String(i + 1)], { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SEARCHED: path.join(dir, 'searched') } }).status);
}

const searched = dir => (fs.existsSync(path.join(dir, 'searched')) ? fs.readFileSync(path.join(dir, 'searched'), 'utf8').trim().split('\n') : []);

test('a job keeps a protein by its sequence, links it under its name, and the next job does not search it', () => {
  const { root, bin, kept } = setup();
  try {
    const first = path.join(root, 'run-1');
    const second = path.join(root, 'run-2');
    const project = path.join(root, 'project', 'features');
    assert.deepStrictEqual(runJob(first, bin, [{ name: 'mine', sequence: A }], kept, project), [0]);
    const file = `${msaStore.stemOf(sha(A))}_af3_input.json.xz`;
    assert.ok(fs.existsSync(path.join(kept, file)));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(kept, 'index', `${sha(A)}.json`), 'utf8')).file, file);
    assert.strictEqual(fs.readlinkSync(path.join(project, 'mine_af3_input.json.xz')), path.join(kept, file));
    assert.deepStrictEqual(runJob(second, bin, [{ name: 'another_name', sequence: A }], kept, project), [0]);
    assert.deepStrictEqual(searched(second), []);
    assert.strictEqual(fs.readlinkSync(path.join(project, 'another_name_af3_input.json.xz')), path.join(kept, file));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a batch queued for a proteome\'s own set is turned to the store', async () => {
  const { root, bin, kept } = setup();
  try {
    const old = path.join(root, 'features', 'UP000001816_2026_04_all_v1_833b8833');
    for (const dir of [path.join(old, 'index'), path.join(old, '.locks')]) fs.mkdirSync(dir, { recursive: true });
    const dir = path.join(root, 'precompute-runs', 'run-1-batch-1');
    const files = plan.buildRunFiles({
      slug: 'x', settings, email: '', resources: { parallel: 1, cpus: 1, mem: '1G', time: '1:00:00' },
      proteins: [{ name: 'P1', sequence: A, length: A.length, outDir: old }], featuresDir: '', redo: false, service: true
    });
    for (const sub of ['logs', 'index']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    const job = { id: 1, run_id: 1, state: 'PENDING', mode: 'features', run_dir: path.join('precompute-runs', 'run-1-batch-1') };
    const runs = createFeatureRuns({}, async fn => fn({ query: async () => [job] }));
    assert.strictEqual(await runs.retarget(root, kept, settings), 1);
    assert.strictEqual(await runs.retarget(root, kept, settings), 0);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'sets.txt'), 'utf8'), `${kept}\n`);
    const done = spawnSync('bash', ['run_one.sh', '1'], { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SEARCHED: path.join(dir, 'searched') } });
    assert.strictEqual(done.status, 0, String(done.stderr));
    assert.ok(fs.existsSync(path.join(kept, `${msaStore.stemOf(sha(A))}_af3_input.json.xz`)));
    assert.deepStrictEqual(fs.readdirSync(old).filter(n => n.endsWith('.xz')), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a link that points at nothing is no feature, and is made again from the store', async () => {
  const { root, kept } = setup();
  try {
    const libraryDir = root;
    const key = path.basename(kept);
    const file = `${msaStore.stemOf(sha(A))}_af3_input.json.xz`;
    fs.writeFileSync(path.join(kept, file), 'features');
    fs.writeFileSync(path.join(kept, 'index', `${sha(A)}.json`), JSON.stringify({ sha256: sha(A), file }));
    const project = path.join(root, 'project', 'features');
    fs.mkdirSync(project, { recursive: true });
    // what the library looked like before it moved
    fs.symlinkSync(path.join(root, 'gone', 'mine_af3_input.json.xz'), path.join(project, 'mine_af3_input.json.xz'));
    fs.symlinkSync(path.join(kept, file), path.join(project, 'fine_af3_input.json.xz'));
    const featureFiles = require('./featureFiles');
    assert.deepStrictEqual([...await featureFiles.namesWithFeatures(root, project)].sort(), ['fine', 'mine']);
    assert.deepStrictEqual([...await featureFiles.namesWithWorkingFeatures(root, project)], ['fine']);
    const linked = await msaStore.relinkBroken(root, project, libraryDir, { key, dataDir: '/db' }, [{ name: 'mine', sequence: A }, { name: 'fine', sequence: A }, { name: 'none', sequence: 'GGGG' }]);
    assert.deepStrictEqual([...linked], ['mine']);
    assert.strictEqual(fs.readlinkSync(path.join(project, 'mine_af3_input.json.xz')), path.join(kept, file));
    assert.deepStrictEqual([...await featureFiles.namesWithWorkingFeatures(root, project)].sort(), ['fine', 'mine']);
    assert.ok(!fs.existsSync(path.join(project, 'none_af3_input.json.xz')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

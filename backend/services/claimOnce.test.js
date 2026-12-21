// One search for each sequence, ever: jobs of different runs that reach the same sequence at the same moment,
// a stale claim, and a claim let go when the job ends.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const plan = require('./msaPlan');
const msaStore = require('./msaStore');

const A = 'MKTAYIAKQRQISFVKSHFSRQ';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const settings = { data_dir: '/db', max_template_date: '2026-12-14', msa_time: '1:00:00' };
// a slow stand-in for the search
const SEARCH = `#!/bin/bash
for a in "$@"; do case "$a" in --output_dir=*) dest=\${a#--output_dir=} ;; --seq_index=*) i=\${a#--seq_index=} ;; esac; done
name=$(sed -n -e "$i p" msa_names.txt)
echo "$name $SLURM_JOB_ID" >> "$SEARCHED"
sleep 2
echo features > "$dest/\${name}_af3_input.json.xz"
`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apclaim-'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'create_individual_features.py'), SEARCH, { mode: 0o755 });
  // a squeue that knows the jobs listed in $LIVE_JOBS
  fs.writeFileSync(path.join(bin, 'squeue'), '#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = "-j" ] && id=$2; shift; done\ncase " $LIVE_JOBS " in *" $id "*) echo RUNNING ;; *) echo "squeue: error: Invalid job id specified" >&2; exit 1 ;; esac\n', { mode: 0o755 });
  const kept = path.join(root, 'features', 'msa_v1_0123abcd');
  for (const dir of [path.join(kept, 'index'), path.join(kept, '.locks')]) fs.mkdirSync(dir, { recursive: true });
  return { root, bin, kept };
}

function prepare(dir, name, kept, featuresDir) {
  const files = plan.buildRunFiles({
    slug: 'x', settings, email: '', resources: { parallel: 1, cpus: 1, mem: '1G', time: '1:00:00' },
    proteins: [{ name, sequence: A, length: A.length, outDir: kept }], featuresDir, redo: false
  });
  for (const sub of ['logs', 'index']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), content);
}

const start = (dir, bin, job, searched, live = '') => new Promise(resolve => {
  const child = spawn('bash', ['run_one.sh', '1'], { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SEARCHED: searched, SLURM_JOB_ID: String(job), LIVE_JOBS: live, AP_CLAIM_WAIT: '1' } });
  child.on('close', code => resolve(code));
});
const lines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);

test('two jobs of different runs reach the same sequence together: one searches, the other waits and finds its features', async () => {
  const { root, bin, kept } = setup();
  try {
    const one = path.join(root, 'run-1');
    const two = path.join(root, 'run-2');
    prepare(one, 'first', kept, path.join(root, 'p1'));
    prepare(two, 'second', kept, path.join(root, 'p2'));
    const searched = path.join(root, 'searched');
    const codes = await Promise.all([start(one, bin, 101, searched, '101 102'), start(two, bin, 102, searched, '101 102')]);
    assert.deepStrictEqual(codes, [0, 0]);
    assert.strictEqual(lines(searched).length, 1);
    assert.ok(fs.existsSync(path.join(kept, `${msaStore.stemOf(sha(A))}_af3_input.json.xz`)));
    // the claim is let go
    assert.deepStrictEqual(fs.readdirSync(path.join(kept, '.locks')).filter(n => n.endsWith('.claim')), []);
    const timings = [one, two].map(d => fs.readFileSync(path.join(d, 'timings.tsv'), 'utf8'));
    assert.ok(timings.some(t => /\tskipped\t/.test(t)));
    assert.ok(timings.some(t => /\tok\t/.test(t)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a claim whose job is gone from Slurm is taken over, and a claim whose job is live is waited for', async () => {
  const { root, bin, kept } = setup();
  try {
    const dir = path.join(root, 'run-1');
    prepare(dir, 'mine', kept, path.join(root, 'p1'));
    const claim = path.join(kept, '.locks', `${msaStore.stemOf(sha(A))}.claim`);
    fs.writeFileSync(claim, '555 node1 1\n');
    const searched = path.join(root, 'searched');
    // job 555 is gone: taken over
    assert.strictEqual(await start(dir, bin, 201, searched, ''), 0);
    assert.deepStrictEqual(lines(searched), ['mine 201']);
    fs.rmSync(path.join(kept, `${msaStore.stemOf(sha(A))}_af3_input.json.xz`));
    fs.rmSync(searched);
    // job 555 is live and then ends having written nothing: the waiting job takes the claim after it
    fs.writeFileSync(claim, '555 node1 1\n');
    const waiting = start(dir, bin, 202, searched, '555');
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.deepStrictEqual(lines(searched), []);
    // (the live list in the waiting job's environment cannot change; the claim is withdrawn as its job would)
    fs.rmSync(claim);
    assert.strictEqual(await waiting, 0);
    assert.deepStrictEqual(lines(searched), ['mine 202']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the claim of a job that fails is let go', () => {
  const { root, bin, kept } = setup();
  try {
    const dir = path.join(root, 'run-1');
    prepare(dir, 'bad', kept, path.join(root, 'p1'));
    fs.writeFileSync(path.join(bin, 'create_individual_features.py'), '#!/bin/bash\nexit 3\n', { mode: 0o755 });
    const result = spawnSync('bash', ['run_one.sh', '1'], { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SLURM_JOB_ID: '301', LIVE_JOBS: '301' } });
    assert.notStrictEqual(result.status, 0);
    assert.deepStrictEqual(fs.readdirSync(path.join(kept, '.locks')).filter(n => n.endsWith('.claim')), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

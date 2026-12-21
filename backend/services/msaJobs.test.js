const test = require('node:test');
const path = require('path');
const assert = require('node:assert/strict');
const createMsaJobs = require('./msaJobs');
const plan = require('./msaPlan');

const settings = { msa_partition: 'msa,msa-gpu2', msa_qos: 'msa', env_manager: 'micromamba', env_name: 'af', data_dir: '/db', mamba_exe: '/m/mamba', mamba_root: '/m' };
const resources = { cpus: 8, mem: '32768M', time: '04:00:00' };

test('a protein job runs the run\'s run_one.sh for its own position, on the msa partitions, never requeued', () => {
  const text = plan.buildProteinScript({ slug: 'ap-msa-P1-7', settings, resources, index: 7 });
  assert.match(text, /#SBATCH --partition=msa,msa-gpu2/);
  assert.match(text, /#SBATCH --qos=msa/);
  assert.match(text, /#SBATCH --no-requeue/);
  assert.match(text, /#SBATCH --cpus-per-task=8/);
  assert.match(text, /#SBATCH --open-mode=append/);
  assert.match(text, /cd \.\.\/\.\. \|\| exit 1/);
  assert.match(text, /bash \.\/run_one\.sh 7\n/);
  assert.doesNotMatch(text, /xargs/);
});

test('the run takes its state from its jobs', () => {
  const job = (state, id = '1') => ({ state, slurm_job_id: state === 'WAITING' ? null : id });
  assert.equal(createMsaJobs.runStateOf([], {}), null);
  assert.equal(createMsaJobs.runStateOf([job('WAITING'), job('COMPLETED')]).state, 'PENDING');
  assert.equal(createMsaJobs.runStateOf([job('RUNNING'), job('PENDING')]).state, 'RUNNING');
  assert.equal(createMsaJobs.runStateOf([job('COMPLETED'), job('COMPLETED')]).state, 'COMPLETED');
  assert.equal(createMsaJobs.runStateOf([job('COMPLETED'), job('FAILED')]).state, 'FAILED');
  assert.equal(createMsaJobs.runStateOf([job('COMPLETED'), job('OUT_OF_MEMORY')]).state, 'OUT_OF_MEMORY');
});

function world(count, { room = 3 } = {}) {
  const jobs = Array.from({ length: count }, (_, i) => ({ id: i + 1, run_id: 5, protein_index: i + 1, length: 100 + i, work_dir: `/w/${i + 1}`, job_name: 'ap', science_project_id: null, slurm_job_id: null, state: 'WAITING', message: '' }));
  const run = { id: 5, owner_id: 9, state: 'PENDING', started_at: null };
  const sent = [];
  const slurmState = {};
  const names = {};
  const strangers = [];
  const claimRows = [];
  const db = async fn => fn({
    query: async (sql, params = []) => {
      if (/FROM alphapulldown_msa_job_claims/.test(sql)) return claimRows;
      if (/FROM alphapulldown_msa_runs WHERE id/.test(sql)) return [run];
      if (/FROM alphapulldown_msa_jobs WHERE run_id/.test(sql)) return jobs.map(j => ({ ...j }));
      const set = /UPDATE alphapulldown_msa_jobs SET slurm_job_id = \?, state = \? WHERE id = \?/.exec(sql);
      if (set) { Object.assign(jobs.find(j => j.id === params[2]), { slurm_job_id: params[0], state: params[1] }); return {}; }
      if (/UPDATE alphapulldown_msa_jobs SET state = \? WHERE id/.test(sql)) { jobs.find(j => j.id === params[1]).state = params[0]; return {}; }
      if (/SET state = 'CANCELLED' WHERE run_id/.test(sql)) { jobs.filter(j => !j.slurm_job_id && j.state === 'WAITING').forEach(j => { j.state = 'CANCELLED'; }); return {}; }
      if (/SET state = 'CANCELLING'/.test(sql)) { run.state = 'CANCELLING'; return {}; }
      if (/UPDATE alphapulldown_msa_runs SET state/.test(sql)) { run.state = params[0]; return {}; }
      return [];
    }
  });
  const coreApi = {
    callModuleAsUser: async (user, moduleId, method, path, opts = {}) => {
      assert.equal(user, 9);
      if (method === 'GET' && path === '/external/queue') {
        if (w.queueDown) return { ok: false, status: 500 };
        const live = Object.entries(slurmState).filter(([, state]) => !['COMPLETED', 'CANCELLED'].includes(state));
        return { ok: true, data: { jobs: [...live.map(([id, state]) => ({ jobId: Number(id), name: names[id] || '', state })), ...strangers] } };
      }
      if (method === 'POST' && path === '/external/jobs') { sent.push(path); const id = 100 + sent.length; slurmState[id] = 'PENDING'; names[id] = `ap-${/\/(\d+)$/.exec(opts.body.workDir)[1]}`; return { ok: true, data: { jobId: id } }; }
      const one = /\/external\/jobs\/(\d+)$/.exec(path);
      if (one) return { ok: true, data: { state: slurmState[one[1]] } };
      return { ok: false, status: 404 };
    }
  };
  const w = { coreApi, jobs, run, sent, slurmState, strangers, claimRows, queueDown: false, service: createMsaJobs(coreApi, db, { atOnce: () => room }) };
  return w;
}

test('only as many jobs go to Slurm as the limit allows, the rest wait and go as room comes', async () => {
  const w = world(6);
  assert.equal(await w.service.step(w.run, { force: true }), 'PENDING');
  assert.equal(w.sent.length, 3);
  assert.equal(w.jobs.filter(j => j.state === 'WAITING').length, 3);
  // two finish: two more go
  w.slurmState[101] = 'COMPLETED';
  w.slurmState[102] = 'COMPLETED';
  await w.service.step(w.run, { force: true });
  assert.equal(w.sent.length, 5);
  assert.equal(w.jobs.filter(j => j.state === 'WAITING').length, 1);
  assert.deepEqual((await w.service.summary(5)).total, 6);
});

test('the run is over when every job is', async () => {
  const w = world(2, { room: 5 });
  await w.service.step(w.run, { force: true });
  w.slurmState[101] = 'COMPLETED';
  w.slurmState[102] = 'COMPLETED';
  assert.equal(await w.service.step(w.run, { force: true }), 'COMPLETED');
});

test('a cancelled run reads Cancelling until every job has really ended in Slurm, and sends nothing meanwhile', async () => {
  const w = world(4, { room: 2 });
  await w.service.step(w.run, { force: true });
  assert.equal(w.sent.length, 2);
  // the cancel: unsent jobs dropped, the run waits for Slurm
  w.run.state = 'CANCELLING';
  w.jobs.filter(j => j.state === 'WAITING').forEach(j => { j.state = 'CANCELLED'; });
  assert.equal(await w.service.step(w.run, { force: true }), 'CANCELLING');
  assert.equal(w.sent.length, 2);
  w.slurmState[101] = 'CANCELLED';
  assert.equal(await w.service.step(w.run, { force: true }), 'CANCELLING');
  w.slurmState[102] = 'CANCELLED';
  assert.equal(await w.service.step(w.run, { force: true }), 'CANCELLED');
});

test('a protein that Slurm already has a job for under its name is taken up, never sent again; with the queue unreadable nothing is sent', async () => {
  const w = world(3, { room: 5 });
  w.strangers.push({ jobId: 777, name: 'ap-2', state: 'RUNNING' });
  w.queueDown = true;
  await w.service.step(w.run, { force: true });
  assert.equal(w.sent.length, 0);
  assert.match(w.service.lastTrouble(5), /queue could not be read/);
  w.queueDown = false;
  await w.service.step(w.run, { force: true });
  // proteins 1 and 3 are sent; protein 2 is the job Slurm already has
  assert.equal(w.sent.length, 2);
  const two = w.jobs.find(j => j.protein_index === 2);
  assert.equal(two.slurm_job_id, '777');
  assert.equal(two.state, 'RUNNING');
  // and later steps read it from the queue
  await w.service.step(w.run, { force: true });
  assert.equal(w.sent.length, 2);
});

test('a protein whose sequence another job is searching is not sent; it goes when that claim is over', async () => {
  const fs = require('fs');
  const os = require('os');
  const siteConfig = require('./siteConfig');
  const library = fs.mkdtempSync(path.join(os.tmpdir(), 'apclaims-'));
  try {
    siteConfig.init({ getModuleConfig: () => ({ LIBRARY_DIR: library, GENETIC_DB_DIR: '/db' }) });
    const store = path.join(library, 'features', 'msa_v1_aaaa');
    fs.mkdirSync(path.join(store, '.locks'), { recursive: true });
    const w = world(3, { room: 5 });
    [1, 2, 3].forEach(i => w.claimRows.push({ protein_index: i, claim_file: path.join(store, '.locks', `seq_${i}.claim`) }));
    // protein 2 is being searched by job 900, which Slurm has
    fs.writeFileSync(path.join(store, '.locks', 'seq_2.claim'), `900 node1 ${Math.floor(Date.now() / 1000) - 3600}\n`);
    w.strangers.push({ jobId: 900, name: 'someone-else', state: 'RUNNING' });
    await w.service.step(w.run, { force: true });
    assert.equal(w.sent.length, 2);
    assert.equal(w.jobs.find(j => j.protein_index === 2).state, 'WAITING');
    // that job ends: its claim is let go (or is stale) and protein 2 is sent
    w.strangers.length = 0;
    await w.service.step(w.run, { force: true });
    assert.equal(w.sent.length, 3);
  } finally {
    fs.rmSync(library, { recursive: true, force: true });
  }
});

test('Cancel drops what is not sent and cancels only the jobs Slurm has PENDING; a running job is never cancelled', async () => {
  const w = world(4, { room: 3 });
  await w.service.step(w.run, { force: true });
  assert.equal(w.sent.length, 3);
  w.slurmState[101] = 'RUNNING';
  const cancelled = [];
  const inner = w.coreApi.callModuleAsUser;
  w.coreApi.callModuleAsUser = async (user, moduleId, method, route, opts) => {
    const one = /\/external\/jobs\/(\d+)\/cancel$/.exec(route);
    if (one) { assert.deepEqual(opts.body, { pendingOnly: true }); cancelled.push(one[1]); w.slurmState[one[1]] = 'CANCELLED'; return { ok: true, data: { cancelled: true, started: false, state: 'CANCELLED' } }; }
    return inner(user, moduleId, method, route, opts);
  };
  const failures = await w.service.cancel(w.run);
  assert.deepEqual(failures, []);
  assert.deepEqual(cancelled.sort(), ['102', '103']);
  assert.equal(w.jobs.find(j => j.protein_index === 4).state, 'CANCELLED');
  // the running job goes on: the run reads CANCELLING until it ends, and sends nothing
  assert.equal(await w.service.step(w.run, { force: true }), 'CANCELLING');
  w.slurmState[101] = 'COMPLETED';
  assert.equal(await w.service.step(w.run, { force: true }), 'CANCELLED');
});

test('Cancel all cancels every job of the run, the running ones too, with a plain cancel', async () => {
  const w = world(4, { room: 3 });
  await w.service.step(w.run, { force: true });
  w.slurmState[101] = 'RUNNING';
  const bodies = {};
  const inner = w.coreApi.callModuleAsUser;
  w.coreApi.callModuleAsUser = async (user, moduleId, method, route, opts) => {
    const one = /\/external\/jobs\/(\d+)\/cancel$/.exec(route);
    if (one) { bodies[one[1]] = opts && opts.body; w.slurmState[one[1]] = 'CANCELLED'; return { ok: true, data: { cancelled: true, state: 'CANCELLED' } }; }
    return inner(user, moduleId, method, route, opts);
  };
  assert.deepEqual(await w.service.cancel(w.run, { all: true }), []);
  assert.deepEqual(Object.keys(bodies).sort(), ['101', '102', '103']);
  assert.ok(Object.values(bodies).every(b => b === undefined));
});

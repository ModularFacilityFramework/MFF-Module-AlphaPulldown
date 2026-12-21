const test = require('node:test');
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
  const db = async fn => fn({
    query: async (sql, params = []) => {
      if (/FROM alphapulldown_msa_runs WHERE id/.test(sql)) return [run];
      if (/FROM alphapulldown_msa_jobs WHERE run_id/.test(sql)) return jobs.map(j => ({ ...j }));
      const set = /UPDATE alphapulldown_msa_jobs SET slurm_job_id = \?, state = \? WHERE id = \?/.exec(sql);
      if (set) { Object.assign(jobs.find(j => j.id === params[2]), { slurm_job_id: params[0], state: params[1] }); return {}; }
      if (/UPDATE alphapulldown_msa_jobs SET state = \? WHERE id/.test(sql)) { jobs.find(j => j.id === params[1]).state = params[0]; return {}; }
      if (/UPDATE alphapulldown_msa_runs SET state/.test(sql)) { run.state = params[0]; return {}; }
      return [];
    }
  });
  const coreApi = {
    callModuleAsUser: async (user, moduleId, method, path) => {
      assert.equal(user, 9);
      if (method === 'POST' && path === '/external/jobs') { sent.push(path); const id = 100 + sent.length; slurmState[id] = 'PENDING'; return { ok: true, data: { jobId: id } }; }
      const one = /\/external\/jobs\/(\d+)$/.exec(path);
      if (one) return { ok: true, data: { state: slurmState[one[1]] } };
      return { ok: false, status: 404 };
    }
  };
  return { jobs, run, sent, slurmState, service: createMsaJobs(coreApi, db, { atOnce: () => room }) };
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

// Precompute the features of every protein of a library proteome into the
// shared library: look before starting, start, stop, resume, follow, and the
// log. Jobs run under the account of whoever starts or resumes. Only for
// staff and the roles granted "precompute" on the module's Page Access tab.
const express = require('express');
const { makeHelpers, httpError } = require('../services/routeHelpers');
const { pageGate, SEES_ALL } = require('../services/pageGate');
const { loadSettings } = require('../services/settingsStore');
const { msaProfile } = require('../services/speedProfiles');
const { loadSamples } = require('../services/speedRecorder');
const { estimateRun } = require('../services/speedEstimator');
const { namesWithFeatures } = require('../services/featureFiles');
const { getRequestContext } = require('../services/requestContext');
const { formatDateTime } = require('../services/dates');
const library = require('../services/libraryService');
const store = require('../services/libraryStore');
const paths = require('../services/libraryPaths');
const plan = require('../services/msaPlan');
const runPlan = require('../services/featureRunPlan');
const createFeatureRuns = require('../services/featureRuns');

const SAMPLE = 20;

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const { db, handle } = makeHelpers(coreApi);
  const runs = createFeatureRuns(coreApi, db);
  const gate = [coreApi.authenticateToken, ...pageGate(coreApi, 'precompute', { core: false })];
  const isStaff = user => (user.roles || []).some(r => SEES_ALL.includes(r));

  async function libraryConfig() {
    const config = await db(conn => library.loadConfig(conn));
    if (!config.configured) throw httpError(503, config.problem);
    return config;
  }

  // The proteome row a run is made from: the "all" file of that release when
  // there is one, so reviewed-only and full runs fill the same set.
  async function proteomeFor(id) {
    return db(async conn => {
      const row = await library.findProteome(conn, Number(id));
      if (!row) throw httpError(404, 'That proteome is not in the library.');
      const all = await conn.query('SELECT * FROM alphapulldown_library_proteomes WHERE upid = ? AND release_name = ? AND subset = ?', [row.upid, row.release_name, 'all']);
      return all[0] || row;
    });
  }

  // The entries with whether each is reviewed (UniProt's "sp" headers).
  async function entriesOf(config, proteome) {
    const list = await store.loadIndex(config.libraryDir, library.versionOf(proteome));
    return list.map(e => ({ accession: e.accession, length: e.length || e.sequence.length, sequence: e.sequence, reviewed: !!e.reviewed }));
  }

  function setKeyFor(config, proteome, settings) {
    return paths.featureSetKey({
      ...library.versionOf(proteome),
      tag: config.featureSetTag,
      format: paths.FEATURE_FORMAT,
      maxTemplateDate: settings.max_template_date,
      dataDir: settings.data_dir,
      envName: settings.env_name
    });
  }

  const doneIn = (config, key) => namesWithFeatures(config.libraryDir, paths.featureSetDir(config.libraryDir, key));

  // Where one run stands now.
  async function standing(config, run, { detail = false, now = false } = {}) {
    const { jobs, statusError } = await runs.refresh(run.id, { now });
    const proteome = await db(conn => library.findProteome(conn, Number(run.proteome_id)));
    if (!proteome) return null;
    const proteins = runPlan.chooseProteins(await entriesOf(config, proteome), { scope: run.scope, sample: run.sample_size });
    const done = await doneIn(config, run.set_key);
    const results = await runs.resultsOf(run.id);
    const liveIds = new Set(jobs.filter(runPlan.isLive).map(j => Number(j.id)));
    const { counts, failed } = runPlan.counts(proteins.map(p => p.name), done, results, liveIds);
    const state = runPlan.runState(run, jobs, counts, runs.isSending(run.id));
    const troubled = jobs.filter(j => j.message && ['REFUSED', 'UNKNOWN', 'FAILED', 'TIMEOUT', 'NODE_FAIL', 'OUT_OF_MEMORY'].includes(j.state));
    const summary = {
      id: Number(run.id),
      proteomeId: Number(run.proteome_id),
      upid: proteome.upid,
      release: proteome.release_name,
      featureSet: run.set_key,
      scope: run.scope,
      sample: run.sample_size,
      state,
      counts,
      jobs: { total: jobs.length, waiting: jobs.filter(j => j.state === 'WAITING').length, running: jobs.filter(j => j.state === 'RUNNING').length, queued: jobs.filter(j => j.state === 'PENDING').length },
      problem: troubled.length ? troubled[troubled.length - 1].message : (statusError || ''),
      updatedAt: run.updated_at
    };
    if (!detail) return summary;
    const remaining = proteins.filter(p => !done.has(p.name)).map(p => p.length);
    const cpus = new Map(jobs.map(j => [Number(j.id), j.cpus]));
    const size = await runs.sizeOf(config.libraryDir, run.set_key, proteins.filter(p => done.has(p.name)).map(p => p.name));
    return { run, jobs, results, summary, failed, stats: { ...runPlan.stats(results, cpus, remaining, counts.running || summary.jobs.running || 1), bytes: size.bytes } };
  }

  async function findRun(id) {
    const rows = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_runs WHERE id = ?', [Number(id)]));
    if (!rows[0]) throw httpError(404, 'Run not found');
    return rows[0];
  }

  async function names() {
    const users = await coreApi.listUsers();
    const byId = new Map(users.map(u => [Number(u.id), u.username]));
    return id => byId.get(Number(id)) || '';
  }

  async function cpusFree(req, partition) {
    const answer = await coreApi.callModule(req.headers.authorization, 'slurm', 'GET', '/external/cluster-state', { params: { scope: 'own' } });
    const list = answer.ok && answer.data && Array.isArray(answer.data.partitions) ? answer.data.partitions : [];
    const wanted = partition ? list.find(p => p.name === partition) : list.find(p => p.isDefault);
    return wanted && Number.isFinite(wanted.cpusFree) ? wanted.cpusFree : null;
  }

  // Everything a start depends on, for the preview and the start alike.
  async function consider(req, { proteomeId, scope, sample }) {
    const config = await libraryConfig();
    const proteome = await proteomeFor(proteomeId);
    const settings = await db(conn => loadSettings(conn, req.user.id));
    const workspace = await coreApi.getUserWorkspacePath(req.user);
    const entries = await entriesOf(config, proteome);
    const reviewedCount = entries.filter(e => e.reviewed).length;
    const proteins = runPlan.chooseProteins(entries, { scope, sample });
    const problems = plan.msaProblems(settings);
    if (!workspace.active) problems.push('Workspace storage is not available for your account, so there is nowhere to write the jobs.');
    if (proteins.length === 0) problems.push(scope === 'reviewed' ? 'This proteome has no reviewed entries.' : 'This proteome has no entries.');
    const key = setKeyFor(config, proteome, settings);
    const done = await doneIn(config, key);
    const toDo = proteins.filter(p => !done.has(p.name));
    const [run] = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_runs WHERE set_key = ?', [key]));
    return { config, proteome, settings, workspace, entries, reviewedCount, proteins, problems, key, toDo, done, run: run || null };
  }

  const wantedFrom = source => ({
    proteomeId: Number(source.proteomeId),
    scope: source.scope === 'reviewed' ? 'reviewed' : 'all',
    sample: String(source.sample) === String(SAMPLE) ? SAMPLE : null
  });

  // GET /feature-runs - every run, for the rows of the proteome table
  router.get('/feature-runs', ...gate, handle('Failed to list the feature runs', async (req, res) => {
    const config = await libraryConfig();
    const rows = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_runs ORDER BY updated_at DESC'));
    const list = [];
    for (const row of rows) {
      const summary = await standing(config, row);
      if (summary) list.push(summary);
    }
    res.json({ runs: list });
  }));

  router.get('/feature-runs/preview', ...gate, handle('Failed to prepare the estimate', async (req, res) => {
    const wanted = wantedFrom(req.query);
    const info = await consider(req, wanted);
    const jobs = runPlan.batches(info.toDo).length;
    const samples = await db(conn => loadSamples(conn, 'msa'));
    const lengths = info.toDo.map(p => p.length).sort((a, b) => a - b);
    const measured = lengths.length ? estimateRun({
      samples,
      profile: msaProfile(info.settings),
      complexes: { count: lengths.length, min: lengths[0], max: lengths[lengths.length - 1], atMost: x => lengths.filter(l => l <= x).length }
    }) : { available: false };
    const doneNames = info.proteins.filter(p => info.done.has(p.name)).slice(0, 200).map(p => p.name);
    const size = await runs.sizeOf(info.config.libraryDir, info.key, doneNames);
    const free = await cpusFree(req, info.settings.msa_partition);
    res.json({
      proteomeId: Number(info.proteome.id),
      scope: wanted.scope,
      sample: wanted.sample,
      entries: info.entries.length,
      reviewed: info.reviewedCount,
      total: info.proteins.length,
      done: info.proteins.length - info.toDo.length,
      toDo: info.toDo.length,
      jobs,
      cpusPerJob: info.settings.msa_cpus_per_task,
      memory: info.settings.msa_mem,
      partition: info.settings.msa_partition || null,
      cpusFree: free,
      maxTemplateDate: info.settings.max_template_date,
      featureSet: info.key,
      estimate: runPlan.estimate({
        toDo: info.toDo.length,
        jobs,
        cpus: info.settings.msa_cpus_per_task,
        measured: measured.available ? Math.round(measured.workSeconds.typical / lengths.length) : null,
        bytes: size.found ? Math.round(size.bytes / size.found) : null,
        cpusFree: free
      }),
      problems: info.problems,
      runId: info.run ? Number(info.run.id) : null
    });
  }));

  // Prepares the jobs for what is not done, records who asked, and sends them.
  async function launch(req, info, run, action) {
    const set = await db(conn => library.ensureSet(conn, info.config, info.proteome, info.settings, req.user.id));
    const { email } = await getRequestContext(coreApi, req);
    const profile = msaProfile(info.settings);
    await db(conn => conn.query("UPDATE alphapulldown_feature_runs SET status = 'running', updated_at = NOW() WHERE id = ?", [run.id]));
    await runs.dropWaiting(run.id);
    await runs.prepareJobs({ run, proteins: info.toDo, setDir: set.dir, settings: info.settings, user: req.user, email, workspace: info.workspace, ...profile });
    await runs.addEvent(run.id, req.user.id, action, `${info.toDo.length} proteins to do, ${info.proteins.length - info.toDo.length} already done`);
    runs.send(Number(run.id)).catch(err => console.error(`[alphapulldown] sending the jobs of feature run ${run.id} failed:`, err));
  }

  async function mustBeIdle(config, run) {
    const now = await standing(config, run, { now: true });
    if (now && (now.state === 'running' || now.state === 'stopping')) {
      throw httpError(409, now.state === 'stopping' ? 'This run is still stopping. Try again in a moment.' : 'This run is going already.');
    }
  }

  // POST /feature-runs { proteomeId, scope, sample? }
  router.post('/feature-runs', ...gate, handle('Failed to start the run', async (req, res) => {
    const wanted = wantedFrom(req.body || {});
    const info = await consider(req, wanted);
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    if (info.toDo.length === 0) throw httpError(400, 'Every one of these proteins already has its features.');
    const id = await runs.exclusive(info.key, async () => {
      const [old] = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_runs WHERE set_key = ?', [info.key]));
      if (old) {
        await mustBeIdle(info.config, old);
        await db(conn => conn.query('UPDATE alphapulldown_feature_runs SET proteome_id = ?, scope = ?, sample_size = ? WHERE id = ?', [info.proteome.id, wanted.scope, wanted.sample, old.id]));
        await launch(req, info, old, 'started');
        return Number(old.id);
      }
      const insert = await db(conn => conn.query(
        'INSERT INTO alphapulldown_feature_runs (proteome_id, set_key, scope, sample_size, created_by) VALUES (?, ?, ?, ?, ?)',
        [info.proteome.id, info.key, wanted.scope, wanted.sample, req.user.id]
      ));
      const run = { id: Number(insert.insertId) };
      await launch(req, info, run, 'started');
      return run.id;
    });
    res.status(201).json({ id });
  }));

  // POST /feature-runs/:id/resume - the missing and failed proteins only
  router.post('/feature-runs/:id/resume', ...gate, handle('Failed to resume the run', async (req, res) => {
    const run = await findRun(req.params.id);
    const info = await consider(req, { proteomeId: run.proteome_id, scope: run.scope, sample: run.sample_size });
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    if (info.key !== run.set_key) {
      throw httpError(409, 'Your Setup values, or the feature set tag, differ from the ones this run was made with, so resuming would fill another set. Start a new run instead.');
    }
    if (info.toDo.length === 0) throw httpError(400, 'Nothing is left to do.');
    await runs.exclusive(info.key, async () => {
      await mustBeIdle(info.config, run);
      await launch(req, info, run, 'resumed');
    });
    res.json({ id: Number(run.id) });
  }));

  router.post('/feature-runs/:id/stop', ...gate, handle('Failed to stop the run', async (req, res) => {
    const run = await findRun(req.params.id);
    const jobs = await runs.jobsOf(run.id);
    const others = jobs.some(j => runPlan.isLive(j) && Number(j.user_id) !== Number(req.user.id));
    if (others && !isStaff(req.user)) throw httpError(403, 'Only the person whose jobs these are, or staff, can stop them.');
    await db(conn => conn.query("UPDATE alphapulldown_feature_runs SET status = 'stopped' WHERE id = ?", [run.id]));
    await runs.addEvent(run.id, req.user.id, 'stopped');
    const failures = await runs.cancel(Number(run.id));
    await runs.refresh(run.id, { now: true });
    res.json({ success: failures.length === 0, problem: failures.length ? `Some jobs could not be cancelled: ${failures.slice(0, 3).join('; ')}` : '' });
  }));

  router.get('/feature-runs/:id', ...gate, handle('Failed to read the run', async (req, res) => {
    const config = await libraryConfig();
    const found = await standing(config, await findRun(req.params.id), { detail: true });
    if (!found) throw httpError(404, 'The proteome of this run is no longer in the library.');
    const who = await names();
    const staff = isStaff(req.user);
    const owners = new Map(found.jobs.map(j => [Number(j.id), Number(j.user_id)]));
    const slurmIds = new Map(found.jobs.map(j => [Number(j.id), j.slurm_job_id]));
    res.json({
      ...found.summary,
      stats: found.stats,
      failed: found.failed,
      events: (await db(conn => conn.query('SELECT * FROM alphapulldown_feature_events WHERE run_id = ? ORDER BY id DESC LIMIT 200', [found.run.id])))
        .map(e => ({ id: Number(e.id), at: e.created_at, by: who(e.user_id), action: e.action, detail: e.detail })),
      // newest first; the whole of it is in the download
      proteins: found.results.slice(-500).reverse().map(r => ({
        id: Number(r.id), name: r.name, length: r.length, status: r.status, seconds: r.seconds,
        jobId: slurmIds.get(Number(r.job_id)) || '',
        node: staff || owners.get(Number(r.job_id)) === Number(req.user.id) ? r.node : '',
        startedAt: r.started_at, endedAt: r.ended_at, error: r.error
      })),
      attempts: found.results.length,
      canStop: staff || found.jobs.filter(runPlan.isLive).every(j => Number(j.user_id) === Number(req.user.id))
    });
  }));

  router.get('/feature-runs/:id/log', ...gate, handle('Failed to make the log', async (req, res) => {
    const run = await findRun(req.params.id);
    await runs.refresh(run.id);
    const events = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_events WHERE run_id = ? ORDER BY id', [run.id]));
    const staff = isStaff(req.user);
    const content = runPlan.logCsv({
      events,
      results: await runs.resultsOf(run.id),
      jobs: await runs.jobsOf(run.id),
      who: await names(),
      showNodes: owner => staff || owner === Number(req.user.id)
    });
    const day = formatDateTime(new Date()).slice(0, 10).replace(/\//g, '-');
    res.json({ fileName: `features_run_${run.id}_${day}.csv`, type: 'text/csv', content });
  }));

  return router;
};

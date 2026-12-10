// Precompute the features of every protein of a library proteome into the
// shared library: look before starting, start, stop, resume, follow, and the
// log. A service of the facility for everyone: the jobs run as its service
// account, built from the site's own settings, and the run records who started,
// stopped or resumed it. Only for whoever core grants the "precompute" page
// (Setup -> Preferences -> Access), any of whom may do each of those.
const express = require('express');
const { makeHelpers, httpError } = require('../services/routeHelpers');
const { isStaffUser } = require('../services/staffOnly');
const serviceSettings = require('../services/serviceSettings');
const { msaProfile } = require('../services/speedProfiles');
const { loadSamples } = require('../services/speedRecorder');
const { estimateRun } = require('../services/speedEstimator');
const { namesWithFeatures, featureTimes } = require('../services/featureFiles');
const dbs = require('../services/geneticDbs');
const createDbJobs = require('../services/dbJobs');
const { formatDateTime, today } = require('../services/dates');
const library = require('../services/libraryService');
const store = require('../services/libraryStore');
const paths = require('../services/libraryPaths');
const plan = require('../services/msaPlan');
const runPlan = require('../services/featureRunPlan');
const createFeatureRuns = require('../services/featureRuns');

const SAMPLE = 20;
// redoing templates searches only pdb_seqres: far less memory than a full search
const TEMPLATES_MEM = '16G';
const TEMPLATES_CPUS = 4;

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const { db, handle } = makeHelpers(coreApi);
  const runs = createFeatureRuns(coreApi, db);
  const databases = createDbJobs(coreApi, db, coreApi.databaseJobOptions);
  const gate = [coreApi.authenticateToken, coreApi.requirePage('precompute')];
  const isStaff = isStaffUser;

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

  const setKeyFor = (config, proteome, settings) => library.setKeyOf(config, proteome, settings);

  // The template date a set was made with; '' when the set is not known.
  async function dateOfSet(key) {
    const [set] = await db(conn => conn.query('SELECT max_template_date FROM alphapulldown_library_feature_sets WHERE set_key = ?', [key]));
    return set ? set.max_template_date : '';
  }

  // When nobody has chosen a date: the one of the feature set this proteome
  // already has, whoever made it (the precompute or a screen), so a later start
  // carries on with it; otherwise today.
  async function defaultDate(config, proteome, settings) {
    const date = await db(conn => library.existingSetDate(conn, config, proteome, settings, async key => (await doneIn(config, key)).size));
    return date ? { date, from: 'existing' } : { date: today(), from: 'today' };
  }

  const doneIn = (config, key) => namesWithFeatures(config.libraryDir, paths.featureSetDir(config.libraryDir, key));

  const setTimes = (config, key) => featureTimes(config.libraryDir, paths.featureSetDir(config.libraryDir, key));

  // The proteins a run is about and which of them are done. Redoing templates:
  // every protein with features, done when its file is newer than `since`.
  async function workOf(config, run, proteome) {
    const entries = await entriesOf(config, proteome);
    if (run.mode !== 'templates') {
      return { proteins: runPlan.chooseProteins(entries, { scope: run.scope, sample: run.sample_size }), done: await doneIn(config, run.set_key) };
    }
    const times = await setTimes(config, run.set_key);
    const since = new Date(run.since).getTime();
    return {
      proteins: runPlan.chooseProteins(entries, { scope: 'all' }).filter(p => times.has(p.name)),
      done: new Set([...times].filter(([, at]) => at >= since).map(([name]) => name))
    };
  }

  // Where one run stands now.
  async function standing(config, run, { detail = false, now = false } = {}) {
    const refreshed = await runs.refresh(run.id, { now });
    const { statusError } = refreshed;
    const mode = run.mode || 'features';
    const jobs = refreshed.jobs.filter(j => (j.mode || 'features') === mode);
    const proteome = await db(conn => library.findProteome(conn, Number(run.proteome_id)));
    if (!proteome) return null;
    const { proteins, done } = await workOf(config, run, proteome);
    const results = await runs.resultsOf(run.id);
    const liveIds = new Set(jobs.filter(runPlan.isLive).map(j => Number(j.id)));
    const { counts, failed } = runPlan.counts(proteins.map(p => p.name), done, results, liveIds);
    if (runPlan.neverStarted(run, jobs, results, runs.isSending(Number(run.id)))) return null;
    const state = runPlan.runState(run, jobs, counts, runs.isSending(Number(run.id)));
    const troubled = jobs.filter(j => j.message && ['REFUSED', 'UNKNOWN', 'FAILED', 'TIMEOUT', 'NODE_FAIL', 'OUT_OF_MEMORY'].includes(j.state));
    const summary = {
      id: Number(run.id),
      proteomeId: Number(run.proteome_id),
      upid: proteome.upid,
      release: proteome.release_name,
      featureSet: run.set_key,
      maxTemplateDate: await dateOfSet(run.set_key),
      scope: run.scope,
      sample: run.sample_size,
      mode,
      state,
      counts,
      jobs: runPlan.jobCounts(jobs),
      problem: troubled.length ? troubled[troubled.length - 1].message : (statusError || ''),
      updatedAt: run.updated_at
    };
    if (!detail) return summary;
    const cpus = new Map(jobs.map(j => [Number(j.id), j.cpus]));
    const size = await runs.sizeOf(config.libraryDir, run.set_key, proteins.filter(p => done.has(p.name)).map(p => p.name));
    return { run, jobs, results, summary, failed, proteins, done, stats: { ...runPlan.stats(results, cpus), bytes: size.bytes } };
  }

  // Seconds a protein took in earlier runs here with these job settings; null
  // when too few are recorded.
  async function earlierSeconds(profile, lengths) {
    if (lengths.length === 0) return null;
    const samples = await db(conn => loadSamples(conn, 'msa'));
    const sorted = lengths.slice().sort((a, b) => a - b);
    const found = estimateRun({
      samples,
      profile,
      complexes: { count: sorted.length, min: sorted[0], max: sorted[sorted.length - 1], atMost: x => sorted.filter(l => l <= x).length }
    });
    return found.available ? Math.round(found.workSeconds.typical / sorted.length) : null;
  }

  // For a run that is going: how long since it was last started or resumed,
  // and when it should end.
  async function timing(req, found) {
    const { state } = found.summary;
    if (state !== 'running' && state !== 'stopping') return null;
    const [since] = await db(conn => conn.query(
      `SELECT created_at, TIMESTAMPDIFF(SECOND, created_at, NOW()) AS seconds FROM alphapulldown_feature_events
       WHERE run_id = ? AND action IN ('started', 'resumed') ORDER BY created_at DESC, id DESC LIMIT 1`,
      [found.run.id]
    ));
    const out = { startedAt: since ? since.created_at : null, elapsedSeconds: since ? Math.max(0, Number(since.seconds)) : null, estimate: null };
    if (state !== 'running') return out;
    const lengths = new Map(found.proteins.map(p => [p.name, p.length]));
    const work = runPlan.openWork(found.jobs, found.done, found.results, lengths, Date.now());
    if (work.length === 0) return out;
    const job = found.jobs.filter(runPlan.isLive)[0];
    const open = work.flatMap(j => j.proteins.map(p => p.length));
    const times = found.run.mode === 'templates'
      ? runPlan.expectedTimes(found.results, null, runPlan.GUESS_TEMPLATE_SECONDS)
      : runPlan.expectedTimes(found.results, await earlierSeconds({ method: job.method, hardware: job.hardware }, open));
    let free = null;
    if (!work.some(j => j.running)) {
      const site = await db(conn => serviceSettings.load(conn, today()));
      free = await cpusFree(req, site.msa_partition);
    }
    const atOnce = runPlan.jobsAtOnce(work, job.cpus, free);
    const leftSeconds = runPlan.timeLeft(work, atOnce, times.secondsFor);
    const { secondsFor, ...basis } = times;
    out.estimate = { ...basis, atOnce, leftSeconds, endsAt: new Date(Date.now() + leftSeconds * 1000).toISOString() };
    return out;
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
  // templates: the date asked for (ISO), '' to take the default.
  async function consider(req, { proteomeId, scope, sample, templates }) {
    const config = await libraryConfig();
    const proteome = await proteomeFor(proteomeId);
    const site = await db(conn => serviceSettings.load(conn, today()));
    if (templates && !serviceSettings.isDay(templates)) throw httpError(400, 'Write the template date as day, month and year.');
    const chosen = templates ? { date: templates, from: 'chosen' } : await defaultDate(config, proteome, site);
    const settings = { ...site, max_template_date: chosen.date };
    const entries = await entriesOf(config, proteome);
    const reviewedCount = entries.filter(e => e.reviewed).length;
    const proteins = runPlan.chooseProteins(entries, { scope, sample });
    const problems = plan.msaProblems(settings);
    if (proteins.length === 0) problems.push(scope === 'reviewed' ? 'This proteome has no reviewed entries.' : 'This proteome has no entries.');
    const key = setKeyFor(config, proteome, settings);
    const done = await doneIn(config, key);
    const toDo = proteins.filter(p => !done.has(p.name));
    const [run] = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_runs WHERE set_key = ?', [key]));
    return { config, proteome, settings, templatesFrom: chosen.from, entries, reviewedCount, proteins, problems, key, toDo, done, run: run || null };
  }

  const wantedFrom = source => ({
    proteomeId: Number(source.proteomeId),
    scope: source.scope === 'reviewed' ? 'reviewed' : 'all',
    sample: String(source.sample) === String(SAMPLE) ? SAMPLE : null,
    templates: String(source.templates || '')
  });

  // A run whose jobs have all ended with proteins left (a node was lost, a
  // job was cut off, a search failed) is started again by itself, with what is
  // missing, as the facility's service account like the original jobs. A
  // protein that failed MAX_PROTEIN_ATTEMPTS times is left out and shown on
  // the run's page with its reason; so is a run that restarted
  // MAX_IDLE_RESTARTS times in a row without one new feature.
  async function resumeByItself(row) {
    const config = await libraryConfig();
    const found = await standing(config, row, { detail: true, now: true });
    if (!found || found.run.mode === 'templates') return false;
    const events = await db(conn => conn.query('SELECT action, detail FROM alphapulldown_feature_events WHERE run_id = ? ORDER BY created_at DESC, id DESC LIMIT 20', [row.id]));
    const again = runPlan.autoResume({ runStatus: found.run.status, state: found.summary.state, proteins: found.proteins, done: found.done, results: found.results, events });
    if (!again.resume) return false;
    // as whoever the run's jobs belong to
    const lastJob = found.jobs[found.jobs.length - 1];
    if (!lastJob) return false;
    const req = { user: { id: lastJob.user_id }, headers: {} };
    const info = await consider(req, { proteomeId: row.proteome_id, scope: row.scope, sample: row.sample_size, templates: await dateOfSet(row.set_key) });
    if (info.problems.length > 0 || info.key !== row.set_key) return false;
    await runs.exclusive(info.key, async () => {
      await mustBeIdle(info.config, row);
      await launch(req, info, row, 'auto-resumed', { proteins: again.names, detail: `${again.names.length} proteins to do; done ${found.done.size}` });
    });
    return true;
  }

  // A protein whose search failed is sent again (with more memory) as soon as
  // it has failed, while the rest of the run goes on: it need not wait for the
  // slowest job of the run to end, which took days. The same limits hold: 3
  // failed searches per protein.
  async function retryFailedByItself(row) {
    if (row.status === 'stopped') return false;
    const config = await libraryConfig();
    const found = await standing(config, row, { detail: true });
    if (!found || found.run.mode === 'templates' || found.summary.state !== 'running') return false;
    const names = runPlan.retryNow({ proteins: found.proteins, done: found.done, results: found.results, jobs: found.jobs });
    if (names.length === 0) return false;
    const lastJob = found.jobs[found.jobs.length - 1];
    if (!lastJob) return false;
    const req = { user: { id: lastJob.user_id }, headers: {} };
    const info = await consider(req, { proteomeId: row.proteome_id, scope: row.scope, sample: row.sample_size, templates: await dateOfSet(row.set_key) });
    if (info.problems.length > 0 || info.key !== row.set_key) return false;
    await runs.exclusive(info.key, () => launch(req, info, row, 'retried', { proteins: names, keepWaiting: true, detail: `${names.length} proteins to search again after a failure` }));
    return true;
  }

  async function resumeAllByItself() {
    const rows = await db(conn => conn.query("SELECT * FROM alphapulldown_feature_runs WHERE status <> 'stopped'"));
    for (const row of rows) {
      try {
        if (!(await resumeByItself(row))) await retryFailedByItself(row);
      } catch (err) {
        console.error(`[alphapulldown] automatic restart of feature run ${row.id} failed:`, err.message);
      }
    }
  }

  // Looked at every ten minutes (coreApi.featureAutoResumeMs, 0 to switch off).
  const autoEvery = coreApi.featureAutoResumeMs === undefined ? 10 * 60 * 1000 : coreApi.featureAutoResumeMs;
  if (autoEvery > 0) {
    let going = false;
    setInterval(() => {
      if (going) return;
      going = true;
      resumeAllByItself().catch(err => console.error('[alphapulldown] automatic restart of feature runs failed:', err.message)).finally(() => { going = false; });
    }, autoEvery).unref();
  }

  // Every minute: what a run's queue has room for of its waiting jobs is sent
  // (coreApi.featureTopUpMs, 0 to switch off).
  const topUpEvery = coreApi.featureTopUpMs === undefined ? 60 * 1000 : coreApi.featureTopUpMs;
  if (topUpEvery > 0) {
    let topping = false;
    setInterval(() => {
      if (topping) return;
      topping = true;
      runs.topUp().catch(err => console.error('[alphapulldown] sending the waiting jobs of the feature runs failed:', err.message)).finally(() => { topping = false; });
    }, topUpEvery).unref();
  }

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
    const measured = await earlierSeconds(msaProfile(info.settings), info.toDo.map(p => p.length));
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
      templatesFrom: info.templatesFrom,
      environment: info.settings.env_name,
      featureSet: info.key,
      estimate: runPlan.estimate({
        toDo: info.toDo.length,
        jobs,
        cpus: info.settings.msa_cpus_per_task,
        measured,
        bytes: size.found ? Math.round(size.bytes / size.found) : null,
        cpusFree: free
      }),
      problems: info.problems,
      runId: info.run && !(await hidden(info.run)) ? Number(info.run.id) : null
    });
  }));

  const hidden = async run => runPlan.neverStarted(run, await runs.jobsOf(run.id), await runs.resultsOf(run.id), runs.isSending(Number(run.id)));

  // Takes a run that never started out of the database altogether.
  async function forget(id) {
    await runs.discard((await runs.jobsOf(id)).map(job => Number(job.id)));
    await db(async conn => {
      await conn.query('DELETE FROM alphapulldown_feature_events WHERE run_id = ?', [id]);
      await conn.query('DELETE FROM alphapulldown_feature_runs WHERE id = ?', [id]);
    });
  }

  // Prepares the jobs for what is not done and sends them. The answer waits for
  // the first job's: when that is turned down nothing was started, what was
  // prepared is taken back (all of a new run) and the reason is the answer.
  // templatesSince: a Date, to redo the templates of `proteins` instead.
  async function launch(req, info, run, action, { isNew = false, templatesSince = null, proteins = info.toDo, detail = '', keepWaiting = false } = {}) {
    const set = await db(conn => library.ensureSet(conn, info.config, info.proteome, info.settings, req.user.id, { service: true }));
    const settings = templatesSince
      ? { ...info.settings, msa_mem: TEMPLATES_MEM, msa_cpus_per_task: Math.min(TEMPLATES_CPUS, info.settings.msa_cpus_per_task) }
      : info.settings;
    const profile = msaProfile(settings);
    const before = { mode: run.mode || 'features', since: run.since || null };
    await db(conn => conn.query(
      "UPDATE alphapulldown_feature_runs SET status = 'running', mode = ?, since = ?, updated_at = NOW() WHERE id = ?",
      [templatesSince ? 'templates' : 'features', templatesSince, run.id]
    ));
    if (!keepWaiting) await runs.dropWaiting(run.id);
    // A protein whose search failed is sent back with more memory, in jobs of its own kind.
    const groups = templatesSince ? [{ failures: 0, proteins }] : runPlan.memoryGroups(proteins, await runs.resultsOf(run.id));
    const baseMB = plan.parseMemMB(settings.msa_mem);
    let ids = [];
    let first;
    try {
      for (const group of groups) {
        const grouped = group.failures === 0 ? settings : { ...settings, msa_mem: `${runPlan.memoryFor(baseMB, group.failures)}M` };
        ids = ids.concat(await runs.prepareJobs({
          run, proteins: group.proteins, libraryDir: info.config.libraryDir, setDir: set.dir, settings: grouped, user: req.user, ...profile,
          templatesSince: templatesSince ? templatesSince.getTime() / 1000 : null
        }));
      }
      first = await runs.launch(Number(run.id));
    } catch (err) {
      if (isNew) await forget(run.id);
      throw err;
    }
    if (first.refused) {
      if (isNew) {
        await forget(run.id);
      } else {
        await runs.discard(ids);
        await db(conn => conn.query('UPDATE alphapulldown_feature_runs SET status = ?, mode = ?, since = ? WHERE id = ?', [run.status, before.mode, before.since, run.id]));
      }
      throw httpError(502, `Nothing was started. The cluster did not accept the job: ${first.refused}`);
    }
    await runs.addEvent(run.id, req.user.id, action, detail || (templatesSince
      ? `templates of ${proteins.length} proteins to redo`
      : `${info.toDo.length} proteins to do, ${info.proteins.length - info.toDo.length} already done`));
  }

  async function mustBeIdle(config, run) {
    const now = await standing(config, run, { now: true });
    if (now && (now.state === 'running' || now.state === 'stopping')) {
      throw httpError(409, now.state === 'stopping' ? 'This run is still stopping. Try again in a moment.' : 'This run is going already.');
    }
  }

  // When the PDB files last changed; features written before that were made
  // with the older ones.
  // To the second, as the jobs compare it.
  async function pdbChanged() {
    const root = databases.database();
    const changed = await dbs.pdbChangedAt(root);
    if (!changed) throw httpError(503, 'The PDB files could not be found in the genetic database folder.');
    return new Date(Math.floor(changed.getTime() / 1000) * 1000);
  }

  // Starts (or carries on) redoing the templates of a run's older features.
  async function redoTemplates(req, run, action) {
    if (await databases.updating('pdb')) throw httpError(409, 'The PDB structures and sequences are being updated. Redo the templates after that has ended.');
    const info = await consider(req, { proteomeId: run.proteome_id, scope: run.scope, sample: run.sample_size, templates: await dateOfSet(run.set_key) });
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    if (info.key !== run.set_key) {
      throw httpError(409, 'The feature set tag or the service\'s environment differs from what this set was made with, so its templates cannot be redone.');
    }
    await runs.exclusive(info.key, async () => {
      await mustBeIdle(info.config, run);
      const since = await pdbChanged();
      const times = await setTimes(info.config, run.set_key);
      const older = runPlan.chooseProteins(info.entries, { scope: 'all' }).filter(p => times.has(p.name) && times.get(p.name) < since.getTime());
      if (older.length === 0) throw httpError(400, 'No features in this set are older than the PDB files.');
      await launch(req, info, run, action, { templatesSince: since, proteins: older });
    });
  }

  // GET /feature-runs/templates - per set, how many features are older than
  // the PDB files
  router.get('/feature-runs/templates', ...gate, handle('Failed to look for older templates', async (req, res) => {
    const config = await libraryConfig();
    const changed = await pdbChanged();
    const rows = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_runs ORDER BY updated_at DESC'));
    const sets = [];
    for (const row of rows) {
      const summary = await standing(config, row);
      if (!summary) continue;
      const proteome = await db(conn => library.findProteome(conn, Number(row.proteome_id)));
      const times = await setTimes(config, row.set_key);
      sets.push({
        runId: Number(row.id),
        organism: proteome.organism,
        upid: proteome.upid,
        featureSet: row.set_key,
        features: times.size,
        older: [...times.values()].filter(at => at < changed.getTime()).length,
        mode: summary.mode,
        state: summary.state,
        counts: summary.counts,
        jobs: summary.jobs,
        problem: summary.problem
      });
    }
    res.json({ pdbChangedAt: changed.toISOString(), sets });
  }));

  router.post('/feature-runs/:id/redo-templates', ...gate, handle('Failed to redo the templates', async (req, res) => {
    const run = await findRun(req.params.id);
    await redoTemplates(req, run, 'started');
    res.status(201).json({ id: Number(run.id) });
  }));

  // POST /feature-runs { proteomeId, scope, sample?, templates? }
  router.post('/feature-runs', ...gate, handle('Failed to start the run', async (req, res) => {
    const wanted = wantedFrom(req.body || {});
    const info = await consider(req, wanted);
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    if (info.toDo.length === 0) throw httpError(400, 'Every one of these proteins already has its features.');
    const id = await runs.exclusive(info.key, async () => {
      let [old] = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_runs WHERE set_key = ?', [info.key]));
      if (old && await hidden(old)) {
        await forget(old.id);
        old = null;
      }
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
      const run = { id: Number(insert.insertId), status: 'running' };
      await launch(req, info, run, 'started', { isNew: true });
      return run.id;
    });
    res.status(201).json({ id });
  }));

  // POST /feature-runs/:id/resume - the missing and failed proteins only
  router.post('/feature-runs/:id/resume', ...gate, handle('Failed to resume the run', async (req, res) => {
    const run = await findRun(req.params.id);
    if (run.mode === 'templates') {
      await redoTemplates(req, run, 'resumed');
      res.json({ id: Number(run.id) });
      return;
    }
    const info = await consider(req, { proteomeId: run.proteome_id, scope: run.scope, sample: run.sample_size, templates: await dateOfSet(run.set_key) });
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    if (info.key !== run.set_key) {
      throw httpError(409, 'The feature set tag or the service\'s environment differs from what this run was made with, so resuming would fill another set. Start a new run instead.');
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
      timing: await timing(req, found),
      failed: found.failed,
      events: (await db(conn => conn.query('SELECT * FROM alphapulldown_feature_events WHERE run_id = ? ORDER BY created_at DESC, id DESC LIMIT 200', [found.run.id])))
        .map(e => ({ id: Number(e.id), at: e.created_at, by: who(e.user_id), action: e.action, detail: e.detail })),
      // newest first; the whole of it is in the download
      proteins: found.results.slice(-500).reverse().map(r => ({
        id: Number(r.id), name: r.name, length: r.length, status: r.status, seconds: r.seconds,
        jobId: slurmIds.get(Number(r.job_id)) || '',
        node: staff || owners.get(Number(r.job_id)) === Number(req.user.id) ? r.node : '',
        startedAt: r.started_at, endedAt: r.ended_at, error: r.error
      })),
      attempts: found.results.length,
      canStop: true
    });
  }));

  router.get('/feature-runs/:id/log', ...gate, handle('Failed to make the log', async (req, res) => {
    const run = await findRun(req.params.id);
    await runs.refresh(run.id);
    const events = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_events WHERE run_id = ? ORDER BY created_at, id', [run.id]));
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

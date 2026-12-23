// Precompute the features of every protein of a library proteome into the
// shared library: look before starting, start, stop, resume, follow, and the
// log. A service of the facility for everyone: the jobs run as its service
// account, built from the site's own settings, and the run records who started,
// stopped or resumed it. Only for whoever core grants the "precompute" page
// (Setup -> Preferences -> Access), any of whom may do each of those.
const express = require('express');
const path = require('path');
const files = require('../services/workspaceFiles');
const storage = require('../services/projectStorage');
const { makeHelpers, httpError } = require('../services/routeHelpers');
const { isStaff } = require('../services/roles');
const serviceSettings = require('../services/serviceSettings');
const { msaProfile } = require('../services/speedProfiles');
const { loadSamples } = require('../services/speedRecorder');
const { estimateRun } = require('../services/speedEstimator');
const { namesWithFeatures, featureTimes } = require('../services/featureFiles');
const reuse = require('../services/featureReuse');
const msaStore = require('../services/msaStore');
const msaMethods = require('../services/msaMethods');
const runMsa = require('../services/runMsa');
const dbs = require('../services/geneticDbs');
const createDbJobs = require('../services/dbJobs');
const { formatDateTime, today } = require('../services/dates');
const library = require('../services/libraryService');
const store = require('../services/libraryStore');
const paths = require('../services/libraryPaths');
const plan = require('../services/msaPlan');
const runPlan = require('../services/featureRunPlan');
const failureReason = require('../services/failureReason');
const clearedMessages = require('../services/clearedMessages');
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

  // Where a proteome's features are kept: the shared store, named by the
  // sequence databases. While those cannot be seen, its own feature set.
  async function whereOf(config, setKey, dataDir) {
    return (await msaStore.keyFor(dataDir, config.featureSetTag)) || setKey;
  }
  const siteDataDir = async () => (await db(conn => serviceSettings.load(conn, today()))).data_dir;

  // The names of `proteins` whose features are there; in the store that goes by
  // sequence, whatever the protein is called.
  async function doneIn(config, key, proteins) {
    if (!paths.STORE_KEY.test(key)) return namesWithFeatures(config.libraryDir, paths.featureSetDir(config.libraryDir, key));
    const held = await msaStore.held(config.libraryDir, key);
    return new Set(proteins.filter(p => held.has(reuse.shaOf(p.sequence))).map(p => p.name));
  }

  // name -> when the features of each of `proteins` were written
  async function setTimes(config, key, proteins) {
    if (!paths.STORE_KEY.test(key)) return featureTimes(config.libraryDir, paths.featureSetDir(config.libraryDir, key));
    const held = await msaStore.held(config.libraryDir, key);
    const times = new Map();
    for (const protein of proteins) {
      const sha = reuse.shaOf(protein.sequence);
      const found = held.has(sha) ? await msaStore.fileOf(config.libraryDir, key, sha) : null;
      if (found) times.set(protein.name, found.mtime);
    }
    return times;
  }

  // Which of `proteins` have finished features somewhere else in the library,
  // and so are copied into the set instead of being searched.
  const elsewhere = (config, targetKey, proteins, dataDir) =>
    reuse.find(config.libraryDir, { dataDir, targetKey, proteins });


  const bringing = new Set(); // run ids whose proteins are being copied over
  // how long a start waits for the copying before it answers
  const REUSE_WAIT_MS = coreApi.featureReuseWaitMs === undefined ? 15000 : coreApi.featureReuseWaitMs;

  // The proteins a run is about and which of them are done. Redoing templates:
  // every protein with features, done when its file is newer than `since`.
  async function workOf(config, run, proteome, at) {
    const entries = await entriesOf(config, proteome);
    if (run.mode !== 'templates') {
      const proteins = runPlan.chooseProteins(entries, { scope: run.scope, sample: run.sample_size });
      return { proteins, done: await doneIn(config, at, proteins) };
    }
    const all = runPlan.chooseProteins(entries, { scope: 'all' });
    const times = await setTimes(config, at, all);
    const since = new Date(run.since).getTime();
    return {
      proteins: all.filter(p => times.has(p.name)),
      done: new Set([...times].filter(([, at]) => at >= since).map(([name]) => name))
    };
  }

  // Where one run stands now.
  async function standing(config, run, { detail = false, now = false, size = true } = {}) {
    const refreshed = await runs.refresh(run.id, { now });
    const { statusError } = refreshed;
    const mode = run.mode || 'features';
    const jobs = refreshed.jobs.filter(j => (j.mode || 'features') === mode);
    const proteome = await db(conn => library.findProteome(conn, Number(run.proteome_id)));
    if (!proteome) return null;
    const at = await whereOf(config, run.set_key, await siteDataDir());
    const { proteins, done } = await workOf(config, run, proteome, at);
    const results = await runs.resultsOf(run.id);
    const liveIds = new Set(jobs.filter(runPlan.isLive).map(j => Number(j.id)));
    const retries = await runs.retriesOf(run.id);
    const { counts, failed, retrying } = runPlan.counts(proteins.map(p => p.name), done, results, liveIds, retries);
    if (runPlan.neverStarted(run, jobs, results, runs.isSending(Number(run.id)))) return null;
    const unassigned = refreshed.unassigned || [];
    const inMode = new Set(jobs.map(j => Number(j.id)));
    const attempts = (refreshed.attempts || []).filter(a => inMode.has(Number(a.job_id)));
    const copying = bringing.has(Number(run.id));
    const state = runPlan.runState(run, jobs, counts, runs.isSending(Number(run.id)), unassigned.length + (copying ? 1 : 0));
    const troubled = jobs.filter(j => j.message && ['REFUSED', 'UNKNOWN', 'FAILED', 'TIMEOUT', 'NODE_FAIL', 'OUT_OF_MEMORY'].includes(j.state));
    const summary = {
      id: Number(run.id),
      proteomeId: Number(run.proteome_id),
      upid: proteome.upid,
      release: proteome.release_name,
      featureSet: at,
      maxTemplateDate: await dateOfSet(run.set_key),
      scope: run.scope,
      sample: run.sample_size,
      mode,
      state,
      counts,
      copying: copying ? reuse.copyingInto(at) : 0,
      jobs: runPlan.jobCounts(jobs, { attempts, unassigned }),
      problem: troubled.length ? troubled[troubled.length - 1].message : (statusError || ''),
      problemCount: troubled.length,
      updatedAt: run.updated_at
    };
    if (!detail) return summary;
    const cpus = new Map(jobs.map(j => [Number(j.id), j.cpus]));
    const measured = size ? await runs.sizeOf(config.libraryDir, at, proteins.filter(p => done.has(p.name))) : { bytes: 0 };
    return { run, jobs, results, summary, failed, retrying, proteins, done, attempts, unassigned, queueScope: refreshed.queue ? refreshed.queue.scope : null, stats: { ...runPlan.stats(results, cpus), bytes: measured.bytes } };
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

  // What a protein of the shortest, a middle and the longest of the open ones
  // takes, and from how many done ones of what lengths that is taken.
  function lengthsEstimate(open, forLength) {
    const sorted = open.slice().sort((a, b) => a - b);
    const picks = [...new Set([sorted[0], sorted[Math.floor(sorted.length / 2)], sorted[sorted.length - 1]])];
    return picks.map(length => ({ length, ...forLength(length) }));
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
    const { secondsFor, forLength, ...basis } = times;
    out.estimate = { ...basis, atOnce, leftSeconds, endsAt: new Date(Date.now() + leftSeconds * 1000).toISOString(), byLength: lengthsEstimate(open, forLength) };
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
    const inStore = !!(await msaStore.keyFor(site.data_dir, config.featureSetTag));
    // In the store the date is not part of what is kept: it is only that of the
    // templates searched for new proteins.
    const chosen = templates ? { date: templates, from: 'chosen' }
      : inStore ? { date: today(), from: 'today' } : await defaultDate(config, proteome, site);
    const settings = { ...site, max_template_date: chosen.date };
    const entries = await entriesOf(config, proteome);
    const reviewedCount = entries.filter(e => e.reviewed).length;
    const proteins = runPlan.chooseProteins(entries, { scope, sample });
    const problems = plan.msaProblems(settings);
    if (proteins.length === 0) problems.push(scope === 'reviewed' ? 'This proteome has no reviewed entries.' : 'This proteome has no entries.');
    const label = setKeyFor(config, proteome, settings);
    const key = await whereOf(config, label, settings.data_dir);
    const done = await doneIn(config, key, proteins);
    const toDo = proteins.filter(p => !done.has(p.name));
    const found = await elsewhere(config, key, toDo, settings.data_dir);
    // proteins of the same sequence are searched once
    const seen = new Set();
    const search = toDo.filter(p => {
      if (found.has(p.name)) return false;
      const sha = paths.STORE_KEY.test(key) ? reuse.shaOf(p.sequence) : p.name;
      if (seen.has(sha)) return false;
      seen.add(sha);
      return true;
    });
    const run = await runOfProteome(proteome, label, inStore);
    return { config, proteome, settings, templatesFrom: chosen.from, entries, reviewedCount, proteins, problems, key, label, inStore, toDo, done, found, search, run };
  }

  // One run per proteome: with the store, whatever date or folder it was
  // started with.
  async function runOfProteome(proteome, label, inStore) {
    const [run] = await db(conn => (inStore
      ? conn.query('SELECT * FROM alphapulldown_feature_runs WHERE proteome_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1', [proteome.id])
      : conn.query('SELECT * FROM alphapulldown_feature_runs WHERE set_key = ?', [label])));
    return run || null;
  }

  const wantedFrom = source => ({
    proteomeId: Number(source.proteomeId),
    scope: source.scope === 'reviewed' ? 'reviewed' : 'all',
    sample: String(source.sample) === String(SAMPLE) ? SAMPLE : null,
    templates: String(source.templates || '')
  });

  // Every minute: what a run's queue has room for of its waiting jobs is sent
  // (coreApi.featureTopUpMs, 0 to switch off).
  const topUpEvery = coreApi.featureTopUpMs === undefined ? 60 * 1000 : coreApi.featureTopUpMs;
  if (topUpEvery > 0) {
    let topping = false;
    setInterval(() => {
      if (topping) return;
      topping = true;
      gather();
      runs.topUp()
        .catch(err => console.error('[alphapulldown] sending the waiting jobs of the feature runs failed:', err.message)).finally(() => { topping = false; });
    }, topUpEvery).unref();
  }

  // Brings everything already computed into the shared store, without
  // computing anything: the feature sets, ABCFold's local-database folders and
  // the features MSA runs left in users' projects. Jobs still to run are turned
  // to the store first, so they skip what it has. Every pass only does what the
  // ones before have not.
  let gathering = null;
  function gather() {
    if (!gathering) {
      gathering = gatherNow()
        .catch(err => console.error('[alphapulldown] bringing features into the shared store failed:', err.message))
        .finally(() => { gathering = null; });
    }
    return gathering;
  }

  async function gatherNow() {
    const config = await db(conn => library.loadConfig(conn));
    if (!config.configured) return;
    const site = await db(conn => serviceSettings.load(conn, today()));
    const kept = await msaStore.ensure(config.libraryDir, { dataDir: site.data_dir, tag: config.featureSetTag }, { service: true });
    if (!kept) return;
    await runs.retarget(config.libraryDir, kept.dir, site);
    const totals = await msaStore.absorbLibrary(config.libraryDir, kept.key, { dataDir: site.data_dir });
    const projects = await absorbProjects(config.libraryDir, kept.key);
    const added = totals.added + projects.added;
    if (added > 0) console.log(`[alphapulldown] shared store ${kept.key}: ${added} proteins brought in (${totals.duplicates + projects.duplicates} more were already there)`);
  }

  // The features MSA runs built into users' own project folders.
  async function absorbProjects(libraryDir, key) {
    const totals = { added: 0, duplicates: 0 };
    const rows = await db(conn => conn.query(
      `SELECT DISTINCT p.owner_id, p.project_number, p.storage_user_id, p.science_project_id, r.run_dir FROM alphapulldown_msa_runs r
         JOIN alphapulldown_projects p ON p.id = r.project_id WHERE r.run_dir <> ''`
    ));
    const set = await store.readJson(libraryDir, path.join(paths.featureSetDir(libraryDir, key), 'environment.json')).catch(() => null);
    const [any] = set ? [set] : (await reuse.compatible(libraryDir, { dataDir: await siteDataDir(), targetKey: key })).own.map(s => s.env);
    if (!any) return totals;
    const projects = new Map();
    for (const row of rows) {
      const id = `${row.owner_id}/${row.project_number}/${row.storage_user_id || ''}`;
      if (!projects.has(id)) projects.set(id, []);
      projects.get(id).push(row);
    }
    for (const list of projects.values()) {
      try {
        // the storage the link's files are in (the project owner's, for a member)
        const workspace = await coreApi.getUserWorkspacePathForUserId(list[0].storage_user_id || list[0].owner_id);
        if (!workspace || !workspace.active) continue;
        const project = storage.linkDir(workspace.path, list[0]);
        let same = false;
        for (const row of list) {
          const made = await files.readFile(workspace.path, path.join(project, row.run_dir, 'environment.json'), 'utf8', { maxBytes: 256 * 1024 }).then(JSON.parse).catch(() => null);
          if (made && sameSearch(made, any)) { same = true; break; }
        }
        if (!same) continue;
        const counts = await msaStore.absorbFolder(libraryDir, key, { root: workspace.path, dir: path.join(project, 'features'), own: true });
        totals.added += counts.added;
        totals.duplicates += counts.duplicates;
      } catch (err) {
        console.error('[alphapulldown] the features of a project could not be brought into the shared store:', err.message);
      }
    }
    return totals;
  }

  // Two job records made with the same AlphaFold 3 and sequence databases.
  function sameSearch(a, b) {
    const of = env => JSON.stringify([
      env.software && env.software.alphafold3,
      (env.databases || []).filter(d => reuse.isSequenceDb(d.name)).map(d => [d.name, d.bytes]).sort()
    ]);
    return of(a) === of(b);
  }

  // Copies what other sets hold into a run's set; what could not be copied is
  // searched after all. A large number goes on after the request has its
  // answer (and Resume takes up what a stopped backend left).
  async function bringOver({ run, found, libraryDir, setDir, setKey, settings, profile, user }) {
    const stopped = async () => {
      const [row] = await db(conn => conn.query('SELECT status FROM alphapulldown_feature_runs WHERE id = ?', [run.id]));
      return !row || row.status === 'stopped';
    };
    const id = Number(run.id);
    bringing.add(id);
    const work = (async () => {
      // what comes from elsewhere has its place in the store, or in the set
      const missed = paths.STORE_KEY.test(setKey)
        ? await msaStore.bring(libraryDir, setKey, found, { stopped })
        : await reuse.adopt(libraryDir, setKey, [...found.values()], { stopped });
      if (missed.length === 0 || await stopped()) return;
      await runs.prepareJobs({ run, proteins: missed, libraryDir, setDir, settings, user, ...profile });
      await runs.launch(id);
    })().catch(err => console.error(`[alphapulldown] copying features for run ${id} failed:`, err.message)).finally(() => bringing.delete(id));
    let timer;
    await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, REUSE_WAIT_MS); })]);
    clearTimeout(timer);
  }

  // GET /feature-runs - every run, for the rows of the proteome table
  router.get('/feature-runs', ...gate, handle('Failed to list the feature runs', async (req, res) => {
    const config = await libraryConfig();
    const rows = await db(conn => conn.query('SELECT * FROM alphapulldown_feature_runs ORDER BY updated_at DESC'));
    const list = [];
    for (const row of rows) {
      const summary = await standing(config, row);
      if (summary) {
        const usedMsa = await db(conn => runMsa.of(conn, 'precompute', row.id));
        list.push({ ...summary, msa: msaMethods.runRecord(usedMsa.method, usedMsa.store) });
      }
    }
    res.json({ runs: list });
  }));

  // The message lines under a run of the progress table, as the run stands now.
  const messagesOf = found => ({
    failures: failureReason.groupFailures(found.failed),
    preemption: { count: found.summary.jobs.preempted, last: found.summary.jobs.lastPreemptedAt, lostSeconds: found.summary.jobs.lostSeconds },
    problem: found.summary.problem,
    problemCount: found.summary.problemCount
  });

  // GET /feature-runs/progress - the runs going now and those of the last week,
  // for the summary at the top of the Library tab: counts, Slurm jobs, rate,
  // when each began and when it should end. Light: no disk sizes.
  router.get('/feature-runs/progress', ...gate, handle('Failed to read the progress of the runs', async (req, res) => {
    const config = await libraryConfig();
    const rows = await db(conn => conn.query(
      "SELECT * FROM alphapulldown_feature_runs WHERE status = 'running' OR updated_at >= DATE_SUB(NOW(), INTERVAL 7 DAY) ORDER BY updated_at DESC LIMIT 50"
    ));
    const list = [];
    for (const row of rows) {
      const found = await standing(config, row, { detail: true, size: false });
      if (!found) continue;
      const going = found.summary.state === 'running' || found.summary.state === 'stopping';
      const clock = await timing(req, found).catch(() => null);
      const [began] = going ? [null] : await db(conn => conn.query(
        "SELECT MIN(created_at) AS at FROM alphapulldown_feature_events WHERE run_id = ? AND action IN ('started', 'resumed')", [row.id]
      ));
      list.push({
        ...found.summary,
        startedAt: going ? (clock ? clock.startedAt : null) : (began ? began.at : null),
        endedAt: going ? null : row.updated_at,
        ratePerHour: runPlan.rateOf(found.results, Date.now(), going),
        ...clearedMessages.apply(await db(conn => clearedMessages.load(conn, row.id)), messagesOf(found)),
        estimate: clock && clock.estimate ? { endsAt: clock.estimate.endsAt, leftSeconds: clock.estimate.leftSeconds } : null
      });
    }
    res.json({ runs: list });
  }));

  router.get('/feature-runs/preview', ...gate, handle('Failed to prepare the estimate', async (req, res) => {
    const wanted = wantedFrom(req.query);
    const info = await consider(req, wanted);
    const jobs = runPlan.batches(info.search).length;
    const measured = await earlierSeconds(msaProfile(info.settings), info.search.map(p => p.length));
    const size = await runs.sizeOf(info.config.libraryDir, info.key, info.proteins.filter(p => info.done.has(p.name)).slice(0, 200));
    const free = await cpusFree(req, info.settings.msa_partition);
    res.json({
      proteomeId: Number(info.proteome.id),
      scope: wanted.scope,
      sample: wanted.sample,
      entries: info.entries.length,
      reviewed: info.reviewedCount,
      total: info.proteins.length,
      done: info.proteins.length - info.toDo.length,
      reused: info.found.size,
      toDo: info.search.length,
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
        toDo: info.search.length,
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
      await conn.query('DELETE FROM alphapulldown_feature_retries WHERE run_id = ?', [id]);
      await conn.query('DELETE FROM alphapulldown_feature_runs WHERE id = ?', [id]);
    });
  }

  // Prepares the jobs for what is not done and sends them. The answer waits for
  // the first job's: when that is turned down nothing was started, what was
  // prepared is taken back (all of a new run) and the reason is the answer.
  // templatesSince: a Date, to redo the templates of `proteins` instead.
  async function launch(req, info, run, action, { isNew = false, templatesSince = null, proteins = info.toDo, detail = '' } = {}) {
    // the MSA method is chosen when the run starts; a restart, resume or template redo goes on with the run's own (never a silent switch)
    const msaMethod = info.msaMethod || (await db(conn => runMsa.of(conn, 'precompute', run.id))).method;
    info.msaMethod = msaMethod;
    let set = await db(conn => library.ensureSet(conn, info.config, info.proteome, info.settings, req.user.id, { service: true, rowOnly: info.inStore }));
    if (info.inStore) {
      set = await msaStore.ensure(info.config.libraryDir, { dataDir: info.settings.data_dir, tag: info.config.featureSetTag }, { service: true });
    }
    const settings = templatesSince
      ? { ...info.settings, msa_mem: TEMPLATES_MEM, msa_cpus_per_task: Math.min(TEMPLATES_CPUS, info.settings.msa_cpus_per_task) }
      : info.settings;
    const profile = msaProfile(settings);
    await db(conn => runMsa.record(conn, 'precompute', run.id, { method: msaMethod, store: info.inStore ? info.key : '' }));
    const before = { mode: run.mode || 'features', since: run.since || null };
    await db(conn => conn.query(
      "UPDATE alphapulldown_feature_runs SET status = 'running', mode = ?, since = ?, updated_at = NOW() WHERE id = ?",
      [templatesSince ? 'templates' : 'features', templatesSince, run.id]
    ));
    await runs.dropWaiting(run.id);
    const found = templatesSince ? new Map() : info.found;
    const search = templatesSince ? proteins : info.search;
    let ids;
    let first;
    try {
      ids = await runs.prepareJobs({
        run, proteins: search, libraryDir: info.config.libraryDir, setDir: set.dir, settings, user: req.user, ...profile, msaMethod: info.msaMethod || 'jackhmmer',
        templatesSince: templatesSince ? templatesSince.getTime() / 1000 : null
      });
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
      : `${search.length} proteins to search, ${info.proteins.length - info.toDo.length} already done${found.size ? `, ${found.size} copied from other feature sets` : ''}`));
    if (found.size > 0) await bringOver({ run, found, libraryDir: info.config.libraryDir, setDir: set.dir, setKey: info.key, settings, profile, user: req.user });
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
    if (!info.inStore && info.key !== run.set_key) {
      throw httpError(409, 'The feature set tag or the service\'s environment differs from what this set was made with, so its templates cannot be redone.');
    }
    await runs.exclusive(info.label, async () => {
      await mustBeIdle(info.config, run);
      const since = await pdbChanged();
      const all = runPlan.chooseProteins(info.entries, { scope: 'all' });
      const times = await setTimes(info.config, info.key, all);
      const older = all.filter(p => times.has(p.name) && times.get(p.name) < since.getTime());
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
      const at = summary.featureSet;
      const times = await setTimes(config, at, runPlan.chooseProteins(await entriesOf(config, proteome), { scope: 'all' }));
      sets.push({
        runId: Number(row.id),
        organism: proteome.organism,
        upid: proteome.upid,
        featureSet: at,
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
    const msaMethod = msaMethods.usable((req.body || {}).msaMethod);
    const info = await consider(req, wanted);
    info.msaMethod = msaMethod;
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    if (info.toDo.length === 0) throw httpError(400, 'Every one of these proteins already has its features.');
    const id = await runs.exclusive(info.label, async () => {
      let old = await runOfProteome(info.proteome, info.label, info.inStore);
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
        [info.proteome.id, info.label, wanted.scope, wanted.sample, req.user.id]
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
    if (!info.inStore && info.key !== run.set_key) {
      throw httpError(409, 'The feature set tag or the service\'s environment differs from what this run was made with, so resuming would fill another set. Start a new run instead.');
    }
    if (info.toDo.length === 0) throw httpError(400, 'Nothing is left to do.');
    await runs.exclusive(info.label, async () => {
      await mustBeIdle(info.config, run);
      await launch(req, info, run, 'resumed');
    });
    res.json({ id: Number(run.id) });
  }));

  // POST /feature-runs/:id/clear-message { kind: 'failure' | 'preemption' | 'problem', reason } - hides one message line of
  // the progress table for everybody until something new happens to it. Nothing else is changed.
  router.post('/feature-runs/:id/clear-message', ...gate, handle('Failed to clear the message', async (req, res) => {
    const run = await findRun(req.params.id);
    const body = req.body || {};
    if (!clearedMessages.KINDS.includes(body.kind)) throw httpError(400, 'That message cannot be cleared.');
    const found = await standing(await libraryConfig(), run, { detail: true, size: false });
    if (found) await db(conn => clearedMessages.clear(conn, Number(run.id), Number(req.user.id), { kind: body.kind, reason: String(body.reason || '') }, messagesOf(found)));
    res.json({ success: true });
  }));

  router.post('/feature-runs/:id/stop', ...gate, handle('Failed to stop the run', async (req, res) => {
    const run = await findRun(req.params.id);
    await db(conn => conn.query("UPDATE alphapulldown_feature_runs SET status = 'stopped' WHERE id = ?", [run.id]));
    await runs.addEvent(run.id, req.user.id, 'stopped');
    const failures = await runs.cancel(Number(run.id), { all: !!(req.body && req.body.all === true) });
    await runs.refresh(run.id, { now: true });
    res.json({ success: failures.length === 0, problem: failures.length ? `Some jobs could not be cancelled: ${failures.slice(0, 3).join('; ')}` : '' });
  }));

  // Adds to each protein result the alignment sets (jackhmmer, MMseqs2) the shared store holds for it, with their dates.
  async function withSets(config, results, proteins) {
    const sequences = new Map(proteins.map(p => [p.name, p.sequence]));
    const sets = config.libraryDir ? await msaMethods.setsOfProteins(config.libraryDir, [...new Set(results.map(r => r.name))].map(name => ({ key: name, sequence: sequences.get(name) || '' }))).catch(() => new Map()) : new Map();
    return results.map(r => ({ ...r, msaSets: sets.get(r.name) || { jackhmmer: null, mmseqs2: null } }));
  }

  router.get('/feature-runs/:id', ...gate, handle('Failed to read the run', async (req, res) => {
    const config = await libraryConfig();
    const found = await standing(config, await findRun(req.params.id), { detail: true });
    if (!found) throw httpError(404, 'The proteome of this run is no longer in the library.');
    const who = await names();
    const staff = isStaff(req.user);
    const owners = new Map(found.jobs.map(j => [Number(j.id), Number(j.user_id)]));
    const slurmIds = new Map(found.jobs.map(j => [Number(j.id), j.slurm_job_id]));
    const lengths = new Map(found.proteins.map(p => [p.name, p.length]));
    const open = found.jobs.flatMap(j => JSON.parse(j.names_json || '[]')).filter(n => lengths.has(n) && !found.done.has(n)).map(n => lengths.get(n));
    const times = found.run.mode === 'templates'
      ? runPlan.expectedTimes(found.results, null, runPlan.GUESS_TEMPLATE_SECONDS)
      : runPlan.expectedTimes(found.results, open.length ? await earlierSeconds({ method: (found.jobs[0] || {}).method, hardware: (found.jobs[0] || {}).hardware }, open) : null);
    const usedMsa = await db(conn => runMsa.of(conn, 'precompute', found.run.id));
    res.json({
      ...found.summary,
      msa: msaMethods.runRecord(usedMsa.method, usedMsa.store),
      stats: found.stats,
      slurm: {
        // 'all': every job of the run in Slurm; 'own': only those this account can see
        scope: found.queueScope,
        batches: runPlan.openBatches({ jobs: found.jobs, attempts: found.attempts, done: found.done, results: found.results, lengths, forLength: times.forLength }).slice(0, 200)
          .map(b => ({ ...b, node: staff || owners.get(b.id) === Number(req.user.id) ? b.node : '' })),
        unassigned: found.unassigned.map(u => ({ jobId: u.jobId, state: u.state, partition: u.partition, node: staff ? u.node : '' })),
        basis: times.basis
      },
      timing: await timing(req, found),
      failed: found.failed.map(({ jobId, ...f }) => ({ ...f, node: staff || owners.get(jobId) === Number(req.user.id) ? f.node : '' })),
      retrying: found.retrying,
      events: (await db(conn => conn.query('SELECT * FROM alphapulldown_feature_events WHERE run_id = ? ORDER BY created_at DESC, id DESC LIMIT 200', [found.run.id])))
        .map(e => ({ id: Number(e.id), at: e.created_at, by: who(e.user_id), action: e.action, detail: e.detail })),
      // newest first; the whole of it is in the download
      proteins: (await withSets(config, found.results.slice(-500).reverse(), found.proteins)).map(r => ({
        id: Number(r.id), name: r.name, length: r.length, status: r.status, seconds: r.seconds, msaSets: r.msaSets,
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

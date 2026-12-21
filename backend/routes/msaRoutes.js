// The MSA (CPU) tab's backend: plan a run, write its scripts into the
// project's folder, submit it through the Slurm module, follow it, and copy
// its timings (anonymised) into the speed database once it ends. Every query
// is scoped to req.user.id. Everything this module needs from core comes
// through coreApi (see docs/MFF-Core_module-core-api.md); the Slurm module is
// reached only through coreApi.callModule, with the calling user's own token.
//
// There is no background process: a run's state is refreshed from Slurm, and
// its timings ingested, whenever its owner lists or opens it.
const express = require('express');
const path = require('path');
const { isInside } = require('../services/projectPaths');
const storage = require('../services/projectStorage');
const workspaceFiles = require('../services/workspaceFiles');
const { getRequestContext } = require('../services/requestContext');
const { loadSettings } = require('../services/settingsStore');
const { msaProfile } = require('../services/speedProfiles');
const { recordSamples } = require('../services/speedRecorder');
const slurm = require('../services/slurmClient');
const { linkIdsFor, placeOf, ownerClause, mustBeOwner, mayChange, tokenFor } = require('../services/staffView');
const science = require('../services/scienceProjects');
const { openOwnLink, projectAccess } = science;
const { nameLookup } = require('../services/people');
const { httpError, makeHelpers } = require('../services/routeHelpers');
const projectItems = require('../services/projectItems');
const plan = require('../services/msaPlan');
const library = require('../services/libraryService');
const libraryPaths = require('../services/libraryPaths');
const { namesWithFeatures, namesWithWorkingFeatures } = require('../services/featureFiles');
const reuse = require('../services/featureReuse');
const msaStore = require('../services/msaStore');
const msaMethods = require('../services/msaMethods');
const runMsa = require('../services/runMsa');
const serviceSettings = require('../services/serviceSettings');
const provenance = require('../services/provenance');
const failureReason = require('../services/failureReason');
const manifest = require('../../module.manifest.json');
const siteConfig = require('../services/siteConfig');
const createMsaJobs = require('../services/msaJobs');
const { batchResources } = require('../services/featureRunPlan');
const { SOURCE } = require('../services/screenSequences');

const FEATURES_DIRNAME = 'features';
const MAX_LISTED_RUNS = 50;
// A run whose job Slurm may or may not have taken: kept, never sent again.
const UNKNOWN_STATE = 'UNKNOWN';
const UNKNOWN_TEXT = 'It is not known whether Slurm queued this job. Check your Slurm jobs; delete the run only when its job is not queued or running.';
const MAX_FAILED_LISTED = 200;
const REASONS_LISTED = 40;
const LOG_TAIL_BYTES = 64 * 1024;
// The run's own files are small; a job could leave anything in their place.
const MAX_RUN_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ENVIRONMENT_BYTES = 256 * 1024;
const LOG_FILES = ['slurm.out', 'slurm.err'];

const toDate = slurm.toDate;

// '' for a file that is not there, or that must not be read (a link out of the
// workspace), so one bad file does not stop the list of runs.
async function readTextIfExists(root, file, maxBytes = MAX_RUN_FILE_BYTES) {
  try {
    return await workspaceFiles.readFile(root, file, 'utf8', { maxBytes });
  } catch (err) {
    if (err.code === 'ENOENT' || err.outsideWorkspace) return '';
    throw err;
  }
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const auth = coreApi.authenticateToken;
  // core's page check: read for a GET, write for anything else (module.manifest.json readRoutes lists the POSTs that only look)
  const page = keys => coreApi.requirePage(keys);
  const { withConn, requireProject, db } = makeHelpers(coreApi);
  // a run's jobs, one for each protein still to search
  const jobs = createMsaJobs(coreApi, db);
  // Every minute the waiting jobs of the runs that are going are sent as far as the limit of jobs in Slurm allows (coreApi.featureTopUpMs, 0 to switch off).
  const topUpEvery = coreApi.featureTopUpMs === undefined ? 60 * 1000 : coreApi.featureTopUpMs;
  if (topUpEvery > 0) {
    let topping = false;
    setInterval(() => {
      if (topping) return;
      topping = true;
      jobs.topUp().catch(err => console.error('[alphapulldown] sending the jobs of the MSA runs failed:', err.message)).finally(() => { topping = false; });
    }, topUpEvery).unref();
  }

  // Proteins computed earlier somewhere else and not yet in the shared store
  // are copied into it, so the job skips them. Anything not copied is searched.
  async function takeOver(conn, info) {
    try {
      const service = await serviceSettings.read(conn);
      if (info.settings.env_name !== service.env_name) return;
      const { libraryDir } = info.config;
      const held = await msaStore.held(libraryDir, info.store);
      const found = await reuse.find(libraryDir, {
        dataDir: info.settings.data_dir, targetKey: info.store,
        proteins: info.proteins.filter(p => !held.has(reuse.shaOf(p.sequence)))
      });
      await msaStore.bring(libraryDir, info.store, found);
    } catch (err) {
      console.error('[alphapulldown] features computed earlier could not be copied into the store:', err.message);
    }
  }

  // A run's line on its Science project's page. A failure never fails the run.
  function listRun(req, project, runId, status) {
    return projectItems.registerItem(coreApi, req, project.science.id, projectItems.describeItem(projectItems.ITEM_TYPES.msaRun, runId, { status }));
  }

  // The run named by :runId in the caller's project; administrators and
  // developers may read the runs of every user in it (write: only the owner's).
  async function requireRun(conn, req, project, { write = false } = {}) {
    const ids = await linkIdsFor(conn, req, project);
    const own = ownerClause(req);
    const rows = await conn.query(
      `SELECT * FROM alphapulldown_msa_runs WHERE id = ? AND project_id IN (${ids.map(() => '?').join(', ')})${own.sql}`,
      [req.params.runId, ...ids, ...own.params]
    );
    if (!rows[0]) throw httpError(404, 'Run not found');
    if (write) mustBeOwner(req, rows[0], 'change this run');
    return rows[0];
  }

  // Absolute folder of a run, only ever inside the user's own project folder.
  function runPath(workspace, project, run) {
    const base = storage.linkDir(workspace.path, project);
    const dir = path.join(base, run.run_dir);
    if (!isInside(path.join(base, 'msa'), dir) || dir === path.join(base, 'msa')) throw httpError(500, 'Run folder is outside the project');
    return dir;
  }

  // Every protein is kept in the shared store, its own and edited ones too:
  // it is looked up there by its sequence, and only what is missing is searched.
  // There is one store, so nothing is ever searched again.
  async function inStore(info, proteins, settings) {
    const { config } = info;
    const key = config.configured ? await msaStore.keyFor(settings.data_dir, config.featureSetTag) : '';
    if (!key) return null;
    const dir = libraryPaths.featureSetDir(config.libraryDir, key);
    proteins.forEach(p => { p.outDir = dir; });
    return { key, dir };
  }

  // Everything a run depends on, or the reasons it cannot start. Used by the
  // preview and, unchanged, by the start route so they can never disagree.
  // Nothing is created here: the feature set of a library proteome is only a
  // planned name and folder until the run really starts.
  async function evaluate(req, conn, project, { redo }) {
    // the searches run where no other job takes a running one's place (the site's precompute partitions), whatever the person's own Setup says
    let settings = { ...await loadSettings(conn, req.user.id), msa_partition: siteConfig.precomputePartition(), msa_qos: siteConfig.precomputeQos() };
    // in a project, the files go in the project owner's storage
    const workspace = await storage.workspaceForWork(coreApi, req.user, project.science, project.id ? project : null, { write: !!project.science.canWrite });
    const config = await library.loadConfig(conn);
    // the proteins of the screen (Bait and Candidates), never what an older screen left
    const rows = await conn.query(
      'SELECT name, length, sequence, proteome_id FROM alphapulldown_project_sequences WHERE project_id = ? AND source = ? ORDER BY id',
      [project.id, SOURCE]
    );
    const { proteins, conflicts } = plan.uniqueProteins(rows);

    const problems = plan.msaProblems(settings);
    if (!workspace.active) problems.push(`${storage.unavailableText(workspace, { mine: !storage.keepLinkInside(project) }).replace(/\.$/, '')}, so there is nowhere to write the run.`);
    if (proteins.length === 0) problems.push('Add sequences in the Sequences tab first.');
    if (conflicts.length > 0) {
      problems.push(`These names carry two different sequences (for example as bait and as candidate); rename one: ${conflicts.slice(0, 10).join(', ')}${conflicts.length > 10 ? ', ...' : ''}`);
    }

    // Without the store (no library folder, or the databases cannot be seen)
    // proteins of a library proteome are built into that version's feature set
    // and the others in the project.
    const kept = await inStore({ config }, proteins, settings);
    const groups = [];
    const wanted = [...new Set(proteins.map(p => p.proteomeId).filter(Boolean))];
    if (wanted.length > 0 && !config.configured) {
      problems.push('Some proteins come from a library proteome, but the shared library folder is not set (MODULE_ALPHAPULLDOWN_LIBRARY_DIR in core\'s .env).');
    } else if (wanted.length > 0) {
      const found = await conn.query(`SELECT * FROM alphapulldown_library_proteomes WHERE id IN (${wanted.map(() => '?').join(', ')})`, wanted);
      const dates = new Set();
      for (const id of wanted) {
        const proteome = found.find(r => Number(r.id) === id);
        if (!proteome) {
          problems.push('A proteome that some proteins came from is no longer in the library. Remove those proteins and add them again.');
          continue;
        }
        if (kept) {
          groups.push({
            proteome,
            set: { id: null, set_key: kept.key, tag: config.featureSetTag, format: libraryPaths.FEATURE_FORMAT, max_template_date: settings.max_template_date },
            dir: kept.dir,
            count: proteins.filter(p => p.proteomeId === id).length
          });
          continue;
        }
        // a proteome version has one shared feature set, whatever the template date in Setup
        const date = await library.existingSetDate(conn, config, proteome, settings, async name => (await namesWithFeatures(config.libraryDir, libraryPaths.featureSetDir(config.libraryDir, name))).size)
          || settings.max_template_date;
        dates.add(date);
        const key = library.setKeyOf(config, proteome, { ...settings, max_template_date: date });
        const dir = libraryPaths.featureSetDir(config.libraryDir, key);
        const members = proteins.filter(p => p.proteomeId === id);
        members.forEach(p => { p.outDir = dir; });
        groups.push({
          proteome,
          set: { id: null, set_key: key, tag: config.featureSetTag, format: libraryPaths.FEATURE_FORMAT, max_template_date: date },
          dir,
          count: members.length
        });
      }
      if (dates.size > 1) problems.push('The proteins come from feature sets made with different template dates. Use one proteome for the bait and the candidates.');
      if (dates.size === 1) settings = { ...settings, max_template_date: [...dates][0] };
    }

    let done = 0;
    let featuresDir = null;
    // for each protein, in the order of the run's input: does it already have its features?
    let has = proteins.map(() => false);
    if (workspace.active && kept) {
      featuresDir = path.join(storage.linkDir(workspace.path, storage.plannedLink(project, workspace)), FEATURES_DIRNAME);
      const held = await msaStore.held(config.libraryDir, kept.key);
      has = proteins.map(p => held.has(reuse.shaOf(p.sequence)));
    } else if (workspace.active) {
      featuresDir = path.join(storage.linkDir(workspace.path, storage.plannedLink(project, workspace)), FEATURES_DIRNAME);
      const own = await namesWithWorkingFeatures(workspace.path, featuresDir);
      const shared = new Map();
      for (const group of groups) shared.set(group.dir, await namesWithFeatures(config.libraryDir, group.dir));
      // A shared feature is never rebuilt, so "search again" only concerns the user's own proteins.
      has = proteins.map(p => (p.outDir ? shared.get(p.outDir).has(p.name) : !redo && own.has(p.name)));
    }
    done = has.filter(Boolean).length;
    const toDo = proteins.length - done;
    const localProteins = proteins.filter(p => !p.proteomeId).length;
    return { settings, workspace, config, proteins, has, groups, localProteins, problems, done, toDo, featuresDir, redo: kept ? false : redo, store: kept ? kept.key : '' };
  }

  function buildFiles(info, email, slug, origin = null) {
    return plan.buildRunFiles({
      origin,
      slug,
      settings: { ...info.settings, ...siteConfig.mambaSettings() },
      email,
      resources: plan.msaResources(info.settings, info.toDo),
      proteins: info.proteins,
      featuresDir: info.featuresDir,
      redo: info.redo
    });
  }

  async function activeRunOf(conn, projectId) {
    const rows = await conn.query('SELECT id, state FROM alphapulldown_msa_runs WHERE project_id = ? ORDER BY created_at DESC, id DESC', [projectId]);
    return rows.find(r => !plan.isTerminalState(r.state)) || null;
  }

  // The project has ONE run: the newest of the runs in its links. What the plan and the buttons work on is that run
  // as its owner has it (their link, settings, storage and Slurm account), whoever asks, when the asker is an
  // administrator or a developer; otherwise the asker's own link.
  async function theRunOf(conn, req, seen) {
    const ids = await linkIdsFor(conn, req, seen);
    const rows = await conn.query(
      `SELECT * FROM alphapulldown_msa_runs WHERE project_id IN (${ids.map(() => '?').join(', ')}) ORDER BY created_at DESC, id DESC LIMIT 1`, ids
    );
    return rows[0] || null;
  }

  async function contextOf(conn, req, seen, run) {
    if (!run || Number(run.owner_id) === Number(req.user.id) || !mayChange(req, run)) {
      return { project: seen, ownerId: req.user.id, token: req.headers.authorization };
    }
    const link = await science.linkById(conn, run.project_id);
    if (!link) throw httpError(404, 'The project this run belongs to is not there any more.');
    const access = await projectAccess(coreApi, { id: Number(run.owner_id) }, req.params.id);
    if (!access.canWrite) throw httpError(403, access.reason || 'Nothing can be started in this project.');
    return { project: { ...link, name: access.title, science: access }, ownerId: Number(run.owner_id), token: tokenFor(req, run.owner_id) };
  }

  const emailOf = async (req, ownerId) => (Number(ownerId) === Number(req.user.id)
    ? (await getRequestContext(coreApi, req)).email
    : ((await coreApi.listUsers()).find(u => Number(u.id) === Number(ownerId)) || {}).email);

  // GET /api/alphapulldown/projects/:id/msa/plan?redo=1 - what the run is, or would be
  router.get('/projects/:id/msa/plan', auth, page('alphapulldown'), withConn('Failed to prepare the MSA plan', async (req, res, conn) => {
    const seen = await requireProject(conn, req);
    const theRun = await theRunOf(conn, req, seen);
    const { project, ownerId } = await contextOf(conn, req, seen, theRun);
    const info = await evaluate(req, conn, project, { redo: !theRun && req.query.redo === '1', ownerId });
    const resources = batchResources(info.settings, 1, 0);
    const email = await emailOf(req, ownerId);
    const files = info.proteins.length > 0 && info.featuresDir
      ? buildFiles(info, email, `ap-msa-P${project.project_number}`)
      : null;
    // the script of one protein's job (the first one still to search), as the example
    const first = info.has.findIndex(have => !have);
    const example = files && first >= 0
      ? plan.buildProteinScript({
        slug: `ap-msa-P${project.project_number}-${first + 1}`,
        settings: { ...info.settings, ...siteConfig.mambaSettings() },
        resources: batchResources(info.settings, 1, info.proteins[first].length),
        index: first + 1
      })
      : null;
    res.json({
      problems: info.problems,
      proteins: info.proteins.length,
      alreadyDone: info.done,
      toDo: info.toDo,
      redo: info.redo,
      shared: !!info.store,
      method: msaProfile(info.settings).method,
      library: {
        configured: info.config.configured,
        proteins: info.proteins.length - info.localProteins,
        ownProteins: info.localProteins,
        proteomes: info.groups.map(g => ({
          upid: g.proteome.upid, organism: g.proteome.organism, release: g.proteome.release_name, subset: g.proteome.subset,
          proteins: g.count, featureSet: g.set.set_key
        }))
      },
      resources: {
        cpus: resources.cpus,
        atOnce: siteConfig.precomputeAtOnce(),
        memMB: resources.memMB,
        time: resources.time,
        partition: info.settings.msa_partition || null
      },
      scripts: example ? { 'jobs/<protein>/submit.sh (one job for each protein)': example, 'run_one.sh': files['run_one.sh'] } : null,
      activeRun: await activeRunOf(conn, project.id),
      msaMethods: msaMethods.choices(),
      msaSets: info.config && info.config.libraryDir ? await msaMethods.countsOf(info.config.libraryDir).catch(() => ({})) : {},
      // the project's one run, when it has one (its card is this plan and its progress)
      hasRun: !!theRun
    });
  }));

  // Writes the run's files and submits its job: the project's one run, made now (Run) or taken up again
  // where it left (Restart: the same row, number and folder; what is done is kept, the job skips it and the
  // counter goes on). The earlier timings are kept in the folder under another name.
  async function launchRun(req, res, conn, project, { existing = null, ownerId, token, redo }) {
    // the MSA method is chosen when the run is made; Restart goes on with the one the run has (never a silent switch)
    const method = existing ? (await runMsa.of(conn, 'msa-run', existing.id)).method : msaMethods.usable(req.body && req.body.msaMethod);
    const info = await evaluate(req, conn, project, { redo, ownerId });
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    if (info.toDo === 0) throw httpError(400, 'Every protein already has its features.');
    const active = await activeRunOf(conn, project.id);
    if (active) throw httpError(409, active.state === UNKNOWN_STATE ? UNKNOWN_TEXT : 'The run of this project is still going. Wait for it or cancel it first.');

    const email = await emailOf(req, ownerId);
    const resources = { parallel: 1 };
    const profile = msaProfile(info.settings);
    let runId;
    if (existing) {
      runId = Number(existing.id);
      await conn.query(
        'UPDATE alphapulldown_msa_runs SET total = ?, to_do = ?, parallel = ?, redo = 0, method = ?, hardware = ? WHERE id = ?',
        [info.proteins.length, info.toDo, resources.parallel, profile.method, profile.hardware, runId]
      );
    } else {
      const insert = await conn.query(
        `INSERT INTO alphapulldown_msa_runs (project_id, owner_id, run_dir, total, to_do, parallel, redo, method, hardware)
         VALUES (?, ?, '', ?, ?, ?, ?, ?, ?)`,
        [project.id, ownerId, info.proteins.length, info.toDo, resources.parallel, redo ? 1 : 0, profile.method, profile.hardware]
      );
      runId = Number(insert.insertId);
    }
    await runMsa.record(conn, 'msa-run', runId, { method, store: info.store || '' });
    const run = { run_dir: existing ? existing.run_dir : path.join('msa', `run-${runId}`) };
    const dir = runPath(info.workspace, project, run);

    try {
      // The shared folders this run builds into are made now.
      if (info.store) {
        await msaStore.ensure(info.config.libraryDir, { dataDir: info.settings.data_dir, tag: info.config.featureSetTag });
        await takeOver(conn, info);
      } else {
        for (const group of info.groups) {
          const made = await library.ensureSet(conn, info.config, group.proteome, info.settings, ownerId);
          group.set = made.row;
          group.dir = made.dir;
        }
      }
      const record = provenance.featureRunRecord({
        module: { id: manifest.id, version: manifest.version },
        settings: info.settings,
        redo,
        groups: info.groups,
        localProteins: info.localProteins,
        total: info.proteins.length,
        createdAt: new Date().toISOString(),
        msa: msaMethods.runRecord(method, info.store)
      });
      const slug = `ap-msa-P${project.project_number}`;
      const files = { ...buildFiles(info, email, slug, { method, kind: 'msa-run', runId, userId: Number(ownerId) }), 'provenance.json': `${JSON.stringify(record, null, 2)}\n` };
      // a protein is a job of its own: the run's own submit.sh is not used
      delete files['submit.sh'];
      await conn.query('UPDATE alphapulldown_msa_runs SET provenance_json = ? WHERE id = ?', [JSON.stringify(record), runId]);
      await workspaceFiles.mkdir(info.workspace.path, path.join(dir, 'logs'));
      await workspaceFiles.mkdir(info.workspace.path, path.join(dir, 'index'));
      await workspaceFiles.mkdir(info.workspace.path, info.featuresDir);
      let timings = '';
      if (existing) {
        // the proteins and their order are the input's numbers: when they changed, the earlier timings are kept under another name
        const was = await readTextIfExists(info.workspace.path, path.join(dir, 'msa_names.txt'));
        timings = await readTextIfExists(info.workspace.path, path.join(dir, 'timings.tsv'));
        if (timings && was !== files['msa_names.txt']) {
          await workspaceFiles.writeFile(info.workspace.path, path.join(dir, `timings-before-${Date.now()}.tsv`), timings, { mode: 0o644 });
          await workspaceFiles.remove(info.workspace.path, path.join(dir, 'timings.tsv'), { force: true });
          timings = '';
        }
      }
      for (const [name, content] of Object.entries(files)) {
        await workspaceFiles.writeFile(info.workspace.path, path.join(dir, name), content, { mode: name.endsWith('.sh') ? 0o755 : 0o644 });
      }
      // The proteins that already have their features count as done at once (as the search would have noted them); the others are jobs.
      const counted = new Set(plan.parseTimings(timings).filter(t => t.status === 'ok' || t.status === 'skipped').map(t => t.index));
      const now = Math.floor(Date.now() / 1000);
      const noted = info.proteins
        .map((p, i) => (info.has[i] && !counted.has(i + 1) ? `${i + 1}\t${p.length}\t0\t0\tskipped\t${now}\t${now}\tmodule\t0\n` : ''))
        .join('');
      if (noted) await workspaceFiles.writeFile(info.workspace.path, path.join(dir, 'timings.tsv'), timings + noted, { mode: 0o644 });
      const science_project_id = storage.keepLinkInside(project) ? project.science.id : null;
      const wanted = info.proteins
        .map((p, i) => ({ index: i + 1, length: p.length, protein: p }))
        .filter(item => !info.has[item.index - 1]);
      const rows = [];
      for (const item of wanted) {
        const work = path.join(dir, 'jobs', String(item.index));
        await workspaceFiles.mkdir(info.workspace.path, work);
        const script = plan.buildProteinScript({
          slug: `${slug}-${item.index}`,
          settings: { ...info.settings, ...siteConfig.mambaSettings() },
          resources: batchResources(info.settings, 1, item.length),
          index: item.index
        });
        await workspaceFiles.writeFile(info.workspace.path, path.join(work, 'submit.sh'), script, { mode: 0o755 });
        // where the claim on this sequence is, when it is built into a shared folder
        const target = (files['msa_targets.txt'] || '').split('\n')[item.index - 1];
        const stem = (files['msa_stems.txt'] || '').split('\n')[item.index - 1];
        rows.push({ index: item.index, length: item.length, workDir: work, claimFile: target && stem && target !== info.featuresDir ? path.join(target, '.locks', `${stem}.claim`) : '' });
      }
      await jobs.forget(runId);
      await jobs.add(runId, rows, { jobName: slug, scienceProjectId: science_project_id });
      await jobs.addClaims(runId, rows);
    } catch (err) {
      if (!existing) {
        await jobs.forget(runId).catch(() => {});
        await conn.query('DELETE FROM alphapulldown_msa_runs WHERE id = ?', [runId]);
        await workspaceFiles.remove(info.workspace.path, dir, { recursive: true, force: true }).catch(() => {});
      }
      // a restart that fails leaves the run as it was, so it can be restarted again
      if (existing && !err.status) console.error(`[alphapulldown] Failed to restart the run: ${err.stack || err.message}`);
      if (existing && !err.status) throw httpError(500, `The run could not be restarted: ${err.message}. Nothing was started; the run is as it was, so Restart can be tried again.`);
      throw err;
    }
    // From here on jobs may exist: the record and its folder stay. The first jobs go to Slurm now, the rest as room comes.
    await conn.query(
      "UPDATE alphapulldown_msa_runs SET run_dir = ?, slurm_job_id = NULL, state = 'PENDING', started_at = NULL, ended_at = NULL, speed_ingested_at = NULL WHERE id = ?",
      [run.run_dir, runId]
    );
    await jobs.step({ id: runId, owner_id: ownerId }, { force: true });
    const [after] = await conn.query('SELECT state FROM alphapulldown_msa_runs WHERE id = ?', [runId]);
    const itemWarning = await listRun(req, project, runId, after ? after.state : 'PENDING');
    res.status(existing ? 200 : 201).json(itemWarning ? { id: runId, itemWarning } : { id: runId });
  }

  // POST /api/alphapulldown/projects/:id/msa/runs - { redo? }: Run, the first time. The project has one run.
  router.post('/projects/:id/msa/runs', auth, page('alphapulldown'), withConn('Failed to start the MSA run', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    if (await theRunOf(conn, req, project)) throw httpError(409, 'This project already has its run. Restart it to pick up where it left.');
    await launchRun(req, res, conn, project, { ownerId: req.user.id, token: req.headers.authorization, redo: !!(req.body && req.body.redo) });
  }));

  // POST /api/alphapulldown/projects/:id/msa/runs/:runId/restart - the same run goes on where it left. The owner,
  // an administrator or a developer may ask; it is submitted as the run's owner.
  router.post('/projects/:id/msa/runs/:runId/restart', auth, page('alphapulldown'), withConn('Failed to restart the run', async (req, res, conn) => {
    const seen = await openOwnLink(coreApi, conn, req, { write: false });
    const run = await requireRun(conn, req, seen, { write: true });
    const { project, ownerId, token } = await contextOf(conn, req, seen, run);
    if (!plan.isTerminalState(run.state)) {
      // A run still going as ONE Slurm job (the way runs were made before) is changed to a job for each protein: its job
      // is ended and the run goes on from what it had done. A run that already has its jobs is never restarted while it goes.
      const oneJob = run.slurm_job_id && (await jobs.summary(run.id)).total === 0;
      if (!oneJob) throw httpError(409, run.state === 'CANCELLING' ? 'This run is still being cancelled. Restart is possible when every job has ended.' : 'This run is still going. Cancel it first.');
      const going = await slurm.getJobStatus(coreApi, token, run.slurm_job_id);
      if (going.success && ['RUNNING', 'COMPLETING', 'CONFIGURING'].includes(String(going.state || '').split(/[\s+]/)[0])) {
        throw httpError(409, 'This run is one job that is running now. A running job is not cancelled: it finishes and keeps its features. Restart is possible when it has ended.');
      }
      const ended = await slurm.cancelJob(coreApi, token, run.slurm_job_id, { pendingOnly: true });
      if (!ended.success) throw httpError(502, `The Slurm module could not end the run's job: ${ended.error}`);
      if (ended.started) throw httpError(409, 'This run is one job that is running now. A running job is not cancelled: it finishes and keeps its features. Restart is possible when it has ended.');
      // the files are written only when Slurm says the job has really ended
      let over = !!ended.alreadyFinished;
      for (let at = 0; !over && at < 20; at += 1) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        const status = await slurm.getJobStatus(coreApi, token, run.slurm_job_id);
        over = (status.success && plan.isTerminalState(String(status.state || ''))) || (!status.success && status.status === 404);
      }
      if (!over) throw httpError(409, "The run's job is still ending in Slurm. Restart again in a minute.");
      await conn.query("UPDATE alphapulldown_msa_runs SET state = 'CANCELLED', ended_at = NOW() WHERE id = ?", [run.id]);
    }
    await launchRun(req, res, conn, project, { existing: run, ownerId, token, redo: false });
  }));

  // Asks Slurm where an unfinished run is and stores the answer. A Slurm
  // module that cannot be reached leaves the stored state alone and says so.
  async function refreshRun(conn, req, run, project) {
    if (run.state === UNKNOWN_STATE && !run.slurm_job_id) return { run, statusError: UNKNOWN_TEXT };
    // a run of one job for each protein: its jobs are read and the waiting ones sent
    if (!plan.isTerminalState(run.state) && !run.slurm_job_id) {
      const state = await jobs.step(run);
      if (state) {
        const [fresh] = await conn.query('SELECT * FROM alphapulldown_msa_runs WHERE id = ?', [run.id]);
        if (fresh && fresh.state !== run.state && project.science.canWrite) await listRun(req, project, run.id, fresh.state);
        return { run: fresh || run, statusError: jobs.lastTrouble(run.id) || undefined };
      }
    }
    if (plan.isTerminalState(run.state) || !run.slurm_job_id) return { run };
    const status = await slurm.getJobStatus(coreApi, req.headers.authorization, run.slurm_job_id);
    // Slurm has no such job any more (gone from its queue and its history): the run has ended, so it is no longer shown as going and can be started again
    if (!status.success && status.status === 404) {
      const gone = { ...run, state: 'CANCELLED', ended_at: run.ended_at || new Date() };
      await conn.query('UPDATE alphapulldown_msa_runs SET state = ?, ended_at = ? WHERE id = ?', [gone.state, gone.ended_at, run.id]);
      return { run: gone };
    }
    if (!status.success) return { run, statusError: status.error || 'Slurm status unavailable' };
    const next = {
      ...run,
      // asked to cancel: it reads Cancelling until Slurm says the job has ended
      state: run.state === 'CANCELLING' && !plan.isTerminalState(String(status.state || '')) ? 'CANCELLING' : String(status.state || run.state).slice(0, 30),
      started_at: toDate(status.startedAt) || run.started_at,
      ended_at: toDate(status.endedAt) || run.ended_at
    };
    await conn.query('UPDATE alphapulldown_msa_runs SET state = ?, started_at = ?, ended_at = ? WHERE id = ?', [next.state, next.started_at, next.ended_at, run.id]);
    // Only a writer may change the project's page; a reader's refresh leaves it.
    if (next.state !== run.state && project.science.canWrite) await listRun(req, project, run.id, next.state);
    return { run: next };
  }

  // Once a run has ended, copies its timings into the speed database - once.
  // The marker is claimed first, so two requests at the same moment cannot
  // both ingest; if recording then fails the claim is released for next time.
  async function ingestIfDone(conn, run, root, dir) {
    if (!plan.isTerminalState(run.state) || run.speed_ingested_at) return 0;
    const claimed = await conn.query(
      'UPDATE alphapulldown_msa_runs SET speed_ingested_at = NOW() WHERE id = ? AND speed_ingested_at IS NULL',
      [run.id]
    );
    if (claimed.affectedRows !== 1) return 0;
    try {
      const timings = plan.parseTimings(await readTextIfExists(root, path.join(dir, 'timings.tsv')));
      return await recordSamples(conn, plan.samplesFromTimings(timings, { method: run.method, hardware: run.hardware }));
    } catch (err) {
      await conn.query('UPDATE alphapulldown_msa_runs SET speed_ingested_at = NULL WHERE id = ?', [run.id]);
      throw err;
    }
  }

  // Once the job has ended, adds what it observed about itself (software and
  // database versions, environment.json) to the run's provenance - planned
  // facts stay as they were. Done once; a run that never wrote the file keeps
  // its planned record only.
  async function attachEnvironment(conn, run, root, dir) {
    if (!plan.isTerminalState(run.state) || !run.provenance_json) return run;
    let record;
    try {
      record = JSON.parse(run.provenance_json);
    } catch (err) {
      return run;
    }
    if (record.environment) return run;
    let environment;
    try {
      environment = provenance.cleanEnvironment(JSON.parse(await readTextIfExists(root, path.join(dir, 'environment.json'), MAX_ENVIRONMENT_BYTES) || 'null'));
    } catch (err) {
      environment = null;
    }
    if (!environment) return run;
    const merged = provenance.withEnvironment(record, environment);
    const text = JSON.stringify(merged);
    await conn.query('UPDATE alphapulldown_msa_runs SET provenance_json = ? WHERE id = ?', [text, run.id]);
    await workspaceFiles.writeFile(root, path.join(dir, 'provenance.json'), `${JSON.stringify(merged, null, 2)}\n`).catch(() => {});
    return { ...run, provenance_json: text };
  }

  // Why a run that ended badly did: the end of its error log and, when asked
  // for, what Slurm says of the job. null for a run that did not fail.
  async function failureFor(run, workspace, dir, req, { withStatus = false } = {}) {
    if (!plan.isTerminalState(run.state) || !failureReason.isBad(run.state) || !workspace.active || !run.run_dir) return null;
    let log = await failureReason.tailOf(workspace.path, path.join(dir, 'slurm.err')).catch(() => '');
    if (!log.trim()) log = await failureReason.tailOf(workspace.path, path.join(dir, 'slurm.out')).catch(() => '');
    // a run of one job for each protein: what its first job that went wrong said
    if (!log.trim() && !run.slurm_job_id) {
      const bad = (await jobs.jobsOf(run.id)).find(j => plan.isTerminalState(j.state) && j.state.split(/[\s+]/)[0] !== 'COMPLETED' && j.state !== 'CANCELLED');
      if (bad) log = bad.message || await failureReason.tailOf(workspace.path, path.join(dir, 'jobs', String(bad.protein_index), 'slurm.err')).catch(() => '');
    }
    let status = null;
    if (withStatus && run.slurm_job_id) {
      const answer = await slurm.getJobStatus(coreApi, req.headers.authorization, run.slurm_job_id).catch(() => null);
      status = answer && answer.success ? answer : null;
    }
    return failureReason.describe({ state: run.state, log, status, endedAt: run.ended_at });
  }

  function parseProvenance(run) {
    try {
      return run.provenance_json ? JSON.parse(run.provenance_json) : null;
    } catch (err) {
      return null;
    }
  }

  // How many of the run's jobs wait, are in Slurm, run, are done or failed; null for a run of one job.
  async function jobSummary(run) {
    const summary = await jobs.summary(run.id);
    return summary.total > 0 ? summary : null;
  }

  function describeRun(run, timings, statusError) {
    return {
      id: Number(run.id),
      slurmJobId: run.slurm_job_id,
      oneJob: !!run.slurm_job_id,
      state: run.state,
      total: run.total,
      toDo: run.to_do,
      parallel: run.parallel,
      redo: !!run.redo,
      method: run.method,
      createdAt: run.created_at,
      startedAt: run.started_at,
      endedAt: run.ended_at,
      progress: plan.progressOf(timings),
      provenance: parseProvenance(run),
      active: !plan.isTerminalState(run.state),
      statusError: statusError || null
    };
  }

  // GET /api/alphapulldown/projects/:id/msa/runs - newest first, each brought up to date
  router.get('/projects/:id/msa/runs', auth, page('alphapulldown'), withConn('Failed to list MSA runs', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const ids = await linkIdsFor(conn, req, project);
    const own = ownerClause(req);
    const rows = await conn.query(
      `SELECT * FROM alphapulldown_msa_runs WHERE project_id IN (${ids.map(() => '?').join(', ')})${own.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      [...ids, ...own.params, MAX_LISTED_RUNS]
    );
    const name = await nameLookup(coreApi);
    const runs = [];
    let ingestedNow = 0;
    for (const row of rows) {
      // somebody else's run is shown as stored, with its files read from its owner's folder
      const place = await placeOf(coreApi, conn, req, project, row);
      const refreshed = await refreshRun(conn, place.req, row, place.project);
      const { statusError } = refreshed;
      let run = refreshed.run;
      let timings = [];
      if (place.workspace.active && run.run_dir) {
        const dir = runPath(place.workspace, place.project, run);
        if (place.mine) ingestedNow += await ingestIfDone(conn, run, place.workspace.path, dir);
        run = await attachEnvironment(conn, run, place.workspace.path, dir);
        timings = plan.parseTimings(await readTextIfExists(place.workspace.path, path.join(dir, 'timings.tsv')));
      }
      const failure = await failureFor(run, place.workspace, place.workspace.active && run.run_dir ? runPath(place.workspace, place.project, run) : '', req);
      runs.push({ ...describeRun(run, timings, statusError), msa: msaMethods.runRecord(...(m => [m.method, m.store])(await runMsa.of(conn, 'msa-run', run.id))), jobs: await jobSummary(run), failure, mine: place.mine, canChange: place.canChange, ownerName: place.mine ? '' : name(row.owner_id) });
    }
    res.json({ runs, ingestedNow });
  }));

  // GET /api/alphapulldown/projects/:id/msa/runs/:runId - one run plus the proteins that failed
  router.get('/projects/:id/msa/runs/:runId', auth, page('alphapulldown'), withConn('Failed to read the MSA run', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const found = await requireRun(conn, req, project);
    const place = await placeOf(coreApi, conn, req, project, found);
    if (!place.workspace.active) throw httpError(503, 'Workspace storage is not available for this user.');
    const workspace = place.workspace;
    const refreshed = await refreshRun(conn, place.req, found, place.project);
    const { statusError } = refreshed;
    const dir = runPath(workspace, place.project, refreshed.run);
    if (place.mine) await ingestIfDone(conn, refreshed.run, workspace.path, dir);
    const run = await attachEnvironment(conn, refreshed.run, workspace.path, dir);
    const timings = plan.parseTimings(await readTextIfExists(workspace.path, path.join(dir, 'timings.tsv')));
    const names = (await readTextIfExists(workspace.path, path.join(dir, 'msa_names.txt'))).split('\n');
    const failed = timings
      .filter(t => t.status === 'failed' || t.status === 'oom')
      .slice(0, MAX_FAILED_LISTED)
      .map(t => ({ index: t.index, name: names[t.index - 1] || '', length: t.length, status: t.status, exit: t.exit, seconds: t.seconds, reason: '' }));
    // what each of the first ones said last, from its own log
    for (const f of failed.slice(0, REASONS_LISTED)) {
      f.reason = failureReason.lastErrorLine(await failureReason.tailOf(workspace.path, path.join(dir, 'logs', `${f.index}.log`), 4096).catch(() => ''));
    }
    const failure = await failureFor(run, workspace, dir, req, { withStatus: true });
    res.json({ ...describeRun(run, timings, statusError), jobs: await jobSummary(run), failure, failed, mine: place.mine, canChange: place.canChange, ownerName: place.mine ? '' : (await nameLookup(coreApi))(found.owner_id) });
  }));

  // GET /api/alphapulldown/projects/:id/msa/runs/:runId/log?file=slurm.out|slurm.err|protein&index=N
  // The last 64 KB of one log file, as { text, truncated }.
  router.get('/projects/:id/msa/runs/:runId/log', auth, page('alphapulldown'), withConn('Failed to read the log', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const run = await requireRun(conn, req, project);
    const place = await placeOf(coreApi, conn, req, project, run);
    if (!place.workspace.active) throw httpError(503, 'Workspace storage is not available for this user.');
    const workspace = place.workspace;
    const dir = runPath(workspace, place.project, run);

    let file;
    if (LOG_FILES.includes(req.query.file)) {
      file = path.join(dir, req.query.file);
    } else if (req.query.file === 'job-out' || req.query.file === 'job-err') {
      const index = Number(req.query.index);
      if (!Number.isInteger(index) || index < 1 || index > run.total) throw httpError(400, 'index is not a protein of this run');
      file = path.join(dir, 'jobs', String(index), req.query.file === 'job-out' ? 'slurm.out' : 'slurm.err');
    } else if (req.query.file === 'protein') {
      const index = Number(req.query.index);
      if (!Number.isInteger(index) || index < 1 || index > run.total) throw httpError(400, 'index is not a protein of this run');
      file = path.join(dir, 'logs', `${index}.log`);
    } else {
      throw httpError(400, 'file must be slurm.out, slurm.err, job-out, job-err or protein');
    }

    let handle;
    try {
      handle = await workspaceFiles.openForRead(workspace.path, file);
    } catch (err) {
      if (err.code === 'ENOENT') return res.json({ text: '', truncated: false });
      throw err;
    }
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, LOG_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      res.json({ text: buffer.toString('utf8'), truncated: size > length });
    } finally {
      await handle.close();
    }
  }));

  // POST /api/alphapulldown/projects/:id/msa/runs/:runId/cancel
  router.post('/projects/:id/msa/runs/:runId/cancel', auth, page('alphapulldown'), withConn('Failed to cancel the run', async (req, res, conn) => {
    const project = await openOwnLink(coreApi, conn, req, { write: false });
    const run = await requireRun(conn, req, project, { write: true });
    if (plan.isTerminalState(run.state)) throw httpError(409, 'This run has already finished.');
    // "Cancel all including running" sends all: true; "Cancel not running" leaves every running job to finish
    const all = !!(req.body && req.body.all === true);
    if (!run.slurm_job_id) {
      if ((await jobs.summary(run.id)).total > 0) {
        if (run.state === 'CANCELLING' && !all) return res.json({ success: true });
        const failures = await jobs.cancel(run, { all });
        if (failures.length > 0) throw httpError(502, `The Slurm module could not cancel: ${failures.slice(0, 3).join('; ')}`);
        // the jobs are asked again now, so a run whose jobs have already ended shows it at once
        await jobs.step({ ...run, state: 'CANCELLING' }, { force: true });
        return res.json({ success: true });
      }
      throw httpError(409, run.state === UNKNOWN_STATE ? UNKNOWN_TEXT : 'This run was never submitted.');
    }
    // "Cancel not running": a job that is running is not cancelled, it finishes and keeps its features
    const status = all ? { success: false } : await slurm.getJobStatus(coreApi, tokenFor(req, run.owner_id), run.slurm_job_id);
    if (status.success && ['RUNNING', 'COMPLETING', 'CONFIGURING'].includes(String(status.state || '').split(/[\s+]/)[0])) {
      throw httpError(409, 'This run is one job that is running now. A running job is not cancelled: it finishes and keeps its features.');
    }
    const result = await slurm.cancelJob(coreApi, tokenFor(req, run.owner_id), run.slurm_job_id, { pendingOnly: !all });
    if (!result.success) throw httpError(502, `The Slurm module could not cancel the job: ${result.error}`);
    if (result.started) throw httpError(409, 'This run is one job that is running now. A running job is not cancelled: it finishes and keeps its features.');
    if (!result.alreadyFinished) await conn.query("UPDATE alphapulldown_msa_runs SET state = 'CANCELLING' WHERE id = ?", [run.id]);
    res.json({ success: true, alreadyFinished: !!result.alreadyFinished });
  }));

  // DELETE /api/alphapulldown/projects/:id/msa/runs/:runId - the record and
  // its folder (never the features), only once the run is over or was never submitted.
  router.delete('/projects/:id/msa/runs/:runId', auth, page('alphapulldown'), withConn('Failed to delete the run', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const run = await requireRun(conn, req, project, { write: true });
    if (!plan.isTerminalState(run.state) && (run.slurm_job_id || (await jobs.summary(run.id)).total > 0)) throw httpError(409, 'Cancel the run before deleting it.');
    const place = await placeOf(coreApi, conn, req, project, run);
    const workspace = place.workspace;
    await jobs.forget(run.id);
    await conn.query('DELETE FROM alphapulldown_msa_runs WHERE id = ?', [run.id]);
    await projectItems.removeItem(coreApi, req, project.science.id, projectItems.ITEM_TYPES.msaRun, run.id);
    let folderRemoved = false;
    if (workspace.active && run.run_dir) {
      try {
        await workspaceFiles.remove(workspace.path, runPath(workspace, place.project, run), { recursive: true, force: true });
        folderRemoved = true;
      } catch (err) {
        folderRemoved = false;
      }
    }
    res.json({ success: true, folderRemoved });
  }));

  return router;
};

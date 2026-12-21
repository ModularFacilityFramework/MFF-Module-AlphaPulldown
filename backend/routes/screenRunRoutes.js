// The AlphaPulldown step's screen: plan it (patterns, number of folds, size,
// what is missing), start it (one GPU job per batch of folds, as the user, through
// the Slurm module), follow it and read its results. Every query is scoped to
// the caller; a run's state is refreshed from Slurm and from the files its
// jobs wrote whenever the owner lists or opens it (there is no background
// process). Everything a job leaves is read through workspaceFiles.
const express = require('express');
const path = require('path');
const storage = require('../services/projectStorage');
const workspaceFiles = require('../services/workspaceFiles');
const { getRequestContext } = require('../services/requestContext');
const { loadSettings } = require('../services/settingsStore');
const slurm = require('../services/slurmClient');
const { tokenFor, seesAll } = require('../services/staffView');
const makeAccessTarget = require('../services/targetAccess');
const { nameLookup } = require('../services/people');
const { httpError, makeHelpers } = require('../services/routeHelpers');
const science = require('../services/scienceProjects');
const library = require('../services/libraryService');
const libraryPaths = require('../services/libraryPaths');
const { namesWithFeatures, namesWithWorkingFeatures, existingFolders } = require('../services/featureFiles');
const msaStore = require('../services/msaStore');
const reuse = require('../services/featureReuse');
const siteConfig = require('../services/siteConfig');
const msaMethods = require('../services/msaMethods');
const runMsa = require('../services/runMsa');
const failureReason = require('../services/failureReason');
const makeScreenInput = require('../services/screenInput');
const candidateLists = require('../services/candidateLists');
const makeScreenAccess = require('../services/screenAccess');
const msaPlan = require('../services/msaPlan');
const screenPlan = require('../services/screenPlan');
const { buildFolds } = require('../services/screenFolds');
const { readFoldResult } = require('../services/screenResults');
const { firstReason } = require('../services/screenReason');
const screenSpeed = require('../services/screenSpeed');
const screenFiles = require('../services/screenFiles');
const siteSettings = require('../services/siteSettings');
const { loadSamples, recordSamples } = require('../services/speedRecorder');
const manifest = require('../../module.manifest.json');

const SCREEN_DIRNAME = 'screen';
const DEFAULT_MAX_RESIDUES = 3500;
const MIN_MAX_RESIDUES = 500;
const MAX_MAX_RESIDUES = 8000;
const INSERT_AT_A_TIME = 300;
const MAX_FOLDS_LISTED = 5000;
const MAX_LISTED_SCREENS = 50;
const RESULTS_READ_PER_REFRESH = 150;
const MAX_MODEL_BYTES = 40 * 1024 * 1024;
const MAX_RUN_FILE_BYTES = 8 * 1024 * 1024;
const UNKNOWN_STATE = 'UNKNOWN';
const NOT_SUBMITTED = 'NOT_SUBMITTED';
const FINAL_FOLD_STATES = ['done', 'failed', 'oom', 'too_big'];
const MAX_PROBLEMS_SHOWN = 5;
const REASONS_LISTED = 40;
const REASON_TAIL_BYTES = 8 * 1024;

const toDate = slurm.toDate;

async function readTextIfExists(root, file, maxBytes = MAX_RUN_FILE_BYTES) {
  try {
    return await workspaceFiles.readFile(root, file, 'utf8', { maxBytes });
  } catch (err) {
    if (err.code === 'ENOENT' || err.outsideWorkspace) return '';
    throw err;
  }
}

// The end of a (possibly large) job file; '' when it is missing or unreadable.
async function tailText(root, file, bytes = REASON_TAIL_BYTES) {
  let handle;
  try {
    handle = await workspaceFiles.openForRead(root, file);
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } catch (err) {
    return '';
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

function parseJson(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch (err) {
    return fallback;
  }
}

function maxResiduesOf(body) {
  const asked = Number((body || {}).maxResidues);
  return Number.isInteger(asked) && asked >= MIN_MAX_RESIDUES && asked <= MAX_MAX_RESIDUES ? asked : DEFAULT_MAX_RESIDUES;
}

// The numbers the table shows for one fold row.
function compactScores(scoresJson) {
  const s = parseJson(scoresJson, null);
  if (!s) return null;
  return { ...(s.scores || {}), judge: s.judge || null, model: s.model || null };
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const guard = [coreApi.authenticateToken, coreApi.requirePage('alphapulldown')];
  const { withConn } = makeHelpers(coreApi);
  const loadScreenInput = makeScreenInput(coreApi);

  // The folds a request asks for, and what stops them running.
  async function evaluate(conn, req, body, { write }) {
    const input = await loadScreenInput(conn, req, (body || {}).listId, { write });
    const settings = await loadSettings(conn, req.user.id);
    await siteSettings.ensure(conn);
    const site = siteConfig.screenSettings();
    // in a project, the files go in the project owner's storage
    const ownLink = await science.findLink(conn, input.access.id, req.user.id);
    const workspace = await storage.workspaceForWork(coreApi, req.user, input.access, ownLink, { write: true });
    const options = screenPlan.cleanOptions((body || {}).options);
    const predictor = screenPlan.cleanPredictor((body || {}).predictor);
    const maxResidues = maxResiduesOf(body);
    const bait = input.rows.filter(r => r.role === 'bait').map(r => ({ name: r.name, length: r.length, copies: r.copies, sequence: r.sequence }));
    const candidates = input.rows.filter(r => r.role === 'candidate').map(r => ({ name: r.name, length: r.length, description: r.description, sequence: r.sequence, outside: !!r.outside }));
    const built = buildFolds({ bait, candidates, patterns: (body || {}).patterns, maxResidues });
    const problems = [...built.problems, ...screenPlan.screenProblems({ site, settings, predictor })];
    if (predictor === 'multimer' && !site.af2WeightsProblem) {
      const weights = await siteSettings.checkAf2Weights(site.af2WeightsDir);
      if (!weights.ok) problems.push(weights.problem);
    }
    if (!workspace.active) problems.push(`${storage.unavailableText(workspace, { mine: !ownLink || !storage.keepLinkInside(ownLink) }).replace(/\.$/, '')}, so there is nowhere to write the run.`);

    // Where the features of each protein are, and which are missing.
    const featureDirs = [];
    let missing = [];
    let shelf = null; // the shared store, and what this screen takes from it
    if (workspace.active && built.folds.length > 0) {
      const featuresDir = ownLink ? path.join(storage.linkDir(workspace.path, storage.plannedLink(ownLink, workspace)), 'features') : null;
      const inProteome = new Map(input.rows.map(r => [r.name, r.inProteome]));
      const used = new Set(built.folds.filter(f => !f.tooBig).flatMap(f => f.chains.map(c => c.name)));
      const key = await msaStore.keyFor(settings.data_dir, input.config.featureSetTag);
      // links of the project's own folder that point at nothing (the library moved) are made again from the store; a dead link is no feature
      if (write && key && featuresDir) {
        const wanted = input.rows.filter(r => used.has(r.name)).map(r => ({ name: r.name, sequence: r.sequence }));
        await msaStore.relinkBroken(workspace.path, featuresDir, input.config.libraryDir, { key, dataDir: settings.data_dir }, wanted).catch(() => null);
      }
      const own = featuresDir ? await namesWithWorkingFeatures(workspace.path, featuresDir) : new Set();
      if (key) {
        // by sequence, whatever a protein is called and whoever computed it
        const proteins = input.rows.filter(r => used.has(r.name)).map(r => ({ name: r.name, length: r.length, sequence: r.sequence }));
        const held = await msaStore.held(input.config.libraryDir, key);
        const absent = proteins.filter(p => !held.has(reuse.shaOf(p.sequence)));
        const found = await reuse.find(input.config.libraryDir, { dataDir: settings.data_dir, targetKey: key, proteins: absent });
        missing = absent.filter(p => !found.has(p.name) && !(!inProteome.get(p.name) && own.has(p.name))).map(p => p.name);
        shelf = { key, proteins, found };
      } else {
        const sharedDate = await library.existingSetDate(conn, input.config, input.proteome, settings, async name => (await namesWithFeatures(input.config.libraryDir, libraryPaths.featureSetDir(input.config.libraryDir, name))).size);
        const sharedDir = sharedDate ? libraryPaths.featureSetDir(input.config.libraryDir, library.setKeyOf(input.config, input.proteome, { ...settings, max_template_date: sharedDate })) : null;
        const shared = sharedDir ? await namesWithFeatures(input.config.libraryDir, sharedDir) : new Set();
        missing = [...used].filter(name => (inProteome.get(name) ? !shared.has(name) : !own.has(name)));
        if (sharedDir) featureDirs.push(sharedDir);
      }
      // only a folder that is there: AlphaPulldown stops on one that is not (what the store holds is linked into the screen's own folder)
      if (featuresDir) featureDirs.push(...await existingFolders([featuresDir]));
      if (missing.length > 0) {
        problems.push(`${missing.length} of the proteins have no features yet. Make them first with the features section above.`);
      }
    }
    if (built.folds.length > 0 && built.summary.toRun === 0) problems.push('Every fold is above the size limit, so nothing would be run.');
    return { input, settings, site, workspace, options, predictor, maxResidues, built, problems, missing, featureDirs, shelf, candidates };
  }

  function describePlan(info, samples) {
    const smallMax = info.site.gresLarge ? info.site.smallMaxResidues : 0;
    const batches = screenPlan.splitBatches(info.built.folds.filter(f => !f.tooBig), smallMax);
    return {
      problems: info.problems,
      summary: info.built.summary,
      options: info.options,
      predictor: info.predictor,
      maxResidues: info.maxResidues,
      candidates: info.candidates.length,
      missingFeatures: { count: info.missing.length, names: info.missing.slice(0, 10) },
      batches: batches.length,
      partition: info.site.partition,
      gres: info.site.gres,
      // large folds ask for the big cards only when the site says which and where the cut is
      sizeClasses: smallMax > 0 ? { smallMax, large: batches.filter(b => b.klass === 'large').reduce((n, b) => n + b.folds.length, 0), gresLarge: info.site.gresLarge } : null,
      // from the timed folds of earlier screens; { available: false } until there are enough
      estimate: screenSpeed.estimateFolds({ samples, folds: info.built.folds.filter(f => !f.tooBig), options: info.options, predictor: info.predictor, site: info.site }),
      sample: info.built.folds.slice(0, 8).map(f => ({ spec: f.spec, residues: f.residues, pattern: f.pattern, control: f.control, tooBig: f.tooBig }))
    };
  }

  // POST /targets/:tid/screens/preview { listId, patterns, options, maxResidues }
  router.post('/targets/:tid/screens/preview', ...guard, withConn('Failed to plan the screen', async (req, res, conn) => {
    res.json(describePlan(await evaluate(conn, req, req.body, { write: false }), await loadSamples(conn, 'screen')));
  }));

  const { screenOf, screenPath } = makeScreenAccess(coreApi);

  // Writes the files of each batch, sends it to Slurm and links its folds to it.
  // refuseFirst: a definite refusal of the first job (before anything was
  // sent) is an error; any other refusal leaves that batch NOT_SUBMITTED.
  // Returns whether any job was (or may have been) queued.
  async function launch(conn, req, { screenId, dir, rootPath, batches, firstSeq, settings, site, email, options, predictor, featureDirs: listed, refuseFirst, projectId }) {
    const mamba = siteConfig.mambaSettings();
    // never hand AlphaPulldown a features folder that does not exist (a screen made before this was checked lists one)
    const featureDirs = await existingFolders(listed);
    if (featureDirs.length === 0) throw httpError(409, 'None of the folders holding this screen\'s features exists any more.');
    let submittedAny = false;
    for (let b = 0; b < batches.length; b += 1) {
      const seq = firstSeq + b;
      const batchDir = path.join(dir, `batch-${seq}`);
      const files = screenPlan.buildBatchFiles({
        slug: `ap-scr-${screenId}-${seq}`,
        settings: { ...settings, ...mamba },
        site, email, options, predictor, featureDirs, folds: batches[b].folds, klass: batches[b].klass
      });
      await screenFiles.writeBatchFiles(rootPath, batchDir, files);
      const made = await conn.query('INSERT INTO alphapulldown_screen_batches (screen_id, seq, folds) VALUES (?, ?, ?)', [screenId, seq, batches[b].folds.length]);
      const batchId = Number(made.insertId);
      await conn.query(
        `UPDATE alphapulldown_screen_folds SET batch_id = ?, state = 'pending' WHERE screen_id = ? AND ord IN (${batches[b].folds.map(() => '?').join(', ')})`,
        [batchId, screenId, ...batches[b].folds.map(f => f.ord)]
      );
      const sent = await slurm.submitJob(coreApi, req.headers.authorization, { workDir: batchDir, jobName: `ap-scr-${screenId}-${seq}`, projectId });
      if (sent.success) {
        submittedAny = true;
        await conn.query('UPDATE alphapulldown_screen_batches SET slurm_job_id = ?, state = ? WHERE id = ?', [String(sent.jobId), 'PENDING', batchId]);
      } else if (sent.mayBeQueued) {
        submittedAny = true;
        await conn.query('UPDATE alphapulldown_screen_batches SET state = ? WHERE id = ?', [UNKNOWN_STATE, batchId]);
      } else if (refuseFirst && !submittedAny) {
        throw httpError(502, slurm.refusalText(sent));
      } else {
        await conn.query('UPDATE alphapulldown_screen_batches SET state = ? WHERE id = ?', [NOT_SUBMITTED, batchId]);
      }
    }
    return submittedAny;
  }

  // POST /targets/:tid/screens { listId, patterns, options, maxResidues, name }
  router.post('/targets/:tid/screens', ...guard, withConn('Failed to start the screen', async (req, res, conn) => {
    const msaMethod = msaMethods.usable((req.body || {}).msaMethod);
    const info = await evaluate(conn, req, req.body, { write: true });
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    const link = await science.linkForWork(coreApi, conn, req.user, info.input.access);
    const { email } = await getRequestContext(coreApi, req);
    const name = String((req.body || {}).name || '').trim().slice(0, 100) || `${info.input.list.name} (${new Date().toISOString().slice(0, 10)})`;
    const created = await conn.query(
      `INSERT INTO alphapulldown_screens (project_id, owner_id, target_id, list_id, name, predictor, patterns_json, options_json, max_residues)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [link.id, req.user.id, info.input.row.id, info.input.list.id, name, info.predictor, JSON.stringify(req.body.patterns), JSON.stringify(info.options), info.maxResidues]
    );
    const screenId = Number(created.insertId);
    await runMsa.recordWithStore(conn, 'screen', screenId, msaMethod, siteConfig.libraryDir());
    const screen = { id: screenId };
    const dir = screenPath(info.workspace, link, screen);
    const rootPath = info.workspace.path;
    const folds = info.built.folds.map((f, k) => ({ ...f, ord: k + 1 }));
    const runnable = folds.filter(f => !f.tooBig);
    const smallMax = info.site.gresLarge ? info.site.smallMaxResidues : 0;
    const batches = screenPlan.splitBatches(runnable, smallMax);
    let submittedAny = false;
    try {
      const descriptions = new Map(info.candidates.map(c => [c.name, c.description]));
      const outsideNames = new Set(info.candidates.filter(c => c.outside).map(c => c.name));
      for (let at = 0; at < folds.length; at += INSERT_AT_A_TIME) {
        const part = folds.slice(at, at + INSERT_AT_A_TIME);
        await conn.query(
          `INSERT INTO alphapulldown_screen_folds (screen_id, ord, pattern, candidate, control, spec, chains_json, residues, state, outside_genome)
           VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
          part.flatMap(f => [screenId, f.ord, f.pattern, f.candidate, f.control, f.spec,
            JSON.stringify(f.chains.map(c => (c.role === 'candidate' ? { ...c, description: String(descriptions.get(c.name) || '').slice(0, 200) } : c))),
            f.residues, f.tooBig ? 'too_big' : 'pending', outsideNames.has(f.candidate) ? 1 : 0])
        );
      }
      // the screen's own folder of names for what the store holds
      let { featureDirs } = info;
      if (info.shelf) {
        const { libraryDir } = info.input.config;
        await msaStore.bring(libraryDir, info.shelf.key, info.shelf.found);
        const named = path.join(dir, 'features');
        await msaStore.linkInto(rootPath, named, libraryDir, info.shelf.key, info.shelf.proteins);
        featureDirs = [named, ...featureDirs];
      }
      const record = {
        module: { id: manifest.id, version: manifest.version },
        predictor: info.predictor, options: info.options, patterns: req.body.patterns, maxResidues: info.maxResidues,
        // the list as it was when the screen was made: a later change to the list does not touch this
        list: {
          id: info.input.list.id, name: info.input.list.name, entries: info.input.list.entries,
          savedAt: info.input.list.updated_at ? new Date(info.input.list.updated_at).toISOString() : null, sha256: candidateLists.contentKey(info.input.list)
        },
        proteome: { upid: info.input.proteome.upid, release: info.input.proteome.release_name, subset: info.input.proteome.subset, sha256: info.input.proteome.sha256 },
        featureDirs: info.shelf ? [info.shelf.key] : featureDirs.map(d => path.basename(d)),
        environment: info.settings.env_name, createdAt: new Date().toISOString()
      };
      // the MSA method and the exact set (store folder) the features come from
      record.msa = msaMethods.runRecord(msaMethod, record.featureDirs.length === 1 && libraryPaths.STORE_KEY.test(record.featureDirs[0]) ? record.featureDirs[0] : '');
      await conn.query('UPDATE alphapulldown_screens SET provenance_json = ?, run_dir = ? WHERE id = ?', [JSON.stringify(record), path.join(SCREEN_DIRNAME, `screen-${screenId}`), screenId]);
      await screenFiles.writeProvenance(rootPath, dir, record);
      submittedAny = await launch(conn, req, {
        projectId: storage.keepLinkInside(link) ? link.science_project_id : null,
        screenId, dir, rootPath, batches, firstSeq: 1, settings: info.settings, site: info.site, email, options: info.options, predictor: info.predictor, featureDirs, refuseFirst: true
      });
    } catch (err) {
      if (!submittedAny) {
        await conn.query('DELETE FROM alphapulldown_screen_folds WHERE screen_id = ?', [screenId]);
        await conn.query('DELETE FROM alphapulldown_screen_batches WHERE screen_id = ?', [screenId]);
        await conn.query('DELETE FROM alphapulldown_screens WHERE id = ?', [screenId]);
        await workspaceFiles.remove(rootPath, dir, { recursive: true, force: true }).catch(() => {});
      }
      throw err;
    }
    res.status(201).json({ id: screenId, batches: batches.length });
  }));

  // Brings the stored states of a screen up to date from Slurm and from the
  // files its jobs left; reads the results of folds that have just finished.
  // What the page shows of a screen: refreshed from its files when they can be
  // reached; otherwise as last stored (the numbers and scores are in the
  // database), with a line saying why the files cannot be read now.
  async function partsFor(conn, req, screen, link, workspace) {
    if (workspace.active) return refresh(conn, req, screen, link, workspace);
    return {
      batches: await conn.query('SELECT * FROM alphapulldown_screen_batches WHERE screen_id = ? ORDER BY seq', [screen.id]),
      folds: await conn.query('SELECT id, ord, batch_id, state, seconds, residues, scores_json, chains_json FROM alphapulldown_screen_folds WHERE screen_id = ?', [screen.id]),
      statusErrors: [`${storage.unavailableText(workspace, { mine: !storage.keepLinkInside(link) }).replace(/\.$/, '')}, so this is shown as last stored.`],
      problems: []
    };
  }

  async function refresh(conn, req, screen, link, workspace) {
    const dir = screenPath(workspace, link, screen);
    const root = workspace.path;
    const batches = await conn.query('SELECT * FROM alphapulldown_screen_batches WHERE screen_id = ? ORDER BY seq', [screen.id]);
    const folds = await conn.query('SELECT id, ord, batch_id, state, seconds, residues, scores_json, chains_json FROM alphapulldown_screen_folds WHERE screen_id = ?', [screen.id]);
    const statusErrors = [];
    for (const batch of batches) {
      let current = batch;
      if (!msaPlan.isTerminalState(batch.state) && batch.slurm_job_id) {
        const status = await slurm.getJobStatus(coreApi, tokenFor(req, screen.owner_id), batch.slurm_job_id);
        if (status.success) {
          current = { ...batch, state: String(status.state || batch.state).slice(0, 30), started_at: toDate(status.startedAt) || batch.started_at, ended_at: toDate(status.endedAt) || batch.ended_at };
          await conn.query('UPDATE alphapulldown_screen_batches SET state = ?, started_at = ?, ended_at = ? WHERE id = ?', [current.state, current.started_at, current.ended_at, batch.id]);
        } else {
          statusErrors.push(status.error || 'Slurm status unavailable');
        }
      }
      const mine = folds.filter(f => Number(f.batch_id) === Number(batch.id));
      if (mine.length === 0) continue;
      const finished = msaPlan.isTerminalState(current.state);
      if (finished && mine.every(f => FINAL_FOLD_STATES.includes(f.state) || f.state === 'stopped')) continue;
      const batchDir = path.join(dir, `batch-${batch.seq}`);
      const timings = msaPlan.parseTimings(await readTextIfExists(root, path.join(batchDir, 'timings.tsv')), { keepRunning: true });
      const ords = (await readTextIfExists(root, path.join(batchDir, 'fold_ords.txt'))).split('\n');
      const byOrd = new Map(timings.map(t => [Number(ords[t.index - 1]), t]));
      for (const fold of mine) {
        const t = byOrd.get(fold.ord);
        let next = fold.state;
        let seconds = fold.seconds;
        if (t && (t.status === 'ok' || t.status === 'skipped')) { next = 'done'; if (t.status === 'ok') seconds = t.seconds; }
        else if (t && t.status === 'failed') next = 'failed';
        else if (t && t.status === 'oom') next = 'oom';
        else if (t && t.status === 'running') next = finished ? 'stopped' : 'running';
        else next = finished ? 'stopped' : 'pending';
        if (next !== fold.state || seconds !== fold.seconds) {
          await conn.query('UPDATE alphapulldown_screen_folds SET state = ?, seconds = ? WHERE id = ?', [next, seconds, fold.id]);
          fold.state = next;
          fold.seconds = seconds;
        }
      }
    }
    let read = 0;
    for (const fold of folds) {
      if (fold.state !== 'done' || fold.scores_json || read >= RESULTS_READ_PER_REFRESH) continue;
      read += 1;
      const owner = batches.find(b => Number(b.id) === Number(fold.batch_id));
      if (!owner) continue;
      const result = await readFoldResult(root, path.join(dir, `batch-${owner.seq}`, 'folds', String(fold.ord)), parseJson(fold.chains_json, []));
      fold.scores_json = JSON.stringify(result);
      await conn.query('UPDATE alphapulldown_screen_folds SET scores_json = ? WHERE id = ?', [fold.scores_json, fold.id]);
    }
    const latest = await conn.query('SELECT * FROM alphapulldown_screen_batches WHERE screen_id = ? ORDER BY seq', [screen.id]);
    await ingestSpeed(conn, screen, latest, root, dir);
    return { batches: latest, folds, statusErrors, problems: await batchProblems(root, dir, latest, folds) };
  }

  // Once every job of a screen has ended, copies the fold timings into the speed
  // database - once. The marker is claimed first so two requests at the same
  // moment cannot both record; if recording fails the claim is released.
  async function ingestSpeed(conn, screen, batches, root, dir) {
    const ended = batches.length > 0 && batches.every(b => msaPlan.isTerminalState(b.state) || b.state === NOT_SUBMITTED);
    if (!ended || screen.speed_ingested_at) return 0;
    const claimed = await conn.query('UPDATE alphapulldown_screens SET speed_ingested_at = NOW() WHERE id = ? AND speed_ingested_at IS NULL', [screen.id]);
    if (claimed.affectedRows !== 1) return 0;
    screen.speed_ingested_at = new Date();
    try {
      const options = screenPlan.cleanOptions(parseJson(screen.options_json, {}));
      const site = siteConfig.screenSettings();
      const samples = [];
      for (const batch of batches) {
        const timings = msaPlan.parseTimings(await readTextIfExists(root, path.join(dir, `batch-${batch.seq}`, 'timings.tsv')));
        samples.push(...screenSpeed.samplesFromTimings(timings, { options, predictor: screen.predictor, site }));
      }
      return await recordSamples(conn, samples);
    } catch (err) {
      await conn.query('UPDATE alphapulldown_screens SET speed_ingested_at = NULL WHERE id = ?', [screen.id]);
      screen.speed_ingested_at = null;
      throw err;
    }
  }

  // Why each finished batch that left folds failed, out of memory or stopped:
  // the last error line of the first such fold's log, else of Slurm's error file.
  async function batchProblems(root, dir, batches, folds) {
    const out = [];
    for (const batch of batches) {
      if (out.length >= MAX_PROBLEMS_SHOWN) break;
      if (!msaPlan.isTerminalState(batch.state)) continue;
      const bad = folds.filter(f => Number(f.batch_id) === Number(batch.id) && ['stopped', 'failed', 'oom'].includes(f.state));
      if (bad.length === 0) continue;
      const batchDir = path.join(dir, `batch-${batch.seq}`);
      const ords = (await readTextIfExists(root, path.join(batchDir, 'fold_ords.txt'))).split('\n');
      const index = ords.findIndex(o => Number(o) === Number(bad[0].ord)) + 1;
      const texts = [];
      if (index > 0) texts.push(await tailText(root, path.join(batchDir, 'logs', `${index}.log`)));
      texts.push(await tailText(root, path.join(batchDir, 'slurm.err')));
      const reason = firstReason(texts);
      out.push({
        batch: batch.seq,
        jobId: batch.slurm_job_id,
        state: batch.state,
        folds: bad.length,
        fold: bad[0].ord,
        endedAt: batch.ended_at,
        reason: reason || `The job ended (${batch.state}) and left no message in its logs.`
      });
    }
    return out;
  }

  // What the first folds that failed said last, from each one's own log.
  async function foldReasons(workspace, link, screen, batches, folds) {
    const out = new Map();
    if (!workspace.active) return out;
    const seqOf = new Map(batches.map(b => [Number(b.id), b.seq]));
    const ordsOf = new Map();
    const dir = screenPath(workspace, link, screen);
    for (const f of folds.filter(x => x.state === 'failed' || x.state === 'oom').slice(0, REASONS_LISTED)) {
      const seq = seqOf.get(Number(f.batch_id));
      if (!seq) continue;
      const batchDir = path.join(dir, `batch-${seq}`);
      if (!ordsOf.has(seq)) ordsOf.set(seq, (await readTextIfExists(workspace.path, path.join(batchDir, 'fold_ords.txt'))).split('\n'));
      const index = ordsOf.get(seq).findIndex(o => Number(o) === Number(f.ord)) + 1;
      if (index > 0) out.set(Number(f.ord), failureReason.lastErrorLine(await tailText(workspace.path, path.join(batchDir, 'logs', `${index}.log`), 4096)));
    }
    return out;
  }

  function countStates(folds) {
    const counts = { pending: 0, running: 0, done: 0, failed: 0, oom: 0, stopped: 0, too_big: 0 };
    folds.forEach(f => { counts[f.state] = (counts[f.state] || 0) + 1; });
    return counts;
  }

  // The time the folds still waiting or running need; null once nothing is left.
  function remainingTime(screen, parts, samples) {
    if (!samples) return null;
    const left = parts.folds.filter(f => f.state === 'pending' || f.state === 'running');
    return screenSpeed.estimateFolds({
      samples, folds: left.map(f => ({ residues: Number(f.residues) })), options: screenPlan.cleanOptions(parseJson(screen.options_json, {})), predictor: screen.predictor, site: siteConfig.screenSettings()
    });
  }

  // describeScreen, with the time left for a screen that is still going.
  async function describeWithTime(conn, screen, parts) {
    const going = parts.batches.some(b => !msaPlan.isTerminalState(b.state) && b.state !== NOT_SUBMITTED);
    return describeScreen(screen, parts, going ? await loadSamples(conn, 'screen') : null);
  }

  // describeWithTime, plus whose screen it is when it is not the caller's.
  async function describedFor(conn, req, screen, parts) {
    const out = await describeWithTime(conn, screen, parts);
    const usedMsa = await runMsa.of(conn, 'screen', screen.id);
    out.msa = msaMethods.runRecord(usedMsa.method, usedMsa.store);
    const mine = Number(screen.owner_id) === Number(req.user.id);
    // a screen that has ended sends its best folds to ABCFold, once (see modelRoutes)
    const left = out.counts.pending + out.counts.running;
    if (mine && !out.active && left === 0 && out.counts.done > 0 && typeof coreApi.afterScreenEnded === 'function') await coreApi.afterScreenEnded(conn, req, screen, out.counts.done);
    return { ...out, mine, canChange: mine || seesAll(req.user), ownerName: mine ? '' : (await nameLookup(coreApi))(screen.owner_id) };
  }

  function describeScreen(screen, parts, samples = null) {
    const active = parts.batches.some(b => !msaPlan.isTerminalState(b.state) && b.state !== NOT_SUBMITTED);
    return {
      id: Number(screen.id),
      targetId: Number(screen.target_id),
      listId: screen.list_id === null ? null : Number(screen.list_id),
      name: screen.name,
      createdAt: screen.created_at,
      predictor: screen.predictor,
      patterns: parseJson(screen.patterns_json, []),
      options: parseJson(screen.options_json, {}),
      maxResidues: screen.max_residues,
      provenance: parseJson(screen.provenance_json, null),
      counts: countStates(parts.folds),
      total: parts.folds.length,
      batches: parts.batches.map(b => ({ seq: b.seq, slurmJobId: b.slurm_job_id, state: b.state, folds: b.folds, startedAt: b.started_at, endedAt: b.ended_at })),
      active,
      remaining: active ? remainingTime(screen, parts, samples) : null,
      problems: parts.problems || [],
      statusError: parts.statusErrors[0] || null
    };
  }

  // GET /targets/:tid/screens - every screen of this bait, whoever made it,
  // newest first, each with its owner's name; for anybody who reads the bait's project
  router.get('/targets/:tid/screens', ...guard, withConn('Failed to list the screens', async (req, res, conn) => {
    const { row: bait } = await makeAccessTarget(coreApi)(conn, req);
    const rows = await conn.query('SELECT * FROM alphapulldown_screens WHERE target_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', [Number(bait.id), MAX_LISTED_SCREENS]);
    const workspaces = new Map();
    const screens = [];
    for (const row of rows) {
      const link = await science.linkById(conn, row.project_id);
      if (!link) continue;
      // the storage the screen's link keeps its files in (the project owner's, for a member)
      if (!workspaces.has(Number(link.id))) workspaces.set(Number(link.id), await storage.workspaceOfLink(coreApi, req.user, link, { write: false }));
      const workspace = workspaces.get(Number(link.id));
      // a screen is listed even when its files cannot be reached just now
      screens.push({ ...(await describedFor(conn, req, row, await partsFor(conn, req, row, link, workspace))), scienceProjectId: Number(link.science_project_id) });
    }
    res.json({ screens });
  }));

  // GET /screens/:sid - one screen
  router.get('/screens/:sid', ...guard, withConn('Failed to read the screen', async (req, res, conn) => {
    const { screen, link } = await screenOf(conn, req);
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: false });
    res.json(await describedFor(conn, req, screen, await partsFor(conn, req, screen, link, workspace)));
  }));

  // GET /screens/:sid/folds - every fold with its state and numbers
  router.get('/screens/:sid/folds', ...guard, withConn('Failed to read the folds', async (req, res, conn) => {
    const { screen, link } = await screenOf(conn, req);
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: false });
    const parts = await partsFor(conn, req, screen, link, workspace);
    const rows = await conn.query('SELECT * FROM alphapulldown_screen_folds WHERE screen_id = ? ORDER BY ord LIMIT ?', [screen.id, MAX_FOLDS_LISTED]);
    const reasons = await foldReasons(workspace, link, screen, parts.batches, rows);
    res.json({
      screen: await describedFor(conn, req, screen, parts),
      truncated: parts.folds.length > MAX_FOLDS_LISTED,
      folds: rows.map(r => {
        const chains = parseJson(r.chains_json, []);
        const cand = chains.find(c => c.role === 'candidate');
        return {
          ord: r.ord, pattern: r.pattern, candidate: r.candidate, candidateDescription: cand ? cand.description || '' : '',
          control: r.control, spec: r.spec, residues: r.residues, state: r.state, seconds: r.seconds,
          outsideGenome: !!r.outside_genome, scores: compactScores(r.scores_json), reason: reasons.get(Number(r.ord)) || ''
        };
      })
    });
  }));

  // GET /screens/:sid/folds/:ord/model - the model file of one finished fold
  router.get('/screens/:sid/folds/:ord/model', ...guard, withConn('Failed to read the model', async (req, res, conn) => {
    const { screen, link } = await screenOf(conn, req);
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: false });
    if (!workspace.active) throw httpError(503, storage.unavailableText(workspace, { mine: !storage.keepLinkInside(link) }));
    const [fold] = await conn.query('SELECT batch_id, ord, scores_json FROM alphapulldown_screen_folds WHERE screen_id = ? AND ord = ?', [screen.id, Number(req.params.ord)]);
    const model = fold ? String((parseJson(fold.scores_json, {}) || {}).model || '') : '';
    const [batch] = fold ? await conn.query('SELECT seq FROM alphapulldown_screen_batches WHERE id = ?', [fold.batch_id]) : [];
    if (!model || !batch) throw httpError(404, 'This result has no model.');
    const folder = path.join(screenPath(workspace, link, screen), `batch-${batch.seq}`, 'folds', String(fold.ord));
    const file = path.join(folder, model);
    if (!file.startsWith(folder + path.sep)) throw httpError(404, 'This result has no model.');
    let text;
    try {
      text = await workspaceFiles.readFile(workspace.path, file, undefined, { maxBytes: MAX_MODEL_BYTES });
    } catch (err) {
      if (err.code === 'ENOENT' || err.outsideWorkspace) throw httpError(404, 'This result has no model.');
      throw err;
    }
    res.type('text/plain').send(text);
  }));

  // Before folds are run again: the links of their proteins that point at nothing (the library moved since the screen was made) are made again from the shared store, in the folders the screen reads its features from.
  async function relinkForFolds(conn, rootPath, featureDirs, settings, rows) {
    try {
      const config = await library.loadConfig(conn);
      const key = config.configured ? await msaStore.keyFor(settings.data_dir, config.featureSetTag) : '';
      if (!key) return;
      const proteins = new Map();
      for (const row of rows) {
        for (const chain of parseJson(row.chains_json, [])) if (chain && chain.name && chain.sequence) proteins.set(chain.name, { name: chain.name, sequence: chain.sequence });
      }
      for (const dir of featureDirs) {
        const inside = await workspaceFiles.readdir(rootPath, dir).then(() => true, () => false);
        if (inside) await msaStore.relinkBroken(rootPath, dir, config.libraryDir, { key, dataDir: settings.data_dir }, [...proteins.values()]);
      }
    } catch (err) {
      console.warn(`Could not link the features again before running the folds: ${err.message}`);
    }
  }

  // POST /screens/:sid/resume - folds that were stopped (a job ran out of time
  // or was cancelled) or whose job was never sent are put into new jobs. Folds
  // that are whole are never made again. { failed: true } also takes the folds
  // that failed (the user's "run the failed folds again").
  router.post('/screens/:sid/resume', ...guard, withConn('Failed to resume the screen', async (req, res, conn) => {
    const { screen, link } = await screenOf(conn, req, { write: true });
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: true });
    if (!workspace.active) throw httpError(503, storage.unavailableText(workspace, { mine: !storage.keepLinkInside(link) }));
    const parts = await refresh(conn, req, screen, link, workspace);
    if (parts.batches.some(b => !msaPlan.isTerminalState(b.state) && b.state !== NOT_SUBMITTED)) throw httpError(409, 'This screen is still going.');
    const notSent = new Set(parts.batches.filter(b => b.state === NOT_SUBMITTED).map(b => Number(b.id)));
    const again = !!(req.body && req.body.failed);
    const left = parts.folds.filter(f => f.state === 'stopped' || (again && f.state === 'failed') || (f.state === 'pending' && notSent.has(Number(f.batch_id))));
    if (left.length === 0) throw httpError(409, again ? 'Nothing is left to run again.' : 'Nothing is left to resume: every fold is done or failed.');
    const settings = await loadSettings(conn, req.user.id);
    await siteSettings.ensure(conn);
    const site = siteConfig.screenSettings();
    const resumePredictor = screenPlan.cleanPredictor(screen.predictor);
    const problems = screenPlan.screenProblems({ site, settings, predictor: resumePredictor });
    if (resumePredictor === 'multimer' && problems.length === 0) {
      const weights = await siteSettings.checkAf2Weights(site.af2WeightsDir);
      if (!weights.ok) problems.push(weights.problem);
    }
    if (problems.length > 0) throw httpError(400, problems[0]);
    const dir = screenPath(workspace, link, screen);
    const featureDirs = (await readTextIfExists(workspace.path, path.join(dir, 'batch-1', 'feature_dirs.txt'))).split('\n').filter(Boolean);
    if (featureDirs.length === 0) throw httpError(409, 'The folders of this screen\'s features are not known any more.');
    const rows = await conn.query(`SELECT ord, spec, residues, chains_json FROM alphapulldown_screen_folds WHERE screen_id = ? AND ord IN (${left.map(() => '?').join(', ')}) ORDER BY ord`, [screen.id, ...left.map(f => f.ord)]);
    await relinkForFolds(conn, workspace.path, featureDirs, settings, rows);
    const smallMax = site.gresLarge ? site.smallMaxResidues : 0;
    const batches = screenPlan.splitBatches(rows, smallMax);
    const firstSeq = Math.max(0, ...parts.batches.map(b => b.seq)) + 1;
    const { email } = await getRequestContext(coreApi, req);
    await launch(conn, req, {
      projectId: storage.keepLinkInside(link) ? link.science_project_id : null,
      screenId: screen.id, dir, rootPath: workspace.path, batches, firstSeq, settings, site, email,
      options: screenPlan.cleanOptions(parseJson(screen.options_json, {})), predictor: screenPlan.cleanPredictor(screen.predictor), featureDirs, refuseFirst: false
    });
    res.json({ success: true, folds: rows.length, batches: batches.length });
  }));

  // POST /screens/:sid/cancel - stops every batch that is still going: "Cancel not running" (the default) cancels only the batches
  // Slurm still has pending, a running batch finishes; { all: true } ("Cancel all including running") cancels running ones too
  router.post('/screens/:sid/cancel', ...guard, withConn('Failed to cancel the screen', async (req, res, conn) => {
    const { screen } = await screenOf(conn, req, { write: true });
    const batches = await conn.query('SELECT * FROM alphapulldown_screen_batches WHERE screen_id = ? ORDER BY seq', [screen.id]);
    const all = !!(req.body && req.body.all === true);
    let cancelled = 0;
    let running = 0;
    for (const batch of batches) {
      if (msaPlan.isTerminalState(batch.state) || !batch.slurm_job_id) continue;
      const result = await slurm.cancelJob(coreApi, req.headers.authorization, batch.slurm_job_id, { pendingOnly: !all });
      if (!result.success) throw httpError(502, `The Slurm module could not cancel a job: ${result.error}`);
      if (result.started) { running += 1; continue; }
      cancelled += 1;
    }
    res.json({ success: true, cancelled, stillRunning: running });
  }));

  // DELETE /screens/:sid - the record and its folder, once nothing is running
  router.delete('/screens/:sid', ...guard, withConn('Failed to delete the screen', async (req, res, conn) => {
    const { screen, link } = await screenOf(conn, req, { write: true });
    const batches = await conn.query('SELECT * FROM alphapulldown_screen_batches WHERE screen_id = ?', [screen.id]);
    if (batches.some(b => b.slurm_job_id && !msaPlan.isTerminalState(b.state))) throw httpError(409, 'Cancel the screen before deleting it.');
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: true });
    await conn.query('DELETE FROM alphapulldown_screen_folds WHERE screen_id = ?', [screen.id]);
    await conn.query('DELETE FROM alphapulldown_screen_batches WHERE screen_id = ?', [screen.id]);
    await conn.query('DELETE FROM alphapulldown_screens WHERE id = ?', [screen.id]);
    let folderRemoved = false;
    if (workspace.active) {
      try {
        await workspaceFiles.remove(workspace.path, screenPath(workspace, link, screen), { recursive: true, force: true });
        folderRemoved = true;
      } catch (err) {
        folderRemoved = false;
      }
    }
    res.json({ success: true, folderRemoved });
  }));

  return router;
};

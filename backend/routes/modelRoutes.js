// Step 4: from the folds of a screen to ABCFold. The shortlist (a rule plus
// hand changes, saved with the screen) and the modelling run (one ABCFold job
// per shortlisted fold, running the chosen engines). The ABCFold module keeps
// its own queue, so every job is created at once (a few per request, the rest
// when the page next asks); this module only follows them and reads their
// scores. Every query is scoped to the caller; there is no background process.
const express = require('express');
const fs = require('fs').promises;
const path = require('path');
const workspaceFiles = require('../services/workspaceFiles');
const abcfold = require('../services/abcfoldClient');
const failureReason = require('../services/failureReason');
const slurm = require('../services/slurmClient');
const { httpError, makeHelpers } = require('../services/routeHelpers');
const makeScreenAccess = require('../services/screenAccess');
const shortlist = require('../services/screenShortlist');
const model = require('../services/modelPlan');
const siteConfig = require('../services/siteConfig');
const { mayRead, mustBeOwner, seesAll } = require('../services/staffView');
const storage = require('../services/projectStorage');
const { nameLookup } = require('../services/people');
const { buildSummary } = require('../services/summaryRows');
const detail = require('../services/modelDetail');
const best = require('../services/bestPick');
const { screenMethods } = require('../services/screenMethods');
const provenance = require('../services/provenance');
const msaMethods = require('../services/msaMethods');
const runMsa = require('../services/runMsa');
const libraryStore = require('../services/libraryStore');
const libraryPaths = require('../services/libraryPaths');
const manifest = require('../../module.manifest.json');

const MAX_FOLDS_READ = 5000;
const SUBMITS_PER_SYNC = 8;
const STATUS_PER_SYNC = 20;
const SYNC_BUDGET_MS = 40000;
const MAX_SUBMIT_ATTEMPTS = 3;
const STALE_CLAIM_MINUTES = 5;
const UNKNOWN_SUBMISSION = 'It is not known whether the ABCFold module took this job. Look in its Results before sending it again.';

const parseJson = (text, fallback) => {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch (err) {
    return fallback;
  }
};
const { toDate } = require('../services/slurmClient');
const wholeList = value => (Array.isArray(value) ? value.filter(Number.isInteger).slice(0, 5000) : []);

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const guard = [coreApi.authenticateToken, coreApi.requirePage('modelling')];
  const screenGuard = [coreApi.authenticateToken, coreApi.requirePage('alphapulldown')];
  const summaryGuard = [coreApi.authenticateToken, coreApi.requirePage('summary')];
  const { withConn } = makeHelpers(coreApi);
  const { screenOf, screenPath } = makeScreenAccess(coreApi);
  const syncing = new Set();

  async function foldRows(conn, screenId) {
    const rows = await conn.query('SELECT * FROM alphapulldown_screen_folds WHERE screen_id = ? ORDER BY ord LIMIT ?', [screenId, MAX_FOLDS_READ]);
    return rows.map(r => {
      const stored = parseJson(r.scores_json, null);
      return {
        ord: r.ord, candidate: r.candidate, control: r.control, state: r.state, spec: r.spec, pattern: r.pattern, residues: r.residues,
        outsideGenome: !!r.outside_genome,
        candidateDescription: (parseJson(r.chains_json, []).find(c => c.role === 'candidate') || {}).description || '',
        chains: parseJson(r.chains_json, []),
        scores: stored ? { ...(stored.scores || {}), judge: stored.judge || null } : null
      };
    });
  }

  async function savedShortlist(conn, screen) {
    const rows = await conn.query('SELECT * FROM alphapulldown_shortlists WHERE screen_id = ?', [screen.id]);
    return rows[0] || null;
  }

  // GET /screens/:sid/shortlist - the rule, hand changes and members, and how every finished fold stands under the rule
  router.get('/screens/:sid/shortlist', ...guard, withConn('Failed to read the shortlist', async (req, res, conn) => {
    const { screen } = await screenOf(conn, req);
    const folds = await foldRows(conn, screen.id);
    const saved = await savedShortlist(conn, screen);
    const { rule } = shortlist.cleanRule(saved ? parseJson(saved.rule_json, {}) : {});
    const added = saved ? parseJson(saved.added_json, []) : [];
    const removed = saved ? parseJson(saved.removed_json, []) : [];
    const ranking = shortlist.rankFolds(folds, rule);
    res.json({
      saved: !!saved,
      rule, added, removed,
      members: saved ? parseJson(saved.members_json, []) : shortlist.membersOf(folds, rule),
      ranking: ranking.map(r => ({ ord: r.ord, candidate: r.candidate, criteria: r.criteria, composite: r.composite, passes: r.passes, why: r.why, rank: r.rank }))
    });
  }));

  // PUT /screens/:sid/shortlist { rule, added, removed } - saves the choice
  router.put('/screens/:sid/shortlist', ...guard, withConn('Failed to save the shortlist', async (req, res, conn) => {
    const { screen } = await screenOf(conn, req, { write: true });
    const body = req.body || {};
    const { rule, problems } = shortlist.cleanRule(body.rule || {});
    if (problems.length > 0) throw httpError(400, problems[0]);
    const added = wholeList(body.added);
    const removed = wholeList(body.removed);
    const members = shortlist.membersOf(await foldRows(conn, screen.id), rule, { added, removed });
    await conn.query(
      `INSERT INTO alphapulldown_shortlists (screen_id, owner_id, rule_json, added_json, removed_json, members_json)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE rule_json = VALUES(rule_json), added_json = VALUES(added_json), removed_json = VALUES(removed_json), members_json = VALUES(members_json)`,
      [screen.id, req.user.id, JSON.stringify(rule), JSON.stringify(added), JSON.stringify(removed), JSON.stringify(members)]
    );
    res.json({ saved: true, rule, added, removed, members });
  }));

  // Where each protein's stored features are (a .json.xz in one of the folders
  // the screen used). A name may be a link to the shared store: the file is
  // given, when it is in the library or in the caller's workspace.
  async function featuresFinder(dirs, roots) {
    const cache = new Map();
    return async name => {
      if (cache.has(name)) return cache.get(name);
      let found = null;
      for (const dir of dirs) {
        const file = path.join(dir, `${name}_af3_input.json.xz`);
        try {
          const real = await fs.realpath(file);
          const inside = (await Promise.all(roots.filter(Boolean).map(root => fs.realpath(root).catch(() => null))))
            .some(root => root && real.startsWith(root + path.sep));
          if (inside && (await fs.stat(real)).isFile()) { found = real; break; }
        } catch (err) {
          // not there
        }
      }
      cache.set(name, found);
      return found;
    };
  }

  async function sequencesFor(conn, link, folds) {
    // screens made before the sequences were kept in the folds: from the project's proteins
    const need = new Set(folds.flatMap(f => f.chains.filter(c => !c.sequence).map(c => c.name)));
    if (need.size === 0) return new Map();
    const rows = await conn.query(`SELECT name, sequence FROM alphapulldown_project_sequences WHERE project_id = ? AND name IN (${[...need].map(() => '?').join(', ')})`, [link.id, ...need]);
    return new Map(rows.map(r => [r.name, r.sequence]));
  }

  // ords: the folds asked for by hand (or the best ones); without it, the screen's shortlist
  async function prepare(conn, req, body, { write, ords = null }) {
    const found = await screenOf(conn, req, { write });
    const workspace = await storage.workspaceOfLink(coreApi, req.user, found.link, { write });
    if (!workspace.active) throw httpError(503, storage.unavailableText(workspace, { mine: !storage.keepLinkInside(found.link) }));
    const saved = await savedShortlist(conn, found.screen);
    const everyFold = await foldRows(conn, found.screen.id);
    // a shortlist nobody has changed is the default rule's
    const finished = new Set(everyFold.filter(f => f.state === 'done' && f.scores).map(f => f.ord));
    const members = ords
      ? [...new Set(ords)].filter(ord => finished.has(ord))
      : (saved ? parseJson(saved.members_json, []) : shortlist.membersOf(everyFold, shortlist.DEFAULT_RULE));
    const options = model.cleanOptions(body || {});
    const folds = everyFold.filter(f => members.includes(f.ord));
    const dir = screenPath(workspace, found.link, found.screen);
    const dirsText = await workspaceFiles.readFile(workspace.path, path.join(dir, 'batch-1', 'feature_dirs.txt'), 'utf8', { maxBytes: 64 * 1024 }).catch(() => '');
    const dirs = dirsText.split('\n').filter(Boolean);
    const sequences = await sequencesFor(conn, found.link, folds);
    const problems = model.problemsOf(options, members, { chosen: !!ords });
    const withSequences = folds.map(f => ({ ...f, chains: f.chains.map(c => ({ ...c, sequence: c.sequence || sequences.get(c.name) || '' })) }));
    if (withSequences.some(f => f.chains.some(c => !c.sequence))) problems.push('A protein of the folds is no longer in the project, so its sequence cannot be sent. Run the screen again.');
    return { ...found, workspace, options, folds: withSequences, members, dirs, problems, saved: !!saved, everyFold };
  }

  // POST /screens/:sid/models/preview { engines, seeds, templates }
  router.post('/screens/:sid/models/preview', ...guard, withConn('Failed to plan the modelling', async (req, res, conn) => {
    const info = await prepare(conn, req, req.body, { write: false, ords: chosenOrds(req.body) });
    const find = await featuresFinder(info.dirs, [siteConfig.libraryDir(), info.workspace.path]);
    const proteins = [...new Set(info.folds.flatMap(f => f.chains.map(c => c.name)))];
    let withFeatures = 0;
    for (const name of proteins) if (await find(name)) withFeatures += 1;
    res.json({
      problems: info.problems,
      folds: info.folds.length,
      engines: info.options.engines,
      seeds: info.options.seeds,
      templatesSent: model.effectiveTemplates(info.options),
      proteins: proteins.length,
      proteinsWithFeatures: withFeatures,
      // ABCFold runs a few of a person's jobs at a time and holds the rest
      note: 'The ABCFold module runs a few of your jobs at a time and queues the others.'
    });
  }));

  // fold numbers asked for in a body, or null for the screen's shortlist
  const chosenOrds = body => (body && Array.isArray(body.folds) ? wholeList(body.folds) : null);

  // One modelling run for the folds `info` holds, sent to ABCFold at once as far as it will take them.
  // source: 'shortlist', 'hand', 'best' or 'auto-best' (told on the page); extra is kept with the run.
  // { method, label, store } of the set the run's features come from, for the run's stored record
  async function msaRecordOf(method) {
    const stores = siteConfig.libraryDir() ? await msaMethods.storesOf(siteConfig.libraryDir()).catch(() => ({})) : {};
    return msaMethods.runRecord(method, stores[method] || '');
  }

  async function createRun(conn, req, info, { name, source, extra = {}, msaMethod = msaMethods.DEFAULT_METHOD }) {
    const created = await conn.query(
      'INSERT INTO alphapulldown_model_runs (screen_id, owner_id, name, engines_json, options_json) VALUES (?, ?, ?, ?, ?)',
      [info.screen.id, req.user.id, name, JSON.stringify(info.options.engines), JSON.stringify({ seeds: info.options.seeds, templates: info.options.templates, source, msa: await msaRecordOf(msaMethod), ...extra })]
    );
    const runId = Number(created.insertId);
    await runMsa.recordWithStore(conn, 'model', runId, msaMethod, siteConfig.libraryDir());
    await conn.query(
      `INSERT INTO alphapulldown_model_jobs (run_id, fold_ord) VALUES ${info.folds.map(() => '(?, ?)').join(', ')}`,
      info.folds.flatMap(f => [runId, f.ord])
    );
    const run = (await conn.query('SELECT * FROM alphapulldown_model_runs WHERE id = ?', [runId]))[0];
    await sync(conn, req, run, info.screen, info.link, info.access, info.workspace);
    return runId;
  }

  // POST /screens/:sid/models { engines, seeds, templates, name, folds? } - folds: the fold numbers
  // chosen by hand (any finished folds); without them, the screen's shortlist
  router.post('/screens/:sid/models', ...guard, withConn('Failed to start the modelling', async (req, res, conn) => {
    const ords = chosenOrds(req.body);
    const msaMethod = msaMethods.usable((req.body || {}).msaMethod);
    const info = await prepare(conn, req, req.body, { write: true, ords });
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    const label = ords ? 'chosen' : 'shortlist';
    const name = String((req.body || {}).name || '').trim().slice(0, 100) || `${info.screen.name} (${label})`;
    res.status(201).json({ id: await createRun(conn, req, info, { name, source: ords ? 'hand' : 'shortlist', msaMethod }) });
  }));

  // What the best folds of the screen are, and the runs made from them already
  async function bestState(conn, screen) {
    const folds = await foldRows(conn, screen.id);
    const picks = best.pickBest(folds);
    const runs = (await conn.query('SELECT id, name, options_json, created_at FROM alphapulldown_model_runs WHERE screen_id = ? ORDER BY id', [screen.id]))
      .map(r => ({ id: Number(r.id), name: r.name, createdAt: r.created_at, source: parseJson(r.options_json, {}).source || 'shortlist' }))
      .filter(r => r.source === 'best' || r.source === 'auto-best');
    return { folds, picks, runs };
  }

  // GET /screens/:sid/best - which folds go as the best, with the score and place of each, and what was sent
  router.get('/screens/:sid/best', ...screenGuard, withConn('Failed to read the best folds', async (req, res, conn) => {
    const { screen } = await screenOf(conn, req);
    const state = await bestState(conn, screen);
    res.json({ rule: { min: best.MIN_INTERFACE_IPTM, top: best.TOP, text: best.ruleText() }, picks: state.picks, runs: state.runs });
  }));

  // POST /screens/:sid/best - sends the best folds to ABCFold now (again, when asked again)
  router.post('/screens/:sid/best', ...guard, withConn('Failed to send the best folds', async (req, res, conn) => {
    const { screen } = await screenOf(conn, req, { write: true });
    const state = await bestState(conn, screen);
    if (state.picks.length === 0) throw httpError(400, `No finished fold has an ${best.ruleText().split(',')[0]}.`);
    const info = await prepare(conn, req, best.BEST_OPTIONS, { write: true, ords: state.picks.map(p => p.ord) });
    if (info.problems.length > 0) throw httpError(400, info.problems[0]);
    const id = await createRun(conn, req, info, { name: `${screen.name} (best)`.slice(0, 100), source: 'best' });
    res.status(201).json({ id, sent: state.picks.length });
  }));

  // Called when a screen has ended (by the screen routes, in the owner's own request): sends its best
  // folds once. The screen has a run of source 'auto-best' or 'best' from then on, and a person may send again.
  const autoSending = new Set();
  // screens looked at with nothing to send, by how many folds had finished: not read again until that changes
  const nothingToSend = new Map();
  async function sendBestOnce(conn, req, screen, doneCount) {
    if (autoSending.has(screen.id) || Number(screen.owner_id) !== Number(req.user.id) || nothingToSend.get(screen.id) === doneCount) return null;
    autoSending.add(screen.id);
    try {
      const sent = await conn.query("SELECT id FROM alphapulldown_model_runs WHERE screen_id = ? AND (options_json LIKE '%\"source\":\"best\"%' OR options_json LIKE '%\"source\":\"auto-best\"%') LIMIT 1", [screen.id]);
      if (sent.length > 0) { nothingToSend.set(screen.id, doneCount); return null; }
      const state = await bestState(conn, screen);
      // every finished fold's numbers are read first; until then the next request tries again
      if (state.folds.some(f => f.state === 'done' && !f.scores)) return null;
      if (state.picks.length === 0) { nothingToSend.set(screen.id, doneCount); return null; }
      req.params.sid = String(screen.id);
      const info = await prepare(conn, req, best.BEST_OPTIONS, { write: true, ords: state.picks.map(p => p.ord) });
      if (info.problems.length > 0) return null;
      return await createRun(conn, req, info, { name: `${screen.name} (best)`.slice(0, 100), source: 'auto-best' });
    } catch (err) {
      console.warn('[alphapulldown] the best folds of a screen were not sent automatically:', err.message);
      return null;
    } finally {
      autoSending.delete(screen.id);
    }
  }
  if (coreApi.afterScreenEnded === undefined) coreApi.afterScreenEnded = sendBestOnce;

  // The run named by :rid and its screen: anybody's in a project the caller
  // reads (only its owner changes it).
  async function runOf(conn, req, { write = false } = {}) {
    const rows = await conn.query('SELECT * FROM alphapulldown_model_runs WHERE id = ?', [Number(req.params.rid)]);
    if (!rows[0] || !mayRead(req, rows[0])) throw httpError(404, 'Run not found');
    if (write) mustBeOwner(req, rows[0], 'change this run');
    req.params.sid = String(rows[0].screen_id);
    return { run: rows[0], ...(await screenOf(conn, req)) };
  }

  // Sends the jobs not yet sent, a few at a time; stops at the first failure so
  // a missing module is one error, not many. A job that may have been taken is
  // closed at once and never sent again.
  async function submitQueued(conn, req, run, screen, link, access, workspace, deadline) {
    await conn.query(
      `UPDATE alphapulldown_model_jobs SET state = 'SUBMIT_FAILED', last_error = ?
       WHERE run_id = ? AND state = 'SUBMITTING' AND abcfold_job_id IS NULL AND claimed_at < NOW() - INTERVAL ${STALE_CLAIM_MINUTES} MINUTE`,
      [UNKNOWN_SUBMISSION, run.id]
    );
    const queued = await conn.query("SELECT * FROM alphapulldown_model_jobs WHERE run_id = ? AND state = 'UNSENT' ORDER BY fold_ord LIMIT ?", [run.id, SUBMITS_PER_SYNC]);
    if (queued.length === 0) return { submitted: 0, error: null };
    const options = model.cleanOptions({ engines: parseJson(run.engines_json, []), ...parseJson(run.options_json, {}) });
    const allFolds = await foldRows(conn, screen.id);
    const sequences = await sequencesFor(conn, link, allFolds);
    const dir = screenPath(workspace, link, screen);
    const dirsText = await workspaceFiles.readFile(workspace.path, path.join(dir, 'batch-1', 'feature_dirs.txt'), 'utf8', { maxBytes: 64 * 1024 }).catch(() => '');
    const find = await featuresFinder(dirsText.split('\n').filter(Boolean), [siteConfig.libraryDir(), workspace.path]);
    const usedMsa = await runMsa.of(conn, 'model', run.id);
    let submitted = 0;
    for (const item of queued) {
      if (Date.now() > deadline) break;
      const claim = await conn.query("UPDATE alphapulldown_model_jobs SET state = 'SUBMITTING', claimed_at = NOW(), attempts = attempts + 1 WHERE id = ? AND state = 'UNSENT'", [item.id]);
      if (claim.affectedRows !== 1) continue;
      const fold = allFolds.find(f => f.ord === item.fold_ord);
      if (!fold) {
        await conn.query("UPDATE alphapulldown_model_jobs SET state = 'SUBMIT_FAILED', last_error = ? WHERE id = ?", ['The fold is no longer in the screen.', item.id]);
        continue;
      }
      const chains = fold.chains.map(c => ({ ...c, sequence: c.sequence || sequences.get(c.name) || '' }));
      const featurePaths = new Map();
      for (const c of chains) featurePaths.set(c.name, await find(c.name));
      const body = {
        ...model.buildJobBody({ screenId: screen.id, fold: { ...fold, chains }, options, projectId: Number(access.id), featuresFor: n => featurePaths.get(n) || null }),
        // the method the run was started with and the set the features come from, for ABCFold's report
        msaMethod: usedMsa.method,
        ...(usedMsa.store ? { msaStore: usedMsa.store } : {})
      };
      const made = await abcfold.createJob(coreApi, req.headers.authorization, body);
      if (!made.success) {
        let message = String(made.error).slice(0, 1000);
        if (made.mayBeQueued) message = UNKNOWN_SUBMISSION;
        const exhausted = made.mayBeQueued || item.attempts + 1 >= MAX_SUBMIT_ATTEMPTS;
        await conn.query('UPDATE alphapulldown_model_jobs SET state = ?, last_error = ? WHERE id = ?', [exhausted ? 'SUBMIT_FAILED' : 'UNSENT', message, item.id]);
        return { submitted, error: message };
      }
      await conn.query('UPDATE alphapulldown_model_jobs SET state = ?, abcfold_job_id = ?, slurm_job_id = ?, last_error = NULL WHERE id = ?', [(made.state || 'queued').slice(0, 30), made.jobId, made.slurmJobId, item.id]);
      submitted += 1;
    }
    return { submitted, error: null };
  }

  async function refreshOpen(conn, req, run, deadline) {
    const rows = await conn.query('SELECT * FROM alphapulldown_model_jobs WHERE run_id = ? AND abcfold_job_id IS NOT NULL ORDER BY checked_at IS NOT NULL, checked_at, id', [run.id]);
    const open = rows.filter(r => !model.isFinishedState(r.state)).slice(0, STATUS_PER_SYNC);
    let statusError = null;
    for (const item of open) {
      if (Date.now() > deadline) break;
      const status = await abcfold.getJobStatus(coreApi, req.headers.authorization, item.abcfold_job_id);
      if (!status.success) {
        if (status.status === 404) {
          await conn.query("UPDATE alphapulldown_model_jobs SET state = 'FAILED', last_error = ?, checked_at = NOW(), ended_at = COALESCE(ended_at, NOW()) WHERE id = ?", ['The ABCFold module no longer knows this job.', item.id]);
        } else {
          await conn.query('UPDATE alphapulldown_model_jobs SET checked_at = NOW() WHERE id = ?', [item.id]);
          statusError = status.error || 'ABCFold status unavailable';
        }
        continue;
      }
      await conn.query(
        'UPDATE alphapulldown_model_jobs SET state = ?, started_at = ?, ended_at = ?, checked_at = NOW() WHERE id = ?',
        [String(status.state || item.state).slice(0, 30), toDate(status.startedAt) || item.started_at, toDate(status.endedAt) || item.ended_at, item.id]
      );
      // a job that has just ended badly: keep why, once, so the row can say it
      if (!item.last_error && /^(FAILED|CANCELLED|TIMEOUT|OUT_OF_MEMORY|NODE_FAIL|PREEMPTED|BOOT_FAIL)/i.test(String(status.state || ''))) {
        const why = await abcfold.getDiagnosis(coreApi, req.headers.authorization, item.abcfold_job_id).catch(() => null);
        const j = why && why.success && why.data ? why.data.job || {} : {};
        const said = j.failureReason || failureReason.lastErrorLine(why && why.success && why.data && why.data.logs ? why.data.logs.stderr : '');
        const text = [j.stage ? `Stopped at ${j.stage}.` : '', said, j.exitCode !== undefined && j.exitCode !== null ? `(exit code ${j.exitCode})` : ''].filter(Boolean).join(' ').slice(0, 500);
        if (text) await conn.query('UPDATE alphapulldown_model_jobs SET last_error = ? WHERE id = ?', [text, item.id]);
      }
    }
    return statusError;
  }

  // The scores of jobs that have finished, read once each.
  async function readScores(conn, req, run, folds, deadline) {
    const rows = await conn.query("SELECT * FROM alphapulldown_model_jobs WHERE run_id = ? AND state = 'COMPLETED' AND scores_json IS NULL AND abcfold_job_id IS NOT NULL LIMIT ?", [run.id, STATUS_PER_SYNC]);
    for (const item of rows) {
      if (Date.now() > deadline) break;
      const got = await abcfold.getScores(coreApi, req.headers.authorization, item.abcfold_job_id);
      if (!got.success) continue;
      const fold = folds.find(f => f.ord === item.fold_ord);
      const summary = model.summariseScores(got.data, fold ? fold.chains : []);
      await conn.query('UPDATE alphapulldown_model_jobs SET scores_json = ? WHERE id = ?', [JSON.stringify(summary), item.id]);
    }
  }

  async function sync(conn, req, run, screen, link, access, workspace) {
    const result = { statusError: null, submitError: null };
    if (syncing.has(run.id)) return result;
    syncing.add(run.id);
    try {
      const deadline = Date.now() + SYNC_BUDGET_MS;
      result.statusError = await refreshOpen(conn, req, run, deadline);
      if (!run.cancelled_at && access.canWrite) {
        result.submitError = (await submitQueued(conn, req, run, screen, link, access, workspace, deadline)).error;
      }
      await readScores(conn, req, run, await foldRows(conn, screen.id), deadline);
    } finally {
      syncing.delete(run.id);
    }
    return result;
  }

  function counts(jobs) {
    const c = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
    jobs.forEach(j => {
      const word = String(j.state).split(/[\s+]/)[0].toUpperCase();
      if (j.state === 'UNSENT' || j.state === 'SUBMITTING') c.queued += 1;
      else if (word === 'COMPLETED') c.done += 1;
      else if (word === 'CANCELLED') c.cancelled += 1;
      else if (model.isFinishedState(j.state)) c.failed += 1;
      else if (['RUNNING', 'COMPLETING', 'PENDING', 'CONFIGURING'].includes(word)) c.running += 1;
      else c.queued += 1;
    });
    return c;
  }

  // whose run it is, when it is not the caller's
  async function ownerOf(req, run) {
    const mine = Number(run.owner_id) === Number(req.user.id);
    return { mine, canChange: mine || seesAll(req.user), ownerName: mine ? '' : (await nameLookup(coreApi))(run.owner_id) };
  }

  function describeRun(run, jobs, sync_) {
    const c = counts(jobs);
    return {
      id: Number(run.id), screenId: Number(run.screen_id), name: run.name, createdAt: run.created_at,
      engines: parseJson(run.engines_json, []), options: parseJson(run.options_json, {}),
      source: parseJson(run.options_json, {}).source || 'shortlist',
      cancelled: !!run.cancelled_at, counts: c, total: jobs.length,
      active: !run.cancelled_at && jobs.some(j => !model.isFinishedState(j.state)),
      statusError: (sync_ && sync_.statusError) || null, submitError: (sync_ && sync_.submitError) || null
    };
  }

  // GET /screens/:sid/models - the runs of this screen, each brought up to date
  router.get('/screens/:sid/models', ...guard, withConn('Failed to list the modelling runs', async (req, res, conn) => {
    const { screen, link, access } = await screenOf(conn, req);
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: false });
    const runs = await conn.query('SELECT * FROM alphapulldown_model_runs WHERE screen_id = ? ORDER BY created_at DESC, id DESC LIMIT 30', [screen.id]);
    const out = [];
    for (const run of runs) {
      // somebody else's run is shown as last stored: only its owner's request sends or follows its jobs
      const synced = Number(run.owner_id) === Number(req.user.id) && workspace.active ? await sync(conn, req, run, screen, link, access, workspace) : null;
      const usedMsa = await runMsa.of(conn, 'model', run.id);
      out.push({ ...describeRun(run, await conn.query('SELECT state FROM alphapulldown_model_jobs WHERE run_id = ?', [run.id]), synced), msa: msaMethods.runRecord(usedMsa.method, usedMsa.store), ...(await ownerOf(req, run)) });
    }
    res.json({ runs: out });
  }));

  // GET /screens/:sid/model-results - for each fold sent to ABCFold, its newest job: state, the numbers of
  // its models and why it failed, so the screen's own results can show them on the fold's row.
  // The caller's own runs are brought up to date first, as the Modelling tab does.
  router.get('/screens/:sid/model-results', ...guard, withConn('Failed to read the ABCFold results', async (req, res, conn) => {
    const { screen, link, access } = await screenOf(conn, req);
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: false });
    const runs = await conn.query('SELECT * FROM alphapulldown_model_runs WHERE screen_id = ? ORDER BY created_at DESC, id DESC LIMIT 30', [screen.id]);
    const byFold = new Map();
    let active = false;
    for (const run of runs) {
      if (Number(run.owner_id) === Number(req.user.id) && workspace.active) await sync(conn, req, run, screen, link, access, workspace);
      const jobs = await conn.query('SELECT * FROM alphapulldown_model_jobs WHERE run_id = ?', [run.id]);
      for (const j of jobs) {
        if (!model.isFinishedState(j.state)) active = true;
        if (byFold.has(j.fold_ord)) continue;
        byFold.set(j.fold_ord, {
          foldOrd: j.fold_ord, runId: Number(run.id), runName: run.name, state: j.state, error: j.last_error, endedAt: j.ended_at,
          engines: (parseJson(j.scores_json, null) || { engines: [] }).engines
        });
      }
    }
    res.json({ jobs: [...byFold.values()], active });
  }));

  // GET /models/:rid - one run with its jobs and their scores
  router.get('/models/:rid', ...guard, withConn('Failed to read the modelling run', async (req, res, conn) => {
    const { run, screen, link, access } = await runOf(conn, req);
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: false });
    const synced = Number(run.owner_id) === Number(req.user.id) && workspace.active ? await sync(conn, req, run, screen, link, access, workspace) : null;
    const jobs = await conn.query('SELECT * FROM alphapulldown_model_jobs WHERE run_id = ? ORDER BY fold_ord', [run.id]);
    const folds = await foldRows(conn, screen.id);
    const places = new Map(best.rankByInterface(folds).map(r => [r.ord, r.rank]));
    res.json({
      ...describeRun(run, jobs, synced),
      msa: await (async () => { const used = await runMsa.of(conn, 'model', run.id); return msaMethods.runRecord(used.method, used.store); })(),
      rankedFolds: places.size,
      ...(await ownerOf(req, run)),
      jobs: jobs.map(j => {
        const fold = folds.find(f => f.ord === j.fold_ord) || {};
        return {
          foldOrd: j.fold_ord, candidate: fold.candidate || null, spec: fold.spec || '', pattern: fold.pattern || '',
          state: j.state, abcfoldJobId: j.abcfold_job_id, error: j.last_error, startedAt: j.started_at, endedAt: j.ended_at,
          screenScores: fold.scores || null, screenRank: places.get(j.fold_ord) || null, engines: (parseJson(j.scores_json, null) || { engines: [] }).engines
        };
      })
    });
  }));

  // One job of a run as ABCFold holds it, for anybody who may read the run (ABCFold decides again whether the caller may read the job).
  async function jobOf(conn, req) {
    const { run, screen } = await runOf(conn, req);
    const rows = await conn.query('SELECT * FROM alphapulldown_model_jobs WHERE run_id = ? AND fold_ord = ?', [run.id, Number(req.params.ord)]);
    if (!rows[0]) throw httpError(404, 'Job not found');
    const folds = await conn.query('SELECT * FROM alphapulldown_screen_folds WHERE screen_id = ? AND ord = ?', [screen.id, rows[0].fold_ord]);
    return { run, screen, job: rows[0], fold: folds[0] || null, chains: parseJson(folds[0] && folds[0].chains_json, []) };
  }

  const reason = got => (got.status === 404 ? 'The ABCFold module does not have this job any more.' : got.error);

  // POST /models/:rid/jobs/:ord/report - a ticket to open the job's report page in the ABCFold module,
  // asked for at each click (ABCFold decides again whether the caller may read the job)
  router.post('/models/:rid/jobs/:ord/report', ...guard, withConn('Failed to open the report', async (req, res, conn) => {
    const { job } = await jobOf(conn, req);
    if (!job.abcfold_job_id) throw httpError(404, 'This job was not sent to ABCFold.');
    const got = await abcfold.getReportTicket(coreApi, req.headers.authorization, job.abcfold_job_id);
    if (!got.success) throw httpError(got.status === 404 ? 404 : 502, reason(got));
    res.json({ abcfoldJobId: String(job.abcfold_job_id), ticket: got.ticket, entry: got.entry });
  }));

  // GET /models/:rid/jobs/:ord - the models of one job with their numbers, and
  // what stopped it when it did not finish
  router.get('/models/:rid/jobs/:ord', ...guard, withConn('Failed to read the job', async (req, res, conn) => {
    const { job, fold, chains } = await jobOf(conn, req);
    const out = {
      foldOrd: job.fold_ord, candidate: fold ? fold.candidate : null, pattern: fold ? fold.pattern : '', spec: fold ? fold.spec : '',
      state: job.state, error: job.last_error, startedAt: job.started_at, endedAt: job.ended_at, abcfoldJobId: job.abcfold_job_id,
      engines: [], problem: null, diagnosis: null
    };
    if (!job.abcfold_job_id) return res.json(out);
    const token = req.headers.authorization;
    const got = await abcfold.getScores(coreApi, token, job.abcfold_job_id);
    if (got.success) out.engines = detail.describeModels(got.data, chains);
    else out.problem = reason(got);
    if (job.state !== 'COMPLETED') {
      const why = await abcfold.getDiagnosis(coreApi, token, job.abcfold_job_id);
      if (why.success && why.data && why.data.job) {
        const j = why.data.job;
        out.diagnosis = { stage: j.stage || null, exitCode: j.exitCode === undefined ? null : j.exitCode, failureReason: j.failureReason || null };
      }
    }
    res.json(out);
  }));

  // GET /models/:rid/jobs/:ord/model?file= - the structure file of one of the
  // job's models, as ABCFold has it (only a file ABCFold itself named for the job)
  router.get('/models/:rid/jobs/:ord/model', ...guard, withConn('Failed to read the model', async (req, res, conn) => {
    const { job } = await jobOf(conn, req);
    if (!job.abcfold_job_id) throw httpError(404, 'This job has no model yet.');
    const token = req.headers.authorization;
    const scores = await abcfold.getScores(coreApi, token, job.abcfold_job_id);
    if (!scores.success) throw httpError(scores.status === 404 ? 404 : 502, reason(scores));
    const file = String(req.query.file || '');
    if (!detail.modelFilesOf(scores.data).has(file)) throw httpError(404, 'That is not a model of this job.');
    const got = await abcfold.getFile(coreApi, token, job.abcfold_job_id, file);
    if (!got.success) throw httpError(got.status === 404 ? 404 : 502, reason(got));
    if (got.bytes.length > detail.MAX_MODEL_BYTES) throw httpError(413, 'This model file is too large to show here.');
    res.set('Cache-Control', 'no-store');
    res.type('text/plain').send(got.bytes);
  }));

  // GET /models/:rid/jobs/:ord/log?which=out|err - the end of the job's Slurm output or error file
  router.get('/models/:rid/jobs/:ord/log', ...guard, withConn('Failed to read the log', async (req, res, conn) => {
    const { job } = await jobOf(conn, req);
    const name = detail.LOGS[req.query.which];
    if (!name) throw httpError(400, 'which must be out or err');
    if (!job.abcfold_job_id) return res.json({ text: '', truncated: false });
    const got = await abcfold.getFile(coreApi, req.headers.authorization, job.abcfold_job_id, name);
    if (!got.success) {
      if (got.status === 404) return res.json({ text: '', truncated: false });
      throw httpError(502, reason(got));
    }
    res.json(detail.tail(got.bytes));
  }));

  // POST /models/:rid/retry - jobs that could not be sent go back in the queue
  router.post('/models/:rid/retry', ...guard, withConn('Failed to retry the jobs', async (req, res, conn) => {
    const { run } = await runOf(conn, req, { write: true });
    const done = await conn.query("UPDATE alphapulldown_model_jobs SET state = 'UNSENT', attempts = 0, last_error = NULL WHERE run_id = ? AND state = 'SUBMIT_FAILED' AND abcfold_job_id IS NULL", [run.id]);
    res.json({ success: true, retried: Number(done.affectedRows) });
  }));

  // POST /models/:rid/cancel - { all: true } ("Cancel all including running") cancels the jobs running in Slurm too; without it
  // ("Cancel not running") only what has not started is cancelled and a running job finishes. Drops what is not yet sent, cancels every job still
  // queued inside ABCFold FIRST (cancelling in Slurm first would free places and
  // ABCFold would send queued jobs into them), then the ones running in Slurm.
  router.post('/models/:rid/cancel', ...guard, withConn('Failed to cancel the run', async (req, res, conn) => {
    const { run } = await runOf(conn, req, { write: true });
    const dropped = await conn.query("UPDATE alphapulldown_model_jobs SET state = 'CANCELLED', ended_at = NOW() WHERE run_id = ? AND state = 'UNSENT'", [run.id]);
    await conn.query('UPDATE alphapulldown_model_runs SET cancelled_at = COALESCE(cancelled_at, NOW()) WHERE id = ?', [run.id]);
    const all = !!(req.body && req.body.all === true);
    const open = (await conn.query('SELECT * FROM alphapulldown_model_jobs WHERE run_id = ? AND abcfold_job_id IS NOT NULL', [run.id])).filter(j => !model.isFinishedState(j.state));
    const token = req.headers.authorization;
    let cancelledInAbcfold = 0;
    let stillRunning = 0;
    const sent = [];
    let failed = 0;
    for (const job of open) {
      let answer = await abcfold.cancelQueued(coreApi, token, job.abcfold_job_id, { pendingOnly: !all });
      if (answer.busy) answer = await abcfold.cancelQueued(coreApi, token, job.abcfold_job_id, { pendingOnly: !all });
      if (answer.success && answer.started) {
        stillRunning += 1;
      } else if (answer.success) {
        cancelledInAbcfold += 1;
        await conn.query("UPDATE alphapulldown_model_jobs SET state = 'CANCELLED', ended_at = NOW() WHERE id = ?", [job.id]);
      } else if (answer.sent) sent.push(job);
      else failed += 1;
    }
    // what ABCFold had already sent: cancel in Slurm, with the id ABCFold gives now
    let cancelledInSlurm = 0;
    for (const job of sent) {
      const status = await abcfold.getJobStatus(coreApi, token, job.abcfold_job_id);
      if (status.success && model.isFinishedState(status.state)) continue;
      const slurmId = (status.success && (status.slurm_job_id || status.slurmJobId)) || job.slurm_job_id;
      if (!slurmId) { failed += 1; continue; }
      const result = await slurm.cancelJob(coreApi, token, slurmId, { pendingOnly: !all });
      if (result.success && result.started) stillRunning += 1;
      else if (result.success) cancelledInSlurm += 1;
      else failed += 1;
    }
    res.json({ success: true, dropped: Number(dropped.affectedRows), cancelledInAbcfold, cancelledInSlurm, stillRunning, notCancelled: failed });
  }));

  // GET /screens/:sid/summary - every finished fold with the screen's scores, its place among them,
  // what each modelling engine said and whether they agree. Reads what is stored; it asks nobody
  // (the Modelling tab brings the engines' numbers up to date).
  router.get('/screens/:sid/summary', ...summaryGuard, withConn('Failed to read the summary', async (req, res, conn) => {
    const { screen } = await screenOf(conn, req);
    const folds = await foldRows(conn, screen.id);
    const saved = await savedShortlist(conn, screen);
    const { rule } = shortlist.cleanRule(saved ? parseJson(saved.rule_json, {}) : {});
    const members = saved ? parseJson(saved.members_json, []) : shortlist.membersOf(folds, rule);
    const rows = await conn.query(
      `SELECT j.fold_ord, j.state, j.scores_json, r.id AS run_id, r.engines_json
       FROM alphapulldown_model_jobs j JOIN alphapulldown_model_runs r ON r.id = j.run_id
       WHERE r.screen_id = ? ORDER BY r.id, j.id`, [screen.id]);
    const jobs = new Map();
    const engineKeys = new Set();
    rows.forEach(r => {
      parseJson(r.engines_json, []).forEach(e => engineKeys.add(e));
      const scores = parseJson(r.scores_json, null);
      if (scores) jobs.set(r.fold_ord, { state: r.state, engines: scores.engines || [] }); // the newest run's wins
    });
    res.json({ screen: { id: Number(screen.id), name: screen.name }, rule, ...buildSummary({ folds, jobs, rule, members, engineKeys: [...engineKeys] }) });
  }));

  // GET /screens/:sid/methods - the materials and methods passage of the screen, from what was recorded
  router.get('/screens/:sid/methods', ...summaryGuard, withConn('Failed to write the methods', async (req, res, conn) => {
    const { screen } = await screenOf(conn, req);
    const record = parseJson(screen.provenance_json, null) || {};
    const counts = { total: 0, done: 0, failed: 0, oom: 0, stopped: 0, too_big: 0 };
    (await conn.query('SELECT state, COUNT(*) AS n FROM alphapulldown_screen_folds WHERE screen_id = ? GROUP BY state', [screen.id])).forEach(r => {
      counts.total += Number(r.n);
      if (r.state in counts) counts[r.state] = Number(r.n);
    });
    // the environment its features were made in, from the feature set the screen used
    let environment = null;
    const key = Array.isArray(record.featureDirs) && record.featureDirs.length === 1 ? record.featureDirs[0] : null;
    if (key && /^[A-Za-z0-9_.-]+$/.test(key) && siteConfig.libraryDir()) {
      const raw = await libraryStore.readJson(siteConfig.libraryDir(), path.join(libraryPaths.featureSetDir(siteConfig.libraryDir(), key), 'environment.json')).catch(() => null);
      environment = provenance.cleanEnvironment(raw);
    }
    const runs = [];
    for (const run of await conn.query('SELECT id, engines_json, options_json FROM alphapulldown_model_runs WHERE screen_id = ? ORDER BY id', [screen.id])) {
      const [{ n }] = await conn.query('SELECT COUNT(*) AS n FROM alphapulldown_model_jobs WHERE run_id = ?', [run.id]);
      runs.push({ engines: parseJson(run.engines_json, []), options: parseJson(run.options_json, {}), total: Number(n) });
    }
    res.json(screenMethods({
      screen: { name: screen.name, predictor: screen.predictor, options: parseJson(screen.options_json, {}), patterns: parseJson(screen.patterns_json, []), maxResidues: screen.max_residues, provenance: record },
      environment, counts, runs, moduleVersion: manifest.version
    }));
  }));

  // DELETE /models/:rid - the record only (the ABCFold jobs stay in the ABCFold module)
  router.delete('/models/:rid', ...guard, withConn('Failed to delete the run', async (req, res, conn) => {
    const { run } = await runOf(conn, req, { write: true });
    const open = (await conn.query('SELECT state, abcfold_job_id FROM alphapulldown_model_jobs WHERE run_id = ?', [run.id])).filter(j => j.abcfold_job_id && !model.isFinishedState(j.state));
    if (open.length > 0 && !run.cancelled_at) throw httpError(409, 'Cancel the run before deleting it.');
    await conn.query('DELETE FROM alphapulldown_model_jobs WHERE run_id = ?', [run.id]);
    await conn.query('DELETE FROM alphapulldown_model_runs WHERE id = ?', [run.id]);
    res.json({ success: true });
  }));

  return router;
};

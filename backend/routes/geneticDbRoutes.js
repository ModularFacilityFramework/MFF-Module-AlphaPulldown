// The Genetic databases tab: what is in the site's database folder, and
// updating and checking it. ABCFold shows the same panel and calls these routes
// (coreApi.callModule), so this is the one list and the one updater. For staff
// and the roles granted "databases" on the module's Page Access tab.
const express = require('express');
const fs = require('fs').promises;
const { makeHelpers, httpError } = require('../services/routeHelpers');
const { pageGate } = require('../services/pageGate');
const { isStaffUser, staffOnly } = require('../services/staffOnly');
const dbs = require('../services/geneticDbs');
const createDbJobs = require('../services/dbJobs');

const HISTORY = 100;

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const { db, handle } = makeHelpers(coreApi);
  const jobs = createDbJobs(coreApi, db, coreApi.databaseJobOptions);
  const counter = dbs.createCounter();
  const remote = dbs.createRemote(coreApi.databaseRemoteOptions);
  // ABCFold shows the same panel behind its own "databases" page.
  const gate = [coreApi.authenticateToken, ...pageGate(coreApi, 'databases', { core: false, callers: ['abcfold'] })];

  async function names() {
    const users = await coreApi.listUsers();
    const byId = new Map(users.map(u => [Number(u.id), u.username]));
    return id => byId.get(Number(id)) || '';
  }

  // The newest `limit` jobs as the API gives them. A job that ended since the
  // last look has changed what is on disk, so the folders are counted again.
  // Someone who may not change anything is not offered Stop or Resume.
  async function jobList(root, who, staff, limit = HISTORY) {
    const out = [];
    for (const row of await jobs.history(limit)) {
      const job = await jobs.describe(root, row, who);
      if (row.state === 'running' && !job.canStop && job.state !== 'stopping') counter.forget();
      out.push(staff ? job : { ...job, canStop: false, canResume: false });
    }
    return out;
  }

  const entryFor = id => {
    const entry = dbs.byId(id);
    if (!entry) throw httpError(404, 'There is no such database.');
    return entry;
  };

  async function rowFor(id) {
    const row = await jobs.rowById(id);
    if (!row) throw httpError(404, 'There is no such job.');
    return row;
  }

  async function answerJob(res, id, code = 200) {
    const row = await rowFor(id);
    res.status(code).json({ job: await jobs.describe(jobs.database(), row, await names()) });
  }

  router.get('/genetic-databases', ...gate, handle('Failed to list the genetic databases', async (req, res) => {
    const root = jobs.database();
    if (!await fs.stat(root).then(s => s.isDirectory(), () => false)) throw httpError(503, 'The genetic database folder is not there.');
    const staff = isStaffUser(req.user);
    const history = await jobList(root, await names(), staff);
    const outside = await jobs.outside(root);
    const list = await dbs.listDatabases(root, { counter, remote });
    const databases = list.map(({ group, ...entry }) => {
      const job = history.find(j => j.group === group) || null;
      let { status, statusNote, canUpdate, canCheck, noUpdateReason } = entry;
      if (outside.has(group)) {
        status = 'updating';
        statusNote = 'Being updated outside the app. Update is off until that ends.';
        canUpdate = false;
        canCheck = false;
      } else if (job && (job.state === 'running' || job.state === 'stopping')) {
        status = job.kind === 'update' ? 'updating' : status;
        statusNote = job.phase;
        canUpdate = false;
        canCheck = false;
      } else if (job && job.state !== 'done') {
        // a stopped or failed check does not change what is on disk
        if (job.kind === 'update' || job.state === 'failed') {
          status = job.state;
          statusNote = job.result;
        }
      }
      if (!staff) {
        canUpdate = false;
        canCheck = false;
        noUpdateReason = noUpdateReason || 'Only staff can update or check the databases.';
      }
      return { ...entry, status, statusNote, canUpdate, canCheck, noUpdateReason, job };
    });
    const warnings = [];
    const dateOf = id => {
      const found = databases.find(d => d.id === id);
      return found ? found.dataDate : null;
    };
    const apart = dbs.datesWarning(dateOf('pdb_mmcif'), dateOf('pdb_seqres'));
    if (apart) warnings.push(apart);
    const disk = await fs.statfs(root).catch(() => null);
    res.json({
      folder: root,
      canChange: staff,
      diskFreeBytes: disk ? disk.bavail * disk.bsize : null,
      checkedAt: new Date().toISOString(),
      warnings,
      databases,
      otherUpdate: outside.has('pdb') ? { group: 'pdb', note: 'An update of the PDB structures and sequences is running, started outside the app.' }
        : outside.size ? { group: [...outside][0], note: 'An update started outside the app is running.' } : null
    });
  }));

  const startJob = kind => handle(`Failed to start the ${kind}`, async (req, res) => {
    const entry = entryFor(req.params.id);
    const id = await jobs.start({ entry, databaseId: entry.id, kind, userId: req.user.id });
    await answerJob(res, id, 201);
  });

  const staffChange = staffOnly('update, check, stop or resume the databases');
  router.post('/genetic-databases/:id/update', ...gate, staffChange, startJob('update'));
  router.post('/genetic-databases/:id/check', ...gate, staffChange, startJob('check'));

  router.get('/genetic-database-jobs', ...gate, handle('Failed to read the history', async (req, res) => {
    res.json({ jobs: await jobList(jobs.database(), await names(), isStaffUser(req.user)) });
  }));

  router.post('/genetic-database-jobs/:id/stop', ...gate, staffChange, handle('Failed to stop the job', async (req, res) => {
    const row = await rowFor(req.params.id);
    await jobs.stop(row);
    await answerJob(res, row.id);
  }));

  // A new job that carries on from what the old one left.
  router.post('/genetic-database-jobs/:id/resume', ...gate, staffChange, handle('Failed to resume the job', async (req, res) => {
    const row = await rowFor(req.params.id);
    const before = await jobs.describe(jobs.database(), row, () => '');
    if (!before.canResume) throw httpError(409, 'Only a job that stopped or failed can be resumed.');
    const id = await jobs.start({ entry: entryFor(row.database_id), databaseId: row.database_id, kind: row.kind, userId: req.user.id });
    await answerJob(res, id, 201);
  }));

  router.get('/genetic-database-jobs/:id/log', ...gate, handle('Failed to read the log', async (req, res) => {
    res.json({ lines: await jobs.log(await rowFor(req.params.id)) });
  }));

  return router;
};

// Starting, stopping and following the database updates and checks. The work
// itself is dbWorker.js, in its own process: nothing here waits for it. Each
// job has a folder in the database folder's .database-updates/, and a lock
// there allows one job per database at a time, whichever backend asked.
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const dbs = require('./geneticDbs');
const siteConfig = require('./siteConfig');
const { formatDateTime } = require('./dates');
const { httpError } = require('./httpError');

const WORKER = path.join(__dirname, 'dbWorker.js');
// A worker writes its status every second; one that has not for this long and
// whose process is gone has died.
const QUIET_MS = 30 * 1000;
const LOG_LINES = 200;
const LOG_BYTES = 256 * 1024;
const DIED = 'It stopped without finishing (for example the server was restarted). Resume carries on.';

const exited = child => new Promise(resolve => {
  child.on('error', () => resolve(1));
  child.on('exit', code => resolve(code));
});

// Starts the worker where it outlives this process: as a unit of the account's
// own systemd, and if that is not there, as a process of its own session.
async function startWorker(jobDir, unit) {
  const runtime = `/run/user/${process.getuid()}`;
  const unitStarted = await exited(spawn('systemd-run', ['--user', '--quiet', '--collect', `--unit=${unit}`, '--nice=10', '--', process.execPath, WORKER, jobDir], {
    stdio: 'ignore', env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` }
  }));
  if (unitStarted === 0) return;
  const child = spawn(process.execPath, [WORKER, jobDir], { detached: true, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  child.on('error', err => console.error('[alphapulldown] the database updater could not be started:', err.message));
  child.unref();
}

const readJson = file => fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null);

async function isUpdater(pid, jobDir) {
  const line = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
  return line.split('\0').includes(jobDir);
}

module.exports = function createDbJobs(coreApi, db, options = {}) {
  const start_ = options.startWorker || startWorker;
  const processes = options.listProcesses || dbs.listProcesses;
  const sources = options.sources || {};

  const stateDir = root => path.join(root, dbs.STATE_DIRNAME);
  const jobDirOf = (root, name) => path.join(stateDir(root), 'jobs', name);
  const lockOf = (root, group) => path.join(stateDir(root), `${group}.lock`);

  function database() {
    const root = siteConfig.geneticDbDir();
    if (!root) throw httpError(503, siteConfig.read().geneticDb.problem);
    return root;
  }

  // What a job's own files say: { state, status }; null when it has none.
  async function standing(root, name) {
    const dir = jobDirOf(root, name);
    const spec = await fs.stat(path.join(dir, 'job.json')).catch(() => null);
    if (!spec) return null;
    const status = await readJson(path.join(dir, 'status.json'));
    const stopAsked = await fs.stat(path.join(dir, 'stop')).then(() => true, () => false);
    if (status && status.state !== 'running') return { state: status.state, status };
    const heard = status ? Date.parse(status.updatedAt) : spec.mtimeMs;
    if (Date.now() - heard < QUIET_MS || (status && await isUpdater(status.pid, dir))) {
      return { state: stopAsked ? 'stopping' : 'running', status };
    }
    return { state: stopAsked ? 'stopped' : 'failed', status: { ...status, result: stopAsked ? 'Stopped.' : DIED, endedAt: status && status.updatedAt } };
  }

  const alive = async (root, name) => {
    const found = await standing(root, name);
    return !!found && (found.state === 'running' || found.state === 'stopping');
  };

  // The groups something outside this app is updating now.
  const outside = async root => dbs.outsideGroups(await processes(), root);

  async function takeLock(root, group, name) {
    const lock = lockOf(root, group);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await fs.writeFile(lock, name, { flag: 'wx', mode: 0o644 });
        return;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        const holder = (await fs.readFile(lock, 'utf8').catch(() => '')).trim();
        if (/^[\w-]+$/.test(holder) && await alive(root, holder)) break;
        await fs.rm(lock, { force: true });
      }
    }
    throw httpError(409, 'This database is being updated or checked already.');
  }

  async function start({ entry, databaseId, kind, userId }) {
    const root = database();
    if (!dbs.canUpdate(entry)) throw httpError(400, entry.noUpdateReason || 'There is nothing to do for this database.');
    if ((await outside(root)).has(entry.group)) {
      throw httpError(409, 'An update started outside the app is running on this database. Wait for it to end.');
    }
    const name = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
    const dir = jobDirOf(root, name);
    try {
      await fs.mkdir(dir, { recursive: true, mode: 0o755 });
    } catch (err) {
      throw httpError(503, 'The server cannot write in the database folder.');
    }
    await takeLock(root, entry.group, name);
    const spec = {
      root,
      kind,
      entry: { id: entry.id, name: entry.name, path: entry.path, group: entry.group, source: entry.source },
      rsync: { program: 'rsync', source: dbs.PDB_RSYNC, port: dbs.PDB_RSYNC_PORT },
      zstd: 'zstd',
      urls: { seqres: dbs.PDB_SEQRES_URL, obsolete: dbs.PDB_OBSOLETE_URL, file: entry.url || null },
      ...sources
    };
    await fs.writeFile(path.join(dir, 'job.json'), JSON.stringify(spec, null, 2), { mode: 0o644 });
    const insert = await db(conn => conn.query(
      'INSERT INTO alphapulldown_database_jobs (database_id, database_group, kind, user_id, job_dir) VALUES (?, ?, ?, ?, ?)',
      [databaseId, entry.group, kind, userId, name]
    ));
    const id = Number(insert.insertId);
    await start_(dir, `alphapulldown-db-${name}`);
    return id;
  }

  const rowById = async id => (await db(conn => conn.query('SELECT * FROM alphapulldown_database_jobs WHERE id = ?', [Number(id)])))[0] || null;

  // One job as the API gives it; records how it ended the first time that is seen.
  async function describe(root, row, who) {
    const found = row.state === 'running' ? await standing(root, row.job_dir) : null;
    const status = found ? found.status || {} : await readJson(path.join(jobDirOf(root, row.job_dir), 'status.json')) || {};
    let state = row.state;
    let result = row.result;
    let endedAt = row.ended_at;
    if (row.state === 'running') {
      if (found) state = found.state;
      else {
        state = 'failed';
        result = DIED;
      }
      if (state !== 'running' && state !== 'stopping') {
        result = String(status.result || result || '').slice(0, 600);
        endedAt = status.endedAt ? new Date(status.endedAt) : new Date();
        await db(conn => conn.query(
          'UPDATE alphapulldown_database_jobs SET state = ?, result = ?, ended_at = ? WHERE id = ?',
          [state, result, endedAt, row.id]
        ));
      }
    }
    const live = state === 'running' || state === 'stopping';
    const started = status.startedAt ? new Date(status.startedAt) : new Date(row.created_at);
    const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
    const speed = live ? number(status.bytesPerSecond) : null;
    const total = number(status.bytesTotal);
    const done = number(status.bytesDone);
    return {
      id: Number(row.id),
      databaseId: row.database_id,
      group: row.database_group,
      kind: row.kind,
      state,
      phase: live ? String(status.phase || 'Starting') : '',
      bytesDone: done,
      bytesTotal: total,
      filesDone: number(status.filesDone),
      filesTotal: number(status.filesTotal),
      bytesPerSecond: speed,
      elapsedSeconds: Math.max(0, Math.round(((live ? Date.now() : new Date(endedAt || started).getTime()) - started.getTime()) / 1000)),
      secondsLeft: speed && total !== null && done !== null ? Math.max(0, Math.round((total - done) / speed)) : null,
      startedAt: row.created_at,
      endedAt: endedAt || null,
      startedBy: who(row.user_id),
      result: live ? '' : String(result || status.result || ''),
      canStop: state === 'running',
      canResume: state === 'stopped' || state === 'failed'
    };
  }

  const history = async (limit = 100) => db(conn => conn.query('SELECT * FROM alphapulldown_database_jobs ORDER BY created_at DESC, id DESC LIMIT ?', [limit]));

  async function stop(row) {
    const root = database();
    if (!await alive(root, row.job_dir)) throw httpError(409, 'This job is not running.');
    await fs.writeFile(path.join(jobDirOf(root, row.job_dir), 'stop'), '', { mode: 0o644 });
  }

  // The end of a job's log, with its times written day first.
  async function log(row) {
    const file = path.join(jobDirOf(database(), row.job_dir), 'log.txt');
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const { size } = await handle.stat();
      const take = Math.min(size, LOG_BYTES);
      const buffer = Buffer.alloc(take);
      await handle.read(buffer, 0, take, size - take);
      return buffer.toString('utf8').split('\n').filter(Boolean).slice(-LOG_LINES)
        .map(line => line.replace(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/, (_, iso) => formatDateTime(new Date(iso))));
    } catch (err) {
      return [];
    } finally {
      if (handle) await handle.close();
    }
  }

  // Whether anything is changing a group's files now.
  async function updating(group) {
    const root = siteConfig.geneticDbDir();
    if (!root) return false;
    if ((await outside(root)).has(group)) return true;
    const holder = (await fs.readFile(lockOf(root, group), 'utf8').catch(() => '')).trim();
    if (!/^[\w-]+$/.test(holder) || !await alive(root, holder)) return false;
    const spec = await readJson(path.join(jobDirOf(root, holder), 'job.json'));
    return !!spec && spec.kind === 'update';
  }

  return { database, start, stop, log, describe, history, rowById, outside, alive, jobDirOf, updating };
};

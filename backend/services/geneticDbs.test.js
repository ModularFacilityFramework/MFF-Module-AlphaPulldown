// The genetic databases: what is listed, and the updater run against a made-up
// database folder, a local web server and a stand-in for rsync.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const dbs = require('./geneticDbs');
const worker = require('./dbWorker');
const createDbJobs = require('./dbJobs');
const siteConfig = require('./siteConfig');

const hasZstd = spawnSync('zstd', ['--version']).status === 0;

function folder(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apdb-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const put = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

// serves `files`, with ranges
async function webServer(t, files) {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push({ url: req.url, range: req.headers.range });
    const body = files[req.url];
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    const range = /^bytes=(\d+)-$/.exec(req.headers.range || '');
    const part = range ? body.subarray(Number(range[1])) : body;
    res.writeHead(range ? 206 : 200, { 'content-length': part.length, etag: '"one"', 'last-modified': 'Wed, 02 Dec 2026 00:00:00 GMT' });
    res.end(req.method === 'HEAD' ? undefined : part);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, asked };
}

function jobFolder(root, spec) {
  const dir = path.join(root, dbs.STATE_DIRNAME, 'jobs', crypto.randomBytes(4).toString('hex'));
  put(path.join(dir, 'job.json'), JSON.stringify({ root, zstd: 'zstd', writeMs: 20, ...spec }));
  return dir;
}

const statusOf = dir => JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));

test('an update running outside the app is seen, the updater\'s own programs are not', () => {
  const root = '/db';
  const own = [
    { pid: 10, ppid: 1, args: ['/usr/bin/node', '/m/dbWorker.js', '/db/.database-updates/jobs/x'] },
    { pid: 11, ppid: 10, args: ['rsync', '-r', 'host::pdb/', '/db/pdb_mmcif/divided/'] }
  ];
  assert.deepStrictEqual([...dbs.outsideGroups(own, root)], []);
  assert.deepStrictEqual([...dbs.outsideGroups([...own, { pid: 20, ppid: 1, args: ['rsync', '-rlpt', 'host::x/', '/db/pdb_mmcif/divided/'] }], root)], ['pdb']);
  // between two of its programs the script itself is still there
  assert.deepStrictEqual([...dbs.outsideGroups([{ pid: 21, ppid: 1, args: ['bash', '/home/x/update-pdb-mmcif.sh'] }], root)], ['pdb']);
  assert.deepStrictEqual([...dbs.outsideGroups([{ pid: 22, ppid: 1, args: ['wget', '-O', '/db/uniref90_2022_05.fa'] }], root)], ['uniref90']);
  // readers are not updates
  assert.deepStrictEqual([...dbs.outsideGroups([{ pid: 23, ppid: 1, args: ['jackhmmer', '/db/uniref90_2022_05.fa'] }], root)], []);
});

test('structures and sequences of different dates are warned about, day first', () => {
  assert.strictEqual(dbs.datesWarning(new Date('2026-07-20'), new Date('2026-07-25')), '');
  assert.strictEqual(dbs.datesWarning(null, new Date()), '');
  const said = dbs.datesWarning(new Date(2022, 8, 28), new Date(2026, 6, 25));
  assert.match(said, /newest file 28\/09\/2022/);
  assert.match(said, /\(25\/07\/2026\) are 1396 days apart/);
});

test('the list: what is there, what is missing, older ones only when present', async t => {
  const root = folder(t);
  put(path.join(root, 'uniref90_2022_05.fa'), '>a\nMK\n');
  put(path.join(root, 'pdb_seqres', 'pdb_seqres.txt'), '>1abc_A\nMK\n');
  put(path.join(root, 'pdb_mmcif', 'mmcif_files', '1abc.cif'), 'data_1abc');
  put(path.join(root, 'pdb_mmcif', 'divided', 'ab', '1abc.cif.gz'), 'x');
  put(path.join(root, 'uniref30', 'a.ffdata'), 'abc');
  const counter = dbs.createCounter();
  const remote = async () => ({ modified: 0 + Date.parse('2024-11-01'), bytes: 5 });
  await dbs.listDatabases(root, { counter, remote });
  await counter.settled();
  const list = await dbs.listDatabases(root, { counter, remote });
  const by = Object.fromEntries(list.map(d => [d.id, d]));
  assert.strictEqual(by.uniref90.status, 'up_to_date');
  assert.strictEqual(by.mgnify.status, 'missing');
  assert.strictEqual(by.mgnify.canUpdate, true);
  assert.strictEqual(by.pdb_mmcif.files, 1);
  assert.strictEqual(by.pdb_mmcif.bytes, 10);
  assert.strictEqual(by.uniref30.canUpdate, false);
  assert.strictEqual(by.uniref30.files, 1);
  assert.ok(!by.pdb70, 'an older database that is not there is not listed');
  // the source has a newer file
  const later = await dbs.describe(root, dbs.byId('uniref90'), { counter, remote: async () => ({ modified: Date.now() + 86400000 }) });
  assert.strictEqual(later.status, 'update_available');
  assert.ok(await dbs.pdbChangedAt(root) instanceof Date);
});

test('rsync\'s progress line', () => {
  const found = worker.rsyncProgress('  1,048,576  25%    2.00MB/s    0:00:03 (xfr#5, to-chk=40/100)');
  assert.deepStrictEqual(found, { bytesDone: 1048576, bytesTotal: 4194304, bytesPerSecond: 2097152, filesDone: 60, filesTotal: 100 });
  assert.strictEqual(worker.rsyncProgress('receiving incremental file list'), null);
});

test('an AlphaFold 3 file is downloaded, carried on after a part, and replaced whole', { skip: !hasZstd }, async t => {
  const root = folder(t);
  const entry = dbs.byId('rfam');
  const fresh = `>r1\n${crypto.randomBytes(40000).toString('base64')}\n>r2\nACGU\n`;
  const packed = spawnSync('zstd', ['-q', '-c'], { input: fresh, maxBuffer: 1e7 }).stdout;
  const web = await webServer(t, { [`/${entry.path}.zst`]: packed });
  put(path.join(root, entry.path), '>old\nAC\n');
  const reader = fs.openSync(path.join(root, entry.path), 'r'); // a job reading the old file
  // half of it arrived before
  const part = path.join(root, dbs.STATE_DIRNAME, 'downloads', `${entry.path}.zst.part`);
  put(part, packed.subarray(0, 1000));
  put(`${part}.tag`, '"one"');

  const dir = jobFolder(root, { kind: 'update', entry, urls: { file: `${web.base}/${entry.path}.zst` } });
  await worker.main(dir);
  const status = statusOf(dir);
  assert.strictEqual(status.state, 'done', status.result);
  assert.strictEqual(web.asked[0].range, 'bytes=1000-');
  assert.strictEqual(fs.readFileSync(path.join(root, entry.path), 'utf8'), fresh);
  const held = Buffer.alloc(8);
  fs.readSync(reader, held, 0, 8, 0);
  fs.closeSync(reader);
  assert.strictEqual(held.toString(), '>old\nAC\n', 'the open file is the old one');
  assert.deepStrictEqual(fs.readdirSync(path.join(root, dbs.STATE_DIRNAME, 'downloads')), []);

  const check = jobFolder(root, { kind: 'check', entry, urls: {} });
  await worker.main(check);
  assert.match(statusOf(check).result, /^2 sequences/);
  fs.writeFileSync(path.join(root, entry.path), '>r1\nAC'); // cut short
  const cut = jobFolder(root, { kind: 'check', entry, urls: {} });
  await worker.main(cut);
  assert.strictEqual(statusOf(cut).state, 'failed');
  assert.match(statusOf(cut).result, /not whole/);
});

test('a download that is not the file keeps the old one', { skip: !hasZstd }, async t => {
  const root = folder(t);
  const entry = dbs.byId('rfam');
  const web = await webServer(t, { '/bad.zst': Buffer.from('<html>no</html>') });
  put(path.join(root, entry.path), '>old\nAC\n');
  const dir = jobFolder(root, { kind: 'update', entry, urls: { file: `${web.base}/bad.zst` } });
  await worker.main(dir);
  assert.strictEqual(statusOf(dir).state, 'failed');
  assert.strictEqual(fs.readFileSync(path.join(root, entry.path), 'utf8'), '>old\nAC\n');
});

// stands in for rsync: copies a made-up PDB into the destination
function fakeRsync(root, { wait = 0, code = 0 } = {}) {
  const source = path.join(root, 'source');
  put(path.join(source, 'ab', '1abc.cif.gz'), zlib.gzipSync('data_1abc new'));
  put(path.join(source, 'cd', '2cde.cif.gz'), zlib.gzipSync('data_2cde'));
  const program = path.join(root, 'rsync.sh');
  fs.writeFileSync(program, `#!/bin/bash
dest="\${@: -1}"
printf '  10  50%%  1.00kB/s  0:00:01 (xfr#1, to-chk=1/2)\\r'
sleep ${wait}
cp -r ${source}/. "$dest"
printf '  20 100%%  1.00kB/s  0:00:01 (xfr#2, to-chk=0/2)\\n'
exit ${code}
`, { mode: 0o755 });
  return { program, source: 'made::up/', port: 0 };
}

test('the PDB update unpacks the new structures and only then replaces pdb_seqres', async t => {
  const root = folder(t);
  const web = await webServer(t, { '/seqres': Buffer.from('>1abc_A\nMK\n>2cde_A\nMK\n'), '/obsolete': Buffer.from('OBSLTE') });
  put(path.join(root, 'pdb_seqres', 'pdb_seqres.txt'), '>old_A\nMK\n');
  put(path.join(root, 'pdb_mmcif', 'mmcif_files', '1abc.cif'), 'data_1abc old');
  fs.utimesSync(path.join(root, 'pdb_mmcif', 'mmcif_files', '1abc.cif'), new Date(2000, 0, 1), new Date(2000, 0, 1));
  const entry = dbs.byId('pdb_mmcif');
  const spec = { kind: 'update', entry, urls: { seqres: `${web.base}/seqres`, obsolete: `${web.base}/obsolete` } };

  // the copy fails: nothing else is touched
  const failed = jobFolder(root, { ...spec, rsync: fakeRsync(root, { code: 12 }) });
  await worker.main(failed);
  assert.strictEqual(statusOf(failed).state, 'failed');
  assert.match(fs.readFileSync(path.join(root, 'pdb_seqres', 'pdb_seqres.txt'), 'utf8'), /old_A/);

  const dir = jobFolder(root, { ...spec, rsync: fakeRsync(root) });
  await worker.main(dir);
  const status = statusOf(dir);
  assert.strictEqual(status.state, 'done', status.result);
  assert.strictEqual(status.result, '2 structures unpacked, pdb_seqres replaced.');
  assert.strictEqual(fs.readFileSync(path.join(root, 'pdb_mmcif', 'mmcif_files', '1abc.cif'), 'utf8'), 'data_1abc new');
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'pdb_mmcif', 'mmcif_files')).sort(), ['1abc.cif', '2cde.cif']);
  assert.match(fs.readFileSync(path.join(root, 'pdb_seqres', 'pdb_seqres.txt'), 'utf8'), /2cde_A/);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'pdb_seqres')), ['pdb_seqres.txt']);

  const check = jobFolder(root, { kind: 'check', entry, urls: {} });
  await worker.main(check);
  assert.strictEqual(statusOf(check).state, 'done', statusOf(check).result);
  assert.match(statusOf(check).result, /2 structures downloaded, 2 unpacked \(0 not unpacked, 0 empty\).*2 entries, 0 of them/);
  fs.rmSync(path.join(root, 'pdb_mmcif', 'mmcif_files', '2cde.cif'));
  const again = jobFolder(root, { kind: 'check', entry, urls: {} });
  await worker.main(again);
  assert.strictEqual(statusOf(again).state, 'failed');
});

test('start, one at a time, stop, resume and the record of each', async t => {
  const root = folder(t);
  put(path.join(root, 'pdb_seqres', 'pdb_seqres.txt'), '>1abc_A\nMK\n');
  siteConfig.init({ getModuleConfig: () => ({ GENETIC_DB_DIR: root }) });
  const web = await webServer(t, { '/seqres': Buffer.from('>1abc_A\nMK\n') });
  const rows = [];
  const conn = {
    query: async (sql, values) => {
      if (sql.startsWith('INSERT')) {
        const [database_id, database_group, kind, user_id, job_dir] = values;
        rows.push({ id: rows.length + 1, database_id, database_group, kind, user_id, job_dir, state: 'running', result: '', created_at: new Date(), ended_at: null });
        return { insertId: rows.length };
      }
      if (sql.startsWith('UPDATE')) {
        const [state, result, ended_at, id] = values;
        Object.assign(rows[id - 1], { state, result, ended_at });
        return {};
      }
      return rows.filter(r => !values || values.length !== 1 || sql.includes('LIMIT') || r.id === values[0]).slice().reverse();
    }
  };
  const done = [];
  let processes = [];
  const jobs = createDbJobs({}, fn => fn(conn), {
    startWorker: async dir => { done.push(worker.main(dir)); },
    listProcesses: async () => processes,
    sources: { writeMs: 20, rsync: fakeRsync(root, { wait: 1 }), urls: { seqres: `${web.base}/seqres` } }
  });
  const entry = dbs.byId('pdb_mmcif');

  processes = [{ pid: 5, ppid: 1, args: ['bash', '/somewhere/update-pdb-mmcif.sh'] }];
  await assert.rejects(jobs.start({ entry, databaseId: entry.id, kind: 'update', userId: 1 }), /started outside the app/);
  assert.strictEqual(await jobs.updating('pdb'), true);
  processes = [];

  const id = await jobs.start({ entry, databaseId: entry.id, kind: 'update', userId: 1 });
  await assert.rejects(jobs.start({ entry: dbs.byId('pdb_seqres'), databaseId: 'pdb_seqres', kind: 'update', userId: 1 }), /already/);
  assert.strictEqual(await jobs.updating('pdb'), true);
  const row = await jobs.rowById(id);
  await jobs.stop(row);
  await done[0];
  const stopped = await jobs.describe(root, rows[0], () => 'someone');
  assert.strictEqual(stopped.state, 'stopped');
  assert.strictEqual(stopped.canResume, true);
  assert.strictEqual(stopped.startedBy, 'someone');
  assert.strictEqual(rows[0].state, 'stopped');
  assert.strictEqual(await jobs.updating('pdb'), false);

  const second = await jobs.start({ entry, databaseId: entry.id, kind: 'update', userId: 1 });
  await done[1];
  const finished = await jobs.describe(root, rows[second - 1], () => '');
  assert.strictEqual(finished.state, 'done', finished.result);
  const lines = await jobs.log(rows[second - 1]);
  assert.match(lines[0], /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2} Update of /);

  // a worker that died: seen as failed, and its lock does not hold the next
  await jobs.start({ entry, databaseId: entry.id, kind: 'update', userId: 1 });
  await done[2];
  const dead = rows[2];
  dead.state = 'running';
  fs.writeFileSync(path.join(jobs.jobDirOf(root, dead.job_dir), 'status.json'), JSON.stringify({ pid: 999999999, state: 'running', updatedAt: '2000-01-01T00:00:00Z' }));
  const died = await jobs.describe(root, dead, () => '');
  assert.strictEqual(died.state, 'failed');
  assert.match(died.result, /Resume carries on/);

  await assert.rejects(jobs.start({ entry: dbs.byId('uniref30'), databaseId: 'uniref30', kind: 'update', userId: 1 }), /no update from here/);
});

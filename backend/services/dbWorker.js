// Updates or checks one genetic database, in a process of its own so that it
// carries on when the page is closed or the backend restarts:
//   node dbWorker.js <job folder>
// job.json (written by the backend) says what to do. The worker answers
// through status.json and log.txt, and stops when a file called stop appears.
// A database file is only ever replaced by renaming a finished copy over it,
// so a job that is reading it is not disturbed. Run again, an update carries
// on from what is already downloaded.
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const dbs = require('./geneticDbs');

const WRITE_MS = 1000;
const UNPACK_AT_ONCE = 4;
// rsync gives up rather than delete more than this: a broken source must not
// empty the folder.
const MAX_DELETE = 5000;
// pdb_seqres lists entries a few days before or after their structure moves.
const SEQRES_SLACK = 200;

const count = n => Number(n).toLocaleString('en-GB');
const size = bytes => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

function createJob(dir) {
  const job = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8'));
  const stopping = new AbortController();
  const status = {
    pid: process.pid, state: 'running', phase: 'Starting', bytesDone: null, bytesTotal: null, filesDone: null, filesTotal: null,
    bytesPerSecond: null, startedAt: new Date().toISOString(), updatedAt: null, endedAt: null, result: ''
  };
  let mark = { at: Date.now(), bytes: 0 };

  function write() {
    const now = Date.now();
    if (status.bytesDone !== null && !job.ownSpeed && now - mark.at >= WRITE_MS) {
      status.bytesPerSecond = Math.max(0, Math.round((status.bytesDone - mark.bytes) / ((now - mark.at) / 1000)));
      mark = { at: now, bytes: status.bytesDone };
    }
    status.updatedAt = new Date().toISOString();
    const tmp = path.join(dir, 'status.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(status), { mode: 0o644 });
    fs.renameSync(tmp, path.join(dir, 'status.json'));
  }

  const log = line => fs.appendFileSync(path.join(dir, 'log.txt'), `${new Date().toISOString()} ${line}\n`, { mode: 0o644 });

  function phase(name, { bytesTotal = null, filesTotal = null, bytesDone = 0 } = {}) {
    Object.assign(status, { phase: name, bytesTotal, filesTotal, bytesDone, filesDone: filesTotal === null ? null : 0, bytesPerSecond: null });
    job.ownSpeed = false;
    mark = { at: Date.now(), bytes: bytesDone };
    log(name);
    write();
  }

  function stopIfAsked() {
    if (stopping.signal.aborted) throw Object.assign(new Error('stopped'), { stopped: true });
  }

  return { dir, job, status, signal: stopping.signal, stop: () => stopping.abort(), stopIfAsked, write, log, phase };
}

// ---- downloading ------------------------------------------------------------

// Downloads url to `part`, carrying on from what is there when the source's
// file is still the same one. Returns the source's modification time.
async function download(ctx, url, part, label) {
  const tagFile = `${part}.tag`;
  let have = (await fsp.stat(part).catch(() => null))?.size || 0;
  const tag = have ? await fsp.readFile(tagFile, 'utf8').catch(() => '') : '';
  const headers = {};
  if (have && tag) {
    headers.Range = `bytes=${have}-`;
    headers['If-Range'] = tag;
  }
  let res = await fetch(url, { headers, signal: ctx.signal });
  if (res.status === 416) {
    await res.body?.cancel();
    res = await fetch(url, { signal: ctx.signal });
  }
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status} for ${path.basename(new URL(url).pathname)}.`);
  if (res.status !== 206) have = 0;
  const length = Number(res.headers.get('content-length')) || null;
  const total = length === null ? null : have + length;
  const modified = Date.parse(res.headers.get('last-modified') || '') || null;
  const fresh = res.headers.get('etag') || res.headers.get('last-modified') || '';
  await fsp.writeFile(tagFile, fresh.startsWith('W/') ? res.headers.get('last-modified') || '' : fresh);

  if (total !== null) {
    const free = await fsp.statfs(path.dirname(part));
    if (free.bavail * free.bsize < total - have) throw new Error(`Not enough free disk space for ${size(total - have)} more.`);
  }
  ctx.phase(label, { bytesTotal: total, bytesDone: have });
  if (have) ctx.log(`Carrying on from ${size(have)}.`);
  const counting = new Transform({
    transform(chunk, enc, done) {
      ctx.status.bytesDone += chunk.length;
      done(null, chunk);
    }
  });
  await pipeline(Readable.fromWeb(res.body), counting, fs.createWriteStream(part, { flags: have ? 'a' : 'w', mode: 0o644 }), { signal: ctx.signal });
  const got = (await fsp.stat(part)).size;
  if (total !== null && got !== total) throw new Error(`The download ended early (${size(got)} of ${size(total)}). Resume carries on.`);
  await fsp.rm(tagFile, { force: true });
  return modified;
}

async function firstByte(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(1);
    const { bytesRead } = await handle.read(buffer, 0, 1, 0);
    return bytesRead ? buffer.toString() : '';
  } finally {
    await handle.close();
  }
}

// ---- programs ---------------------------------------------------------------

function run(ctx, program, args, { onOutput, input, output } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const kill = () => child.kill('SIGTERM');
    ctx.signal.addEventListener('abort', kill, { once: true });
    let errors = '';
    const parts = [];
    let rest = '';
    child.stderr.on('data', chunk => { errors = `${errors}${chunk}`.slice(-2000); });
    if (output) parts.push(pipeline(child.stdout, output));
    else {
      child.stdout.on('data', chunk => {
        const lines = `${rest}${chunk}`.split(/[\r\n]+/);
        rest = lines.pop();
        for (const line of lines) if (onOutput) onOutput(line);
      });
    }
    // a program that ends early closes its input: its exit code says why
    if (input) parts.push(pipeline(...input, child.stdin).catch(() => {}));
    child.on('error', err => reject(new Error(`${program} could not be started: ${err.message}`)));
    child.on('close', async code => {
      ctx.signal.removeEventListener('abort', kill);
      if (rest && onOutput) onOutput(rest);
      try {
        await Promise.all(parts);
        resolve({ code, errors: errors.trim() });
      } catch (err) {
        reject(err);
      }
    });
  });
}

const UNITS = { B: 1, kB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

// One line of `rsync --info=progress2`, or null.
function rsyncProgress(line) {
  const m = /^\s*([\d,]+)\s+(\d+)%\s+([\d.]+)(B|kB|MB|GB|TB)\/s\s+[\d:]+(?:\s+\(xfr#\d+, (?:to|ir)-chk=(\d+)\/(\d+)\))?/.exec(line);
  if (!m) return null;
  const bytes = Number(m[1].replace(/,/g, ''));
  const percent = Number(m[2]);
  return {
    bytesDone: bytes,
    bytesTotal: percent > 0 ? Math.max(bytes, Math.round(bytes * 100 / percent)) : null,
    bytesPerSecond: Math.round(Number(m[3]) * UNITS[m[4]]),
    ...(m[6] ? { filesDone: Number(m[6]) - Number(m[5]), filesTotal: Number(m[6]) } : {})
  };
}

// ---- PDB ---------------------------------------------------------------------

// Every <id>.cif.gz below divided/, with where it unpacks to.
async function packedEntries(root) {
  const divided = path.join(root, dbs.DIVIDED_DIR);
  const out = [];
  for (const sub of await fsp.readdir(divided).catch(() => [])) {
    if (sub.startsWith('.')) continue;
    for (const name of await fsp.readdir(path.join(divided, sub)).catch(() => [])) {
      if (!/^[\w-]+\.cif\.gz$/.test(name)) continue;
      out.push({ gz: path.join(divided, sub, name), cif: path.join(root, dbs.MMCIF_DIR, name.slice(0, -3)) });
    }
  }
  return out;
}

async function each(items, atOnce, work) {
  let next = 0;
  await Promise.all(Array.from({ length: atOnce }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await work(item);
    }
  }));
}

async function unpack(ctx, root) {
  ctx.phase('Looking for structures to unpack');
  const wanted = [];
  await each(await packedEntries(root), 64, async entry => {
    const packed = await fsp.stat(entry.gz);
    const there = await fsp.stat(entry.cif).catch(() => null);
    if (!there || there.size === 0 || there.mtimeMs + 2000 < packed.mtimeMs) wanted.push({ ...entry, packed });
  });
  ctx.stopIfAsked();
  ctx.phase('Unpacking structures', { filesTotal: wanted.length, bytesTotal: wanted.reduce((sum, e) => sum + e.packed.size, 0) });
  const broken = [];
  await each(wanted, UNPACK_AT_ONCE, async entry => {
    ctx.stopIfAsked();
    // a name the pipeline never looks for
    const tmp = path.join(path.dirname(entry.cif), `.${path.basename(entry.cif)}.new`);
    try {
      await pipeline(fs.createReadStream(entry.gz), zlib.createGunzip(), fs.createWriteStream(tmp, { mode: 0o644 }));
      await fsp.utimes(tmp, entry.packed.atime, entry.packed.mtime);
      await fsp.rename(tmp, entry.cif);
    } catch (err) {
      await fsp.rm(tmp, { force: true });
      broken.push(path.basename(entry.gz));
      ctx.log(`Could not unpack ${path.basename(entry.gz)}: ${err.message}`);
    }
    ctx.status.filesDone += 1;
    ctx.status.bytesDone += entry.packed.size;
  });
  return { unpacked: wanted.length - broken.length, broken };
}

// A file from wwPDB, replaced in one step once it has arrived whole.
async function replaceFromWeb(ctx, url, target, label, looksRight) {
  const part = path.join(path.dirname(target), `.${path.basename(target)}.part`);
  const modified = await download(ctx, url, part, label);
  if (!await looksRight(part)) {
    await fsp.rm(part, { force: true });
    throw new Error(`What arrived for ${path.basename(target)} is not that file; the old one was kept.`);
  }
  if (modified) await fsp.utimes(part, new Date(modified), new Date(modified));
  await fsp.rename(part, target);
}

async function updatePdb(ctx) {
  const { root, rsync, urls } = ctx.job;
  const divided = path.join(root, dbs.DIVIDED_DIR);
  await fsp.mkdir(divided, { recursive: true });
  await fsp.mkdir(path.join(root, dbs.MMCIF_DIR), { recursive: true });
  await fsp.mkdir(path.join(root, path.dirname(dbs.SEQRES_FILE)), { recursive: true });

  ctx.phase('Comparing structures with the PDB');
  const args = ['-rlpt', '-z', '--delete', `--max-delete=${MAX_DELETE}`, '--partial-dir=.rsync-partial', '--no-inc-recursive', '--info=progress2'];
  if (rsync.port) args.push(`--port=${rsync.port}`);
  args.push(rsync.source, `${divided}/`);
  ctx.log(`${rsync.program} ${args.join(' ')}`);
  const done = await run(ctx, rsync.program, args, {
    onOutput: line => {
      const found = rsyncProgress(line);
      if (!found) {
        if (line.trim()) ctx.log(line.trim().slice(0, 300));
        return;
      }
      ctx.job.ownSpeed = true;
      Object.assign(ctx.status, found, { phase: 'Downloading new and changed structures' });
    }
  });
  ctx.stopIfAsked();
  // 24: files the source took away while we were copying
  if (done.code !== 0 && done.code !== 24) throw new Error(`The copy from the PDB failed (rsync code ${done.code}). ${done.errors.slice(-300)}`);

  const { unpacked, broken } = await unpack(ctx, root);
  if (broken.length) throw new Error(`${count(broken.length)} structure files could not be unpacked, for example ${broken[0]}. pdb_seqres was left as it was.`);

  // the sequences last: everything they list is unpacked by now
  await replaceFromWeb(ctx, urls.seqres, path.join(root, dbs.SEQRES_FILE), 'Downloading PDB sequences', async file => await firstByte(file) === '>');
  const obsolete = path.join(root, 'pdb_mmcif', 'obsolete.dat');
  if (urls.obsolete) {
    await replaceFromWeb(ctx, urls.obsolete, obsolete, 'Downloading the list of withdrawn entries', async file => (await fsp.stat(file)).size > 0);
  }
  return `${count(unpacked)} structures unpacked, pdb_seqres replaced.`;
}

// ---- one AlphaFold 3 file ------------------------------------------------------

async function updateFasta(ctx) {
  const { root, entry, urls, zstd } = ctx.job;
  const target = path.join(root, entry.path);
  const downloads = path.join(root, dbs.STATE_DIRNAME, 'downloads');
  await fsp.mkdir(downloads, { recursive: true });
  const packed = path.join(downloads, `${entry.path}.zst`);
  const finished = await fsp.stat(packed).catch(() => null);
  let modified = finished ? finished.mtimeMs : null;
  if (!finished) {
    modified = await download(ctx, urls.file, `${packed}.part`, 'Downloading');
    if (modified) await fsp.utimes(`${packed}.part`, new Date(modified), new Date(modified));
    await fsp.rename(`${packed}.part`, packed);
  }

  const total = (await fsp.stat(packed)).size;
  const now = await fsp.stat(target).catch(() => null);
  const free = await fsp.statfs(root);
  const needed = Math.max(now ? now.size : 0, total * 3);
  if (free.bavail * free.bsize < needed) throw new Error(`Not enough free disk space to unpack: about ${size(needed)} is needed.`);

  ctx.phase('Unpacking', { bytesTotal: total });
  const fresh = path.join(root, `.${entry.path}.new`);
  const counting = new Transform({
    transform(chunk, enc, done) {
      ctx.status.bytesDone += chunk.length;
      done(null, chunk);
    }
  });
  const done = await run(ctx, zstd, ['-d', '-q', '-c'], { input: [fs.createReadStream(packed), counting], output: fs.createWriteStream(fresh, { mode: 0o644 }) });
  ctx.stopIfAsked();
  if (done.code !== 0 || await firstByte(fresh) !== '>') {
    await fsp.rm(fresh, { force: true });
    await fsp.rm(packed, { force: true });
    throw new Error(`The downloaded file could not be unpacked; the old one was kept. ${done.errors.slice(-200)}`);
  }
  await fsp.rename(fresh, target);
  await fsp.rm(packed, { force: true });
  return `${entry.name} replaced (${size((await fsp.stat(target)).size)}).`;
}

// ---- checking ----------------------------------------------------------------

async function checkFasta(ctx) {
  const { root, entry } = ctx.job;
  const file = path.join(root, entry.path);
  const info = await fsp.stat(file);
  ctx.phase('Counting sequences', { bytesTotal: info.size });
  let sequences = 0;
  let atStart = true;
  let first = '';
  let last = '';
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024, signal: ctx.signal })) {
    if (!first) first = String.fromCharCode(chunk[0]);
    if (atStart && chunk[0] === 0x3e) sequences += 1;
    for (let at = chunk.indexOf('\n>'); at !== -1; at = chunk.indexOf('\n>', at + 2)) sequences += 1;
    last = String.fromCharCode(chunk[chunk.length - 1]);
    atStart = last === '\n';
    ctx.status.bytesDone += chunk.length;
  }
  if (first !== '>' || last !== '\n') throw new Error(`The file does not ${first !== '>' ? 'begin' : 'end'} as a sequence file should: it is not whole. Update replaces it.`);
  return `${count(sequences)} sequences, ${size(info.size)}. The file is whole.`;
}

async function checkPdb(ctx) {
  const { root } = ctx.job;
  ctx.phase('Counting structures');
  const packed = await packedEntries(root);
  const unpacked = new Map();
  for (const name of await fsp.readdir(path.join(root, dbs.MMCIF_DIR))) if (name.endsWith('.cif') && !name.startsWith('.')) unpacked.set(name, null);
  ctx.phase('Checking the unpacked structures', { filesTotal: unpacked.size });
  let empty = 0;
  await each([...unpacked.keys()], 64, async name => {
    ctx.stopIfAsked();
    const info = await fsp.stat(path.join(root, dbs.MMCIF_DIR, name)).catch(() => null);
    if (!info || info.size === 0) empty += 1;
    ctx.status.filesDone += 1;
  });
  const missing = packed.filter(e => !unpacked.has(path.basename(e.cif))).length;

  ctx.phase('Reading pdb_seqres');
  const listed = new Set();
  const text = await fsp.readFile(path.join(root, dbs.SEQRES_FILE), 'utf8');
  for (const match of text.matchAll(/^>([A-Za-z0-9]{4})_/gm)) listed.add(match[1].toLowerCase());
  let without = 0;
  for (const id of listed) if (!unpacked.has(`${id}.cif`)) without += 1;

  const sentence = `${count(packed.length)} structures downloaded, ${count(unpacked.size)} unpacked (${count(missing)} not unpacked, ${count(empty)} empty). `
    + `pdb_seqres lists ${count(listed.size)} entries, ${count(without)} of them with no structure file.`;
  if (missing || empty || without > SEQRES_SLACK) throw new Error(`${sentence} Update PDB puts this right.`);
  return sentence;
}

// ----------------------------------------------------------------------------

async function work(ctx) {
  const { kind, entry } = ctx.job;
  if (entry.source === 'pdb') return kind === 'check' ? checkPdb(ctx) : updatePdb(ctx);
  return kind === 'check' ? checkFasta(ctx) : updateFasta(ctx);
}

async function main(dir) {
  const ctx = createJob(dir);
  const stopFile = path.join(dir, 'stop');
  const watch = setInterval(() => {
    if (fs.existsSync(stopFile)) ctx.stop();
    ctx.write();
  }, ctx.job.writeMs || WRITE_MS);
  process.on('SIGTERM', ctx.stop);
  process.on('SIGINT', ctx.stop);
  ctx.log(`${ctx.job.kind === 'check' ? 'Check' : 'Update'} of ${ctx.job.entry.name}`);
  ctx.write();
  try {
    ctx.status.result = await work(ctx);
    ctx.status.state = 'done';
    ctx.status.phase = 'Finished';
  } catch (err) {
    if (ctx.signal.aborted || err.stopped) {
      ctx.status.state = 'stopped';
      ctx.status.result = ctx.job.kind === 'check' ? 'Stopped.' : 'Stopped. Resume carries on from here.';
    } else {
      ctx.status.state = 'failed';
      ctx.status.result = String(err.message || err).slice(0, 600);
    }
  } finally {
    clearInterval(watch);
    ctx.status.endedAt = new Date().toISOString();
    ctx.status.bytesPerSecond = null;
    ctx.log(ctx.status.result);
    ctx.write();
  }
}

if (require.main === module) {
  main(process.argv[2]).catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { main, rsyncProgress };

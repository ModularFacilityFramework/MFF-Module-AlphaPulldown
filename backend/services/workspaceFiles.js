// Reading, writing and removing files where other accounts can write too: a
// user's workspace and the shared library. The backend works there under its
// own account, so every call names the folder (`root`) and is refused unless
// the file's REAL place, with links followed, is inside that folder's real
// place. A file that is itself a link, or has a second name elsewhere, is never
// opened. (projectPaths.isInside only compares the text of a path.)
// A refusal is an error with status 409; a missing file stays ENOENT.
const fs = require('fs').promises;
const { constants } = require('fs');
const path = require('path');
const { isInside } = require('./projectPaths');
const { httpError } = require('./httpError');

// O_NOFOLLOW: not through a link. O_NONBLOCK: never wait on a pipe.
const NO_LINK = constants.O_NOFOLLOW | constants.O_NONBLOCK;
// The most readFile takes into memory unless the caller says otherwise.
const MAX_BYTES = 64 * 1024 * 1024;

function refused() {
  return Object.assign(
    httpError(409, 'A file or folder here is a link that leads outside your workspace, or is not an ordinary file, so it was not used.'),
    { outsideWorkspace: true }
  );
}

// Where a path really is: links followed in the part of it that exists.
async function realPlace(file) {
  let current = path.resolve(file);
  const missing = [];
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...missing);
    } catch (err) {
      if (err.code === 'ELOOP') throw refused();
      if (err.code !== 'ENOENT') throw err;
      // A link whose target is missing: writing through it would make the target.
      const info = await fs.lstat(current).catch(() => null);
      if (info && info.isSymbolicLink()) throw refused();
      missing.unshift(path.basename(current));
      current = path.dirname(current);
    }
  }
}

async function assertInside(root, candidate) {
  const [realRoot, real] = await Promise.all([realPlace(root), realPlace(candidate)]);
  if (!isInside(realRoot, real)) throw refused();
}

// A folder on the way can be swapped for a link between the check and the
// opening, so where the open file really is gets checked again.
async function assertOpenInside(root, handle) {
  const [realRoot, real] = await Promise.all([realPlace(root), fs.readlink(`/proc/self/fd/${handle.fd}`)]);
  if (!isInside(realRoot, real)) throw refused();
}

async function openOrdinary(root, file, flags, mode) {
  let handle;
  try {
    handle = await fs.open(file, flags | NO_LINK, mode);
  } catch (err) {
    if (err.code === 'ELOOP' || err.code === 'ENXIO' || err.code === 'EISDIR') throw refused();
    throw err;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink > 1) throw refused();
    await assertOpenInside(root, handle);
  } catch (err) {
    await handle.close();
    throw err;
  }
  return handle;
}

// An open handle for reading; the caller closes it.
async function openForRead(root, file) {
  await assertInside(root, file);
  return openOrdinary(root, file, constants.O_RDONLY);
}

// No more than maxBytes: a larger file is refused, whatever it grows to.
async function readFile(root, file, encoding, { maxBytes = MAX_BYTES } = {}) {
  const handle = await openForRead(root, file);
  try {
    const { size } = await handle.stat();
    if (size > maxBytes) throw Object.assign(refused(), { message: 'A file here is far larger than this module writes, so it was not read.' });
    const buffer = Buffer.alloc(size);
    let length = 0;
    while (length < size) {
      const { bytesRead } = await handle.read(buffer, length, size - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const content = buffer.subarray(0, length);
    return encoding ? content.toString(encoding) : content;
  } finally {
    await handle.close();
  }
}

// A file that a job may still have open (a script of a run just cancelled, on a folder shared with the nodes) is
// busy for a moment: opening it for writing fails with these.
const BUSY = ['EAGAIN', 'EBUSY', 'ETXTBSY', 'ESTALE'];
const TRIES = 6;
const WAIT_MS = 500;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// As fs.writeFile: `mode` applies when the file is new, less the process's
// umask; with `exact` the file ends up with just that mode. The new content is written under another name and
// renamed over the old file, so a file a job still has open is never written into (it keeps what it read), and
// a busy moment is waited out a few times before the error is given.
async function writeFile(root, file, content, { mode = 0o644, exact = false } = {}) {
  await assertInside(root, file);
  let last;
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    try {
      return await writeOnce(root, file, content, { mode, exact });
    } catch (err) {
      if (!BUSY.includes(err.code)) throw err;
      last = err;
      if (attempt < TRIES) await pause(WAIT_MS * attempt);
    }
  }
  throw Object.assign(httpError(503, `The file ${path.basename(file)} is busy (a job may still have it open), so it could not be written. Wait a minute and try again.`), { code: last.code });
}

async function writeOnce(root, file, content, { mode, exact }) {
  const before = await fs.lstat(file).catch(err => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  // what was refused before is refused now: a link, anything but an ordinary file, a file with a second name
  if (before && (!before.isFile() || before.nlink > 1)) throw refused();
  const keep = before && !exact ? before.mode & 0o7777 : mode;
  const temp = path.join(path.dirname(file), `.new.${process.pid}.${Math.random().toString(36).slice(2, 10)}.${path.basename(file).slice(0, 100)}`);
  const handle = await openOrdinary(root, temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, keep);
  try {
    try {
      await handle.writeFile(content, 'utf8');
      await handle.chmod(before && !exact ? keep : (exact ? mode : keep & ~process.umask()));
    } finally {
      await handle.close();
    }
    await assertInside(root, file);
    await fs.rename(temp, file);
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
}

async function mkdir(root, dir) {
  await assertInside(root, dir);
  await fs.mkdir(dir, { recursive: true });
}

async function readdir(root, dir) {
  await assertInside(root, dir);
  return fs.readdir(dir);
}

// Sets a folder's mode, never that of something a link points to.
async function chmodDir(root, dir, mode) {
  await assertInside(root, dir);
  let handle;
  try {
    handle = await fs.open(await realPlace(dir), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (err) {
    if (err.code === 'ELOOP' || err.code === 'ENOTDIR') throw refused();
    throw err;
  }
  try {
    await assertOpenInside(root, handle);
    await handle.chmod(mode);
  } finally {
    await handle.close();
  }
}

// A link at `target` itself is removed as a link; what it points to stays.
async function remove(root, target, options) {
  await assertInside(root, path.dirname(target));
  await fs.rm(target, options);
}

// lstat: a link answers as a link, never as the file it points to.
async function stat(root, file) {
  await assertInside(root, path.dirname(file));
  return fs.lstat(file);
}

module.exports = { assertInside, openForRead, readFile, writeFile, mkdir, readdir, chmodDir, remove, stat };

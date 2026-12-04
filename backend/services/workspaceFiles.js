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

// As fs.writeFile: `mode` applies when the file is new, less the process's
// umask; with `exact` the file ends up with just that mode.
async function writeFile(root, file, content, { mode = 0o644, exact = false } = {}) {
  await assertInside(root, file);
  const handle = await openOrdinary(root, file, constants.O_WRONLY | constants.O_CREAT, mode);
  try {
    await handle.truncate(0);
    await handle.writeFile(content, 'utf8');
    if (exact) await handle.chmod(mode);
  } finally {
    await handle.close();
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

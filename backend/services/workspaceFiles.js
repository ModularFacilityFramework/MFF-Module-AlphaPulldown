// Reading, writing and removing this module's files in a user's workspace.
// The backend works there under its own account, so a link left in the
// workspace must never lead it to a file outside: every call names the
// workspace (`root`) and is refused unless the file's REAL place, with links
// followed, is inside the workspace's real place. A file that is itself a link
// is never opened. (projectPaths.isInside only compares the text of a path.)
// A refusal is an error with status 409; a missing file stays ENOENT.
const fs = require('fs').promises;
const { constants } = require('fs');
const path = require('path');
const { isInside } = require('./projectPaths');
const { httpError } = require('./httpError');

// O_NOFOLLOW: not through a link. O_NONBLOCK: never wait on a pipe.
const NO_LINK = constants.O_NOFOLLOW | constants.O_NONBLOCK;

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

async function openOrdinary(file, flags, mode) {
  let handle;
  try {
    handle = await fs.open(file, flags | NO_LINK, mode);
  } catch (err) {
    if (err.code === 'ELOOP' || err.code === 'ENXIO' || err.code === 'EISDIR') throw refused();
    throw err;
  }
  if (!(await handle.stat()).isFile()) {
    await handle.close();
    throw refused();
  }
  return handle;
}

// An open handle for reading; the caller closes it.
async function openForRead(root, file) {
  await assertInside(root, file);
  return openOrdinary(file, constants.O_RDONLY);
}

async function readFile(root, file, encoding) {
  const handle = await openForRead(root, file);
  try {
    return await handle.readFile(encoding);
  } finally {
    await handle.close();
  }
}

// As fs.writeFile: `mode` applies when the file is new.
async function writeFile(root, file, content, { mode = 0o644 } = {}) {
  await assertInside(root, file);
  const handle = await openOrdinary(file, constants.O_WRONLY | constants.O_CREAT, mode);
  try {
    await handle.truncate(0);
    await handle.writeFile(content, 'utf8');
  } finally {
    await handle.close();
  }
}

async function mkdir(root, dir) {
  await assertInside(root, dir);
  await fs.mkdir(dir, { recursive: true });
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

module.exports = { assertInside, openForRead, readFile, writeFile, mkdir, remove, stat };

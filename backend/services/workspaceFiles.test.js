const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const files = require('./workspaceFiles');

// <tmp>/workspace is the user's; <tmp>/outside is everything that is not.
function layout(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-workspace-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'workspace');
  const outside = path.join(base, 'outside');
  const run = path.join(root, 'module', 'P1', 'run-1');
  fs.mkdirSync(run, { recursive: true });
  fs.mkdirSync(path.join(outside, 'keep'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret'), 'secret');
  fs.writeFileSync(path.join(outside, 'keep', 'data'), 'kept');
  return { base, root, outside, run };
}

const isRefusal = err => err.status === 409 && err.outsideWorkspace === true;

test('ordinary files are written, read, rewritten and removed', async t => {
  const { root, run } = layout(t);
  const file = path.join(run, 'a.txt');
  await files.writeFile(root, file, 'a longer first text');
  await files.writeFile(root, file, 'second');
  assert.strictEqual(await files.readFile(root, file, 'utf8'), 'second');
  assert.ok((await files.stat(root, file)).isFile());
  await files.writeFile(root, path.join(run, 'submit.sh'), '#!/bin/sh\n', { mode: 0o755 });
  assert.ok(fs.statSync(path.join(run, 'submit.sh')).mode & 0o100);
  await files.mkdir(root, path.join(run, 'logs', 'more'));
  await files.remove(root, run, { recursive: true, force: true });
  assert.ok(!fs.existsSync(run));
  await assert.rejects(files.readFile(root, file, 'utf8'), { code: 'ENOENT' });
});

test('a workspace that is itself reached through a link works', async t => {
  const { base, root, run } = layout(t);
  const other = path.join(base, 'by-link');
  fs.symlinkSync(root, other);
  const file = path.join(other, path.relative(root, run), 'a.txt');
  await files.writeFile(other, file, 'text');
  assert.strictEqual(await files.readFile(other, file, 'utf8'), 'text');
});

test('a workspace folder that does not exist yet is made on first use', async t => {
  const { base } = layout(t);
  const root = path.join(base, 'not-yet');
  const dir = path.join(root, 'module', 'P1');
  await files.mkdir(root, dir);
  await files.writeFile(root, path.join(dir, 'a.txt'), 'text');
  assert.strictEqual(await files.readFile(root, path.join(dir, 'a.txt'), 'utf8'), 'text');
});

test('a file that is a link is not read or written through', async t => {
  const { root, outside, run } = layout(t);
  const link = path.join(run, 'slurm.out');
  fs.symlinkSync(path.join(outside, 'secret'), link);
  await assert.rejects(files.readFile(root, link, 'utf8'), isRefusal);
  await assert.rejects(files.openForRead(root, link), isRefusal);
  await assert.rejects(files.writeFile(root, link, 'overwritten'), isRefusal);
  assert.strictEqual(fs.readFileSync(path.join(outside, 'secret'), 'utf8'), 'secret');
  assert.ok((await files.stat(root, link)).isSymbolicLink());
  // removing it removes the link, not the file it points to
  await files.remove(root, link, { force: true });
  assert.ok(fs.existsSync(path.join(outside, 'secret')));
});

test('a link to a file that does not exist is not used to create it', async t => {
  const { root, outside, run } = layout(t);
  const link = path.join(run, 'provenance.json');
  fs.symlinkSync(path.join(outside, 'new-file'), link);
  await assert.rejects(files.writeFile(root, link, 'x'), isRefusal);
  assert.ok(!fs.existsSync(path.join(outside, 'new-file')));
});

test('a folder that is a link leading outside is refused for everything', async t => {
  const { root, outside, run } = layout(t);
  const logs = path.join(run, 'logs');
  fs.symlinkSync(outside, logs);
  await assert.rejects(files.readFile(root, path.join(logs, 'secret'), 'utf8'), isRefusal);
  await assert.rejects(files.writeFile(root, path.join(logs, 'secret'), 'x'), isRefusal);
  await assert.rejects(files.mkdir(root, path.join(logs, 'sub')), isRefusal);
  await assert.rejects(files.stat(root, path.join(logs, 'secret')), isRefusal);
  await assert.rejects(files.remove(root, path.join(logs, 'keep'), { recursive: true, force: true }), isRefusal);
  assert.strictEqual(fs.readFileSync(path.join(outside, 'secret'), 'utf8'), 'secret');
  assert.ok(fs.existsSync(path.join(outside, 'keep', 'data')));
  assert.ok(!fs.existsSync(path.join(outside, 'sub')));
});

test('a folder where a file is expected is refused', async t => {
  const { root, run } = layout(t);
  await assert.rejects(files.readFile(root, run, 'utf8'), isRefusal);
});

test('a file is replaced by renaming a new one over it: a job that has the old one open keeps it, the mode stays, nothing is left behind', async t => {
  const { root, run } = layout(t);
  const file = path.join(run, 'run_one.sh');
  await files.writeFile(root, file, 'old script', { mode: 0o755 });
  const open = fs.openSync(file, 'r');
  t.after(() => { try { fs.closeSync(open); } catch (err) { /* closed */ } });
  await files.writeFile(root, file, 'new script', { mode: 0o644 });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'new script');
  assert.strictEqual(fs.readFileSync(open, 'utf8'), 'old script');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o755);
  assert.deepStrictEqual(fs.readdirSync(run), ['run_one.sh']);
});

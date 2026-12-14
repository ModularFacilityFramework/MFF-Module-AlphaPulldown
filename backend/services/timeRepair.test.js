const test = require('node:test');
const assert = require('node:assert');
const { corrected } = require('./timeRepair');
const slurm = require('./slurmClient');

test('seconds that were read as milliseconds come back as the real time', () => {
  const real = new Date('2026-12-14T11:30:00Z');
  const wrong = new Date(real.getTime() / 1000);
  assert.ok(wrong.getUTCFullYear() === 1970);
  assert.strictEqual(corrected(wrong).getTime(), real.getTime());
});

test('a time that is already right, or empty, is left alone', () => {
  assert.strictEqual(corrected(new Date('2026-12-14T11:30:00Z')), null);
  assert.strictEqual(corrected(new Date(0)), null);
});

test('Slurm times are read as seconds, milliseconds or a date text', () => {
  const real = new Date('2026-12-14T11:30:00Z');
  assert.strictEqual(slurm.toDate(real.getTime() / 1000).getTime(), real.getTime());
  assert.strictEqual(slurm.toDate(String(real.getTime() / 1000)).getTime(), real.getTime());
  assert.strictEqual(slurm.toDate(real.getTime()).getTime(), real.getTime());
  assert.strictEqual(slurm.toDate('2026-12-14T11:30:00Z').getTime(), real.getTime());
  for (const none of [0, '0', null, undefined, '', 'never']) assert.strictEqual(slurm.toDate(none), null);
});

test('a features folder that does not exist is never passed on', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { existingFolders } = require('./featureFiles');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-'));
  try {
    const named = path.join(root, 'screen-20', 'features');
    fs.mkdirSync(named, { recursive: true });
    const gone = path.join(root, 'P1', 'features');
    const file = path.join(root, 'file');
    fs.writeFileSync(file, 'x');
    assert.deepStrictEqual(await existingFolders([named, gone, file]), [named]);
    assert.deepStrictEqual(await existingFolders([gone]), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

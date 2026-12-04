// The sequence searches go to the CPU partition unless the user names another.
const test = require('node:test');
const assert = require('node:assert');
const { loadSettings } = require('./settingsStore');
const { DEFAULT_SETTINGS, normalizeSettings } = require('../routes/settingsRoutes');

const connWith = row => ({ query: async () => (row ? [row] : []) });

test('the partition is cpu when nothing, or a blank, is saved', async () => {
  assert.strictEqual(DEFAULT_SETTINGS.msa_partition, 'cpu');
  assert.strictEqual((await loadSettings(connWith(null), 1)).msa_partition, 'cpu');
  assert.strictEqual((await loadSettings(connWith({ msa_partition: '' }), 1)).msa_partition, 'cpu');
  assert.strictEqual(normalizeSettings({ msa_partition: '' }).values.msa_partition, 'cpu');
});

test('a partition the user names is kept', async () => {
  assert.strictEqual((await loadSettings(connWith({ msa_partition: 'other' }), 1)).msa_partition, 'other');
  assert.strictEqual(normalizeSettings({ msa_partition: 'other' }).values.msa_partition, 'other');
});

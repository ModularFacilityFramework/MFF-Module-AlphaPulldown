const test = require('node:test');
const assert = require('node:assert');
const { offeredRoutes } = require('./offeredRoutes');

function call(path, delegatedFrom) {
  let outcome = 'passed';
  const res = { status: code => ({ json: () => { outcome = code; } }) };
  offeredRoutes({ path, delegatedFrom }, res, () => {});
  return outcome;
}

test('a user of this module reaches every route', () => {
  assert.strictEqual(call('/projects', undefined), 'passed');
});

test('another module reaches the genetic databases routes only', () => {
  for (const path of ['/genetic-databases', '/genetic-databases/pdb_mmcif/update', '/genetic-database-jobs', '/genetic-database-jobs/3/log']) {
    assert.strictEqual(call(path, 'abcfold'), 'passed', path);
  }
  for (const path of ['/projects', '/settings', '/feature-runs/templates', '/genetic-databases-other', '/x/genetic-databases']) {
    assert.strictEqual(call(path, 'abcfold'), 403, path);
  }
});

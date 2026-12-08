const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const buildLibrary = require('./libraryRoutes');
const buildDatabases = require('./geneticDbRoutes');
const { staffOnly, isStaffUser } = require('../services/staffOnly');

// Core's pieces, faked: the caller's roles come from a header; core's page
// check lets everyone through (who may open a page is core's Access page).
const coreApi = {
  requirePage: () => (req, res, next) => next(),
  authenticateToken: (req, res, next) => { req.user = { id: 1, roles: [req.headers['x-role']] }; next(); },
  checkRole: roles => (req, res, next) => (roles.some(r => (req.user.roles || []).includes(r)) ? next() : res.status(403).json({ error: 'forbidden' })),
  listUsers: async () => [],
  pool: { getConnection: async () => ({ query: async () => [], release: () => {} }) }
};

test('staff are the roles that see every tab', () => {
  for (const role of ['developer', 'administrator', 'facility_manager', 'facility_staff']) assert.strictEqual(isStaffUser({ roles: [role] }), true, role);
  for (const roles of [['viewer'], ['user'], [], undefined]) assert.strictEqual(isStaffUser({ roles }), false);
  assert.strictEqual(isStaffUser(undefined), false);
});

test('staffOnly says what is refused', () => {
  let said;
  const res = { status: code => ({ json: body => { said = [code, body.error]; } }) };
  staffOnly('download proteomes')({ user: { roles: ['viewer'] } }, res, () => { said = 'passed'; });
  assert.deepStrictEqual(said, [403, 'Only staff can download proteomes.']);
  staffOnly('download proteomes')({ user: { roles: ['facility_staff'] } }, res, () => { said = 'passed'; });
  assert.strictEqual(said, 'passed');
});

test('everyone with access may look; only staff may change the library and the databases', async t => {
  const core = { ...coreApi, getModuleConfig: () => ({}) };
  const app = express();
  app.use(express.json());
  app.use(buildLibrary(core), buildDatabases(core));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const call = (role, method, url) => fetch(`http://127.0.0.1:${server.address().port}${url}`, {
    method, headers: { 'content-type': 'application/json', 'x-role': role }, body: method === 'POST' ? '{}' : undefined
  }).then(res => res.status);
  const changes = [
    ['POST', '/library/downloads'], ['POST', '/genetic-databases/pdb_mmcif/update'], ['POST', '/genetic-databases/pdb_mmcif/check'],
    ['POST', '/genetic-database-jobs/1/stop'], ['POST', '/genetic-database-jobs/1/resume']
  ];
  for (const [method, url] of changes) {
    assert.strictEqual(await call('viewer', method, url), 403, `viewer ${method} ${url}`);
    for (const role of ['facility_staff', 'facility_manager']) assert.notStrictEqual(await call(role, method, url), 403, `${role} ${method} ${url}`);
  }
  for (const url of ['/genetic-databases', '/genetic-database-jobs', '/genetic-database-jobs/1/log', '/library/downloads']) {
    assert.notStrictEqual(await call('viewer', 'GET', url), 403, `viewer GET ${url}`);
  }
});

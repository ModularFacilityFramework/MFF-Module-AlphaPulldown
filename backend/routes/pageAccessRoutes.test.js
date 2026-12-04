const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const buildRouter = require('./pageAccessRoutes');

// Core's pieces, faked: the caller's role comes from a header.
const coreApi = {
  authenticateToken: (req, res, next) => { req.user = { id: 1, role: req.headers['x-role'] }; next(); },
  checkRole: roles => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'forbidden' })),
  listRoles: async () => ['developer', 'administrator', 'facility_staff'],
  pool: { getConnection: async () => ({ query: async () => [], beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} }) }
};

test('the tab is offered Save exactly to those the server lets save', async t => {
  const app = express();
  app.use(express.json());
  app.use(buildRouter(coreApi));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const call = (role, method, url, body) => fetch(`http://127.0.0.1:${server.address().port}${url}`, {
    method, headers: { 'content-type': 'application/json', 'x-role': role }, body: body && JSON.stringify(body)
  }).then(res => res.status);
  for (const [role, status] of [['developer', 200], ['administrator', 200], ['facility_manager', 403], ['facility_staff', 403]]) {
    assert.strictEqual(await call(role, 'GET', '/page-access/can-save'), status, role);
    assert.strictEqual(await call(role, 'PUT', '/page-access', { access: {} }), status, role);
    assert.strictEqual(await call(role, 'GET', '/page-access'), 200, role);
  }
});

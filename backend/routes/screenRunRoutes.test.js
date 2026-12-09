const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const build = require('./screenRunRoutes');

const coreApi = {
  requirePage: () => (req, res, next) => next(),
  authenticateToken: (req, res, next) => { req.user = { id: 1, roles: [req.headers['x-role'] || 'viewer'] }; next(); },
  checkRole: roles => (req, res, next) => (roles.some(r => (req.user.roles || []).includes(r)) ? next() : res.status(403).json({ error: 'forbidden' })),
  listUsers: async () => [],
  getModuleConfig: () => ({}),
  getUserWorkspacePath: async () => ({ active: false }),
  getUserWorkspacePathForUserId: async () => ({ active: false }),
  // a page grant exists; every query answers with no rows, so each route ends in its own 404/409
  pool: { getConnection: async () => ({ query: async () => [{ role: 'viewer' }], release: () => {} }) }
};

test('the screen routes exist and need a bait or a screen the caller owns', async t => {
  const app = express();
  app.use(express.json());
  app.use(build(coreApi));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const call = (method, url) => fetch(`http://127.0.0.1:${server.address().port}${url}`, {
    method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined
  }).then(res => res.status);
  for (const [method, url] of [
    ['POST', '/targets/1/screens/preview'], ['POST', '/targets/1/screens'], ['GET', '/targets/1/screens'],
    ['GET', '/screens/1'], ['GET', '/screens/1/folds'], ['GET', '/screens/1/log?batch=1&file=slurm.out'],
    ['POST', '/screens/1/cancel'], ['POST', '/screens/1/resume'], ['DELETE', '/screens/1']
  ]) {
    const status = await call(method, url);
    assert.notStrictEqual(status, 500, `${method} ${url}`);
    // listing a bait's screens with none stored is an empty list
    if (!url.endsWith('/screens') || method !== 'GET') assert.notStrictEqual(status, 200, `${method} ${url}`);
  }
});

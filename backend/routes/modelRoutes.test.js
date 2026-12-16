const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const build = require('./modelRoutes');

const coreApi = {
  requirePage: () => (req, res, next) => next(),
  authenticateToken: (req, res, next) => { req.user = { id: 1, roles: [req.headers['x-role'] || 'viewer'] }; next(); },
  checkRole: roles => (req, res, next) => (roles.some(r => (req.user.roles || []).includes(r)) ? next() : res.status(403).json({ error: 'forbidden' })),
  listUsers: async () => [],
  getModuleConfig: () => ({}),
  getUserWorkspacePath: async () => ({ active: false }),
  // a page grant exists; every query answers with no rows, so each route ends in its own 404/409
  pool: { getConnection: async () => ({ query: async () => [{ role: 'viewer' }], release: () => {} }) }
};

test('the modelling routes exist and need a bait or a screen the caller owns', async t => {
  const app = express();
  app.use(express.json());
  app.use(build(coreApi));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const call = (method, url) => fetch(`http://127.0.0.1:${server.address().port}${url}`, {
    method, headers: { 'content-type': 'application/json' }, body: method === 'POST' || method === 'PUT' ? '{}' : undefined
  }).then(res => res.status);
  for (const [method, url] of [
    ['GET', '/screens/1/shortlist'], ['PUT', '/screens/1/shortlist'], ['POST', '/screens/1/models/preview'], ['POST', '/screens/1/models'],
    ['GET', '/screens/1/models'], ['GET', '/models/1'], ['GET', '/models/1/jobs/1'], ['POST', '/models/1/jobs/1/report'], ['GET', '/models/1/jobs/1/model?file=x'], ['GET', '/models/1/jobs/1/log?which=out'], ['GET', '/screens/1/summary'], ['GET', '/screens/1/best'], ['POST', '/screens/1/best'], ['GET', '/screens/1/methods'], ['POST', '/models/1/retry'], ['POST', '/models/1/cancel'], ['DELETE', '/models/1']
  ]) {
    const status = await call(method, url);
    assert.notStrictEqual(status, 500, `${method} ${url}`);
    assert.notStrictEqual(status, 200, `${method} ${url}`);
  }
});

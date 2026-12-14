// Administrators and developers also see every user's sequences, files and figures in a project.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const buildSequences = require('./sequenceRoutes');
const buildProjects = require('./projectRoutes');

const JOHAN = 2;
const links = [
  { id: 10, owner_id: 1, project_number: 1, mode: 'pulldown', science_project_id: 7, updated_at: null },
  { id: 11, owner_id: JOHAN, project_number: 4, mode: 'pulldown', science_project_id: 7, updated_at: null }
];
const sequences = [
  { id: 1, project_id: 10, role: 'bait', name: 'mine', source: 'upload', description: '', length: 10, copies: 1 },
  { id: 2, project_id: 11, role: 'bait', name: "Johan's", source: 'upload', description: '', length: 20, copies: 1 }
];

function fakeDb() {
  return {
    getConnection: async () => ({
      release: () => {},
      query: async (sql, params = []) => {
        if (/FROM alphapulldown_projects WHERE science_project_id = \? AND owner_id = \?/.test(sql)) return links.filter(l => l.owner_id === params[1]);
        if (/FROM alphapulldown_projects WHERE science_project_id = \?/.test(sql)) return links;
        if (/COUNT\(\*\) AS total FROM alphapulldown_project_sequences/.test(sql)) {
          return [{ total: sequences.filter(s => params.slice(0, links.length).includes(s.project_id) || params.includes(s.project_id)).length }];
        }
        if (/FROM alphapulldown_project_sequences s/.test(sql)) return sequences.filter(s => params.includes(s.project_id));
        if (/FROM alphapulldown_project_sequences WHERE project_id = \?/.test(sql)) return sequences.filter(s => s.project_id === params[0]);
        return [];
      }
    })
  };
}

async function start(t, workspaces) {
  const coreApi = {
    requirePage: () => (req, res, next) => next(),
    authenticateToken: (req, res, next) => { req.user = { id: Number(req.headers['x-user'] || 1), roles: [req.headers['x-role'] || 'user'] }; next(); },
    listUsers: async () => [{ id: JOHAN, username: 'jo', first_name: 'Johan', last_name: 'Berg' }],
    getModuleConfig: () => ({}),
    getUserWorkspacePath: async user => ({ active: true, path: workspaces[user.id] }),
    getUserWorkspacePathForUserId: async id => ({ active: true, path: workspaces[id] }),
    projects: { available: async () => true, access: async () => ({ ok: true, can_read: true, can_write: true, project: { title: 'P', number: 'P1' } }) },
    pool: fakeDb()
  };
  const app = express();
  app.use(express.json());
  app.use(buildSequences(coreApi));
  app.use(buildProjects(coreApi));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  return (url, { role = 'user', user = 1 } = {}) => fetch(`http://127.0.0.1:${server.address().port}${url}`, { headers: { 'x-role': role, 'x-user': String(user) } })
    .then(async res => ({ status: res.status, text: await res.text() })).then(r => ({ status: r.status, body: (() => { try { return JSON.parse(r.text); } catch (e) { return r.text; } })() }));
}

test('everybody who reads a project sees every user\'s sequences, files and figures in it', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-proj-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaces = { 1: path.join(root, 'one'), [JOHAN]: path.join(root, 'johan'), 3: path.join(root, 'three') };
  for (const w of Object.values(workspaces)) fs.mkdirSync(w, { recursive: true });
  // Johan's folder P4 holds his written protein list
  const dir = path.join(workspaces[JOHAN], 'module-AlphaPulldown', 'P4');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'baits.fasta'), '>x\nMK\n');
  const call = await start(t, workspaces);

  const staff = await call('/projects/7/sequences', { role: 'administrator' });
  assert.deepStrictEqual(staff.body.items.map(i => [i.name, i.ownerName || '']), [['mine', ''], ["Johan's", 'Johan Berg (jo)']]);
  assert.strictEqual(staff.body.total, 2);
  assert.deepStrictEqual((await call('/projects/7/sequences', { user: 1 })).body.items.map(i => i.name), ['mine', "Johan's"]);
  assert.deepStrictEqual((await call('/projects/7/sequences', { user: 3 })).body.items.map(i => i.name), ['mine', "Johan's"]);

  const files = await call('/projects/7/files', { role: 'developer' });
  assert.strictEqual(files.status, 200);
  assert.deepStrictEqual(files.body.others.map(o => [o.ownerName, o.files.filter(f => f.exists).map(f => f.name)]), [['Johan Berg (jo)', ['baits.fasta']]]);
  assert.deepStrictEqual((await call('/projects/7/files', { user: 1 })).body.others.map(o => o.ownerName), ['Johan Berg (jo)']);

  const download = await call(`/projects/7/files/baits.fasta?owner=${JOHAN}`, { role: 'administrator' });
  assert.strictEqual(download.status, 200);
  assert.match(download.body, />x/);
  assert.strictEqual((await call(`/projects/7/files/baits.fasta?owner=${JOHAN}`, { user: 3 })).status, 200);

  const stats = await call('/projects/7/stats', { role: 'administrator' });
  assert.strictEqual(stats.status, 200);
  assert.deepStrictEqual(stats.body.others.map(o => [o.ownerId, o.ownerName]), [[JOHAN, 'Johan Berg (jo)']]);
  assert.deepStrictEqual((await call('/projects/7/stats', { user: 3 })).body.others.map(o => o.ownerId), [1, JOHAN]);
});

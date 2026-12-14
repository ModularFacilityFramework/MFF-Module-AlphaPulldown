// Everybody who may read a project sees every user's work in it (user's order 14/12/2026); only the maker changes it.
// The routes run for real over a small fake database of two users' screens.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const buildScreens = require('./screenRunRoutes');
const buildModels = require('./modelRoutes');

const JOHAN = 2;
const screen = {
  id: 5, owner_id: JOHAN, project_id: 10, target_id: 1, list_id: 3, name: "Johan's screen", predictor: 'af3', created_at: new Date('2026-12-09T10:00:00Z'),
  patterns_json: '[]', options_json: '{}', max_residues: 1800, provenance_json: null, speed_ingested_at: null
};
const modelRun = { id: 9, screen_id: 5, owner_id: JOHAN, name: 'Johan models', engines_json: '[]', options_json: '{}', created_at: new Date(), cancelled_at: null };

function database(log) {
  return {
    getConnection: async () => ({
      release: () => {},
      query: async (sql, params = []) => {
        log.push([sql, params]);
        if (/FROM alphapulldown_screens WHERE id = \?/.test(sql)) return params[0] === 5 ? [screen] : [];
        if (/FROM alphapulldown_targets WHERE id = \?/.test(sql)) return [{ id: 1, project_id: 10, owner_id: JOHAN, status: 'confirmed' }];
        if (/FROM alphapulldown_screens WHERE target_id = \?/.test(sql)) {
          assert.ok(!/owner_id/.test(sql), 'reading is not filtered by who made it');
          return [screen];
        }
        if (/FROM alphapulldown_projects WHERE id = \?/.test(sql)) return [{ id: 10, owner_id: JOHAN, science_project_id: 7, project_number: 1 }];
        if (/FROM alphapulldown_model_runs WHERE id = \?/.test(sql)) return [modelRun];
        if (/FROM alphapulldown_model_runs WHERE screen_id = \?/.test(sql)) return [modelRun];
        return [];
      }
    })
  };
}

function appFor(t, workspace) {
  const log = [];
  const asked = [];
  const coreApi = {
    requirePage: () => (req, res, next) => next(),
    authenticateToken: (req, res, next) => {
      req.user = { id: Number(req.headers['x-user'] || 1), roles: [req.headers['x-role'] || 'user'] };
      next();
    },
    listUsers: async () => [{ id: JOHAN, username: 'jo', first_name: 'Johan', last_name: 'Berg' }],
    getModuleConfig: () => ({}),
    getUserWorkspacePath: async user => { asked.push(`own ${user.id}`); return { active: true, path: workspace }; },
    getUserWorkspacePathForUserId: async id => { asked.push(`owner ${id}`); return { active: true, path: workspace }; },
    projects: {
      available: async () => true,
      access: async () => ({ ok: true, can_read: true, can_write: true, project: { title: 'P', number: 'P1' } })
    },
    pool: database(log)
  };
  const app = express();
  app.use(express.json());
  app.use(buildScreens(coreApi));
  app.use(buildModels(coreApi));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  return new Promise(resolve => server.once('listening', () => resolve({
    asked,
    call: (method, url, { role = 'user', user = 1 } = {}) => fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method, headers: { 'x-role': role, 'x-user': String(user) }
    }).then(async res => ({ status: res.status, body: await res.json().catch(() => null) }))
  })));
}

test('anybody who reads the project reads another user\'s screen, as theirs to look at, not to change', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const { call, asked } = await appFor(t, workspace);
  for (const role of ['administrator', 'developer']) {
    const one = await call('GET', '/screens/5', { role });
    assert.strictEqual(one.status, 200, role);
    assert.strictEqual(one.body.name, "Johan's screen");
    assert.strictEqual(one.body.ownerName, 'Johan Berg (jo)');
    assert.strictEqual(one.body.mine, false);
    assert.strictEqual((await call('GET', '/screens/5/folds', { role })).status, 200);
  }
  assert.ok(asked.includes('owner 2'), "the files are looked for in the owner's workspace");
  assert.ok(!asked.includes('own 1'));
  // a member of the project, or anyone else core lets read it
  const other = await call('GET', '/screens/5', { role: 'user', user: 3 });
  assert.strictEqual(other.status, 200);
  assert.deepStrictEqual([other.body.mine, other.body.ownerName], [false, 'Johan Berg (jo)']);
  assert.strictEqual((await call('GET', '/screens/5/folds', { user: 3 })).status, 200);
  assert.strictEqual((await call('POST', '/screens/5/cancel', { user: 3 })).status, 403);
  // the owner sees it as theirs, with no owner named
  const owner = await call('GET', '/screens/5', { user: JOHAN });
  assert.strictEqual(owner.status, 200);
  assert.deepStrictEqual([owner.body.mine, owner.body.ownerName], [true, '']);
});

test('the list of a bait\'s screens holds everybody\'s for everybody who reads the project', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const { call } = await appFor(t, workspace);
  const staff = await call('GET', '/targets/1/screens', { role: 'administrator' });
  assert.deepStrictEqual(staff.body.screens.map(s => [s.name, s.ownerName]), [["Johan's screen", 'Johan Berg (jo)']]);
  assert.deepStrictEqual((await call('GET', '/targets/1/screens', { user: 3 })).body.screens.map(s => s.name), ["Johan's screen"]);
  assert.strictEqual((await call('GET', '/targets/1/screens', { user: JOHAN })).body.screens.length, 1);
});

test('only its maker, an administrator or a developer changes a screen or run; a member who only reads is refused', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const { call } = await appFor(t, workspace);
  for (const [method, url] of [['POST', '/screens/5/cancel'], ['POST', '/screens/5/resume'], ['DELETE', '/screens/5'], ['POST', '/models/9/cancel'], ['DELETE', '/models/9'], ['POST', '/models/9/retry']]) {
    const answer = await call(method, url, { user: 3 });
    assert.strictEqual(answer.status, 403, `${method} ${url}`);
    assert.match(answer.body.error || answer.body.message || '', /only its owner/);
    for (const role of ['administrator', 'developer']) {
      const staff = await call(method, url, { role, user: 3 });
      assert.notStrictEqual(staff.status, 403, `${role} ${method} ${url}`);
    }
  }
  const staff = await call('GET', '/screens/5', { role: 'administrator' });
  assert.deepStrictEqual([staff.body.mine, staff.body.canChange], [false, true]);
  assert.deepStrictEqual([(await call('GET', '/screens/5', { user: 3 })).body.canChange], [false]);
});

test('the modelling runs of another user\'s screen are read by everybody who reads the project', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'staff-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const { call } = await appFor(t, workspace);
  const list = await call('GET', '/screens/5/models', { role: 'developer' });
  assert.strictEqual(list.status, 200);
  assert.deepStrictEqual(list.body.runs.map(r => r.name), ['Johan models']);
  assert.strictEqual((await call('GET', '/models/9', { role: 'developer' })).status, 200);
  assert.deepStrictEqual((await call('GET', '/screens/5/models', { user: 3 })).body.runs.map(r => r.name), ['Johan models']);
});

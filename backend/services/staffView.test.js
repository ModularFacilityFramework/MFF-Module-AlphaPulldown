const test = require('node:test');
const assert = require('node:assert');
const view = require('./staffView');

const member = { user: { id: 22, roles: [] }, headers: { authorization: 'Bearer m' } };

test('anybody who reads a project reads everything in it, whoever made it', async () => {
  assert.deepStrictEqual(view.ownerClause(member), { sql: '', params: [] });
  assert.strictEqual(view.mayRead(member, { owner_id: 9 }), true);
  const conn = { query: async () => [{ id: 3, owner_id: 9 }, { id: 9, owner_id: 22 }] };
  assert.deepStrictEqual(await view.linkIdsFor(conn, member, { id: 9, science: { id: 6 } }), [3, 9]);
});

test('changing still belongs to the one who made it', () => {
  assert.throws(() => view.mustBeOwner(member, { owner_id: 9 }, 'change this run'), err => err.status === 403);
  assert.doesNotThrow(() => view.mustBeOwner(member, { owner_id: 22 }, 'change this run'));
});

test('a member\'s read of the owner\'s folder goes through the project, not his own storage', async () => {
  const storage = require('./projectStorage');
  const core = {
    getUserWorkspacePath: async () => ({ active: false, path: null, reason: 'forbidden' }),
    getUserWorkspacePathForUserId: async () => ({ active: false, path: null, reason: 'forbidden' }),
    getProjectWorkspace: async () => ({ active: true, path: '/ws/9', reason: null, owner_id: 9 })
  };
  const found = await storage.workspaceOfLink(core, member.user, { id: 3, owner_id: 9, project_number: 1, science_project_id: 6 }, { write: false });
  assert.strictEqual(found.path, '/ws/9');
});

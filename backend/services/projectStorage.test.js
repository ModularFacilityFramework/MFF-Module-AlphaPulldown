const test = require('node:test');
const assert = require('node:assert');
const storage = require('./projectStorage');

const active = path => ({ active: true, path, reason: null });
const off = { active: false, path: null, reason: 'forbidden' };

// core with a project 6 owned by user 9; user 22 is a member
function core({ own = {}, owner = active('/ws/9'), answer } = {}) {
  return {
    getUserWorkspacePath: async user => own[user.id] || off,
    getUserWorkspacePathForUserId: async id => (id === 9 ? owner : own[id] || off),
    getProjectWorkspace: answer === null ? undefined : async () => answer || { active: owner.active, path: owner.path, reason: owner.reason, owner_id: 9 }
  };
}

test('a link in its own storage keeps the old folder; one in the owner\'s sits under the project and the member', () => {
  assert.strictEqual(storage.linkDir('/ws/22', { owner_id: 22, project_number: 3 }), '/ws/22/module-AlphaPulldown/P3');
  assert.strictEqual(storage.linkDir('/ws/22', { owner_id: 22, project_number: 3, storage_user_id: 22, science_project_id: 6 }), '/ws/22/module-AlphaPulldown/P3');
  assert.strictEqual(storage.linkDir('/ws/9', { owner_id: 22, project_number: 3, storage_user_id: 9, science_project_id: 6 }), '/ws/9/module-AlphaPulldown/project-6/u22');
});

test('a member with no storage of their own is planned into the project owner\'s', async () => {
  const user = { id: 22 };
  const found = await storage.workspaceForWork(core(), user, { id: 6 }, null);
  assert.strictEqual(found.active, true);
  assert.strictEqual(found.path, '/ws/9');
  assert.strictEqual(found.storageUserId, 9);
  const link = { id: 1, owner_id: 22, project_number: 1, science_project_id: 6 };
  const again = await storage.workspaceForWork(core(), user, { id: 6 }, link);
  assert.strictEqual(again.path, '/ws/9');
  assert.strictEqual(storage.linkDir(again.path, storage.plannedLink(link, again)), '/ws/9/module-AlphaPulldown/project-6/u22');
});

test('a member with storage of their own keeps working in it; the owner always does', async () => {
  // a link made earlier, in their own storage, stays there while it works
  const link = { id: 1, owner_id: 22, project_number: 1, science_project_id: 6, storage_user_id: null };
  const member = await storage.workspaceForWork(core({ own: { 22: active('/ws/22') } }), { id: 22 }, { id: 6 }, link);
  assert.strictEqual(member.path, '/ws/22');
  // a first link in somebody else's project is made in the owner's storage, whatever the member has
  const first = await storage.workspaceForWork(core({ own: { 22: active('/ws/22') } }), { id: 22 }, { id: 6 }, null);
  assert.strictEqual(first.path, '/ws/9');
  const owner = await storage.workspaceForWork(core({ own: { 9: active('/ws/9') } }), { id: 9 }, { id: 6 }, null);
  assert.strictEqual(owner.path, '/ws/9');
});

test('when the owner has no storage the work is refused and the owner is named', async () => {
  const answer = { active: false, path: null, reason: 'forbidden', owner_id: 9 };
  const found = await storage.workspaceForWork(core({ answer }), { id: 22 }, { id: 6 }, null);
  assert.strictEqual(found.active, false);
  assert.match(storage.unavailableText(found, { mine: false }), /owner of this project/);
  assert.match(storage.unavailableText(found, { mine: true }), /not available for this user/);
});

test('with an older core, or an owner core does not name yet, the caller\'s own storage is used as before', async () => {
  const none = await storage.workspaceForWork(core({ answer: null }), { id: 22 }, { id: 6 }, null);
  assert.strictEqual(none.active, false);
  assert.strictEqual(none.reason, 'forbidden');
  const unnamed = await storage.workspaceForWork(core({ answer: { active: false, path: null, reason: 'no_owner' } }), { id: 22 }, { id: 6 }, null);
  assert.strictEqual(unnamed.reason, 'forbidden');
});

test('a link made in the owner\'s storage is read there even after the project is handed over', async () => {
  const link = { id: 1, owner_id: 22, project_number: 1, science_project_id: 6, storage_user_id: 9 };
  // the project now belongs to user 14: core answers with that owner's folder, the files are still the first owner's
  const moved = core({ answer: { active: true, path: '/ws/14', reason: null, owner_id: 14 } });
  const found = await storage.workspaceOfLink(moved, { id: 22 }, link, { write: false });
  assert.strictEqual(found.path, '/ws/9');
  const same = await storage.workspaceOfLink(core(), { id: 22 }, link, { write: true });
  assert.strictEqual(same.path, '/ws/9');
});

test('somebody else\'s link in their own storage is read from their workspace', async () => {
  const link = { id: 2, owner_id: 31, project_number: 1, science_project_id: 6 };
  const found = await storage.workspaceOfLink(core({ own: { 31: active('/ws/31') } }), { id: 1 }, link);
  assert.strictEqual(found.path, '/ws/31');
});

const science = require('./scienceProjects');

// a connection holding one table of links
function links(rows) {
  const log = [];
  return {
    log,
    async query(sql, params) {
      log.push([sql.replace(/\s+/g, ' ').trim(), params]);
      if (/^SELECT \* FROM alphapulldown_projects WHERE science_project_id = \? AND owner_id = \?/.test(sql)) return rows.filter(r => r.science_project_id === params[0] && r.owner_id === params[1]);
      if (/^INSERT INTO alphapulldown_projects/.test(sql)) {
        rows.push({ id: rows.length + 1, owner_id: params[0], project_number: 1, science_project_id: params[2], storage_user_id: params[3] });
        return { affectedRows: 1 };
      }
      return { affectedRows: 1 };
    }
  };
}

test('a member\'s first link in a shared project keeps its files in the owner\'s storage', async () => {
  const conn = links([]);
  const link = await science.linkForWork(core(), conn, { id: 22 }, { id: 6, title: 'Kinases' });
  assert.strictEqual(link.storage_user_id, 9);
  assert.strictEqual(link.owner_id, 22);
});

test('the owner\'s own link, and a member with storage of their own, stay in their own storage', async () => {
  const owner = await science.linkForWork(core({ own: { 9: active('/ws/9') } }), links([]), { id: 9 }, { id: 6, title: 'Kinases' });
  assert.strictEqual(owner.storage_user_id, null);
  const rows = [{ id: 5, owner_id: 22, project_number: 1, science_project_id: 6, storage_user_id: null }];
  const kept = await science.linkForWork(core({ own: { 22: active('/ws/22') } }), links(rows), { id: 22 }, { id: 6, title: 'Kinases' });
  assert.strictEqual(kept.storage_user_id, null);
});

test('an earlier link of a member with no storage moves to the owner\'s, so nothing is lost', async () => {
  const rows = [{ id: 5, owner_id: 22, project_number: 1, science_project_id: 6, storage_user_id: null }];
  const conn = links(rows);
  const link = await science.linkForWork(core(), conn, { id: 22 }, { id: 6, title: 'Kinases' });
  assert.strictEqual(link.storage_user_id, 9);
  assert.ok(conn.log.some(([sql, p]) => /^UPDATE alphapulldown_projects SET storage_user_id/.test(sql) && p[0] === 9 && p[1] === 5));
});

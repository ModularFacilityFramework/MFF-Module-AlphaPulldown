const test = require('node:test');
const assert = require('node:assert');
const lists = require('./candidateLists');

const row = (id, target, name, accessions, extra = {}) => ({
  id, target_id: target, name, upid: 'UP1', release_name: '2026_01', subset: 'all',
  definition_json: JSON.stringify({ outside: extra.outside || [] }),
  result_json: JSON.stringify({ proteome: { sha256: extra.sha || 'aa' }, rows: accessions.map(accession => ({ accession })) })
});

test('lists that say the same thing are one, whatever they are called or who saved them', () => {
  assert.strictEqual(lists.contentKey(row(1, 1, 'a', ['P2', 'P1'])), lists.contentKey(row(2, 2, 'b', ['P1', 'P2'])));
  assert.notStrictEqual(lists.contentKey(row(1, 1, 'a', ['P1'])), lists.contentKey(row(2, 1, 'a', ['P1', 'P2'])));
  assert.notStrictEqual(lists.contentKey(row(1, 1, 'a', ['P1'])), lists.contentKey(row(2, 1, 'a', ['P1'], { sha: 'bb' })));
  assert.notStrictEqual(lists.contentKey(row(1, 1, 'a', ['P1'])), lists.contentKey(row(2, 1, 'a', ['P1'], { outside: [{ name: 'X' }] })));
});

test('the oldest of identical lists is kept and the rest merged into it', () => {
  const { merge, rename } = lists.plan([row(5, 2, 'kinases', ['P1', 'P2']), row(3, 1, 'kinases', ['P2', 'P1']), row(9, 1, 'other', ['P9'])]);
  assert.deepStrictEqual(merge, [{ from: 5, into: 3 }]);
  assert.deepStrictEqual(rename, []);
});

test('two different lists with one name keep both, the later one named after its bait', () => {
  const baits = new Map([[1, 'Bait A'], [2, 'Bait B']]);
  const { merge, rename } = lists.plan([row(1, 1, 'Membrane', ['P1']), row(2, 2, 'membrane', ['P2'])], baits);
  assert.deepStrictEqual(merge, []);
  assert.deepStrictEqual(rename, [{ id: 2, name: 'membrane (Bait B)' }]);
  const long = lists.plan([row(1, 1, 'x'.repeat(100), ['P1']), row(2, 2, 'x'.repeat(100), ['P2'])], baits);
  assert.ok(long.rename[0].name.length <= lists.NAME_MAX && long.rename[0].name.endsWith('(Bait B)'));
});

// A connection that answers like the tables would
function fakeConn(listRows, baits) {
  const log = [];
  return {
    log,
    async query(sql, params) {
      log.push([sql.replace(/\s+/g, ' ').trim().slice(0, 60), params]);
      if (/^UPDATE alphapulldown_candidate_lists l/.test(sql.trim())) return { affectedRows: listRows.length };
      if (/FROM alphapulldown_candidate_lists WHERE science_project_id/.test(sql)) return listRows;
      if (/FROM alphapulldown_targets t/.test(sql)) return baits;
      return { affectedRows: 1 };
    }
  };
}

test('a project takes its baits\' lists in, merges the identical ones and points screens at the kept one', async () => {
  const conn = fakeConn([row(1, 1, 'A', ['P1']), row(2, 2, 'A', ['P1']), row(3, 2, 'B', ['P3'])], [{ id: 1, name: 'Bait 1' }, { id: 2, name: 'Bait 2' }]);
  const done = await lists.ensureProject(conn, 4);
  assert.deepStrictEqual(done, { adopted: 3, merged: 1, renamed: 0 });
  assert.ok(conn.log.some(([sql, p]) => /^UPDATE alphapulldown_screens SET list_id/.test(sql) && p[0] === 1 && p[1] === 2));
  assert.ok(conn.log.some(([sql, p]) => /^DELETE FROM alphapulldown_candidate_lists/.test(sql) && p[0] === 2));
});

test('nothing is merged when nothing new was taken in', async () => {
  const conn = fakeConn([], []);
  conn.query = async sql => (/^UPDATE/.test(sql.trim()) ? { affectedRows: 0 } : []);
  assert.deepStrictEqual(await lists.ensureProject(conn, 4), { adopted: 0, merged: 0, renamed: 0 });
});

test('a bait sees its project\'s lists of its own genome', () => {
  const inProject = lists.visible({ row: { id: 7, genome_upid: 'UP9' }, link: { science_project_id: 4 } });
  assert.deepStrictEqual(inProject.params, [4, 7, 'UP9']);
  assert.match(inProject.where, /science_project_id = \? OR l\.target_id = \?\) AND l\.upid = \?/);
  const alone = lists.visible({ row: { id: 7, genome_upid: 'UP9' }, link: { science_project_id: null } });
  assert.deepStrictEqual(alone.params, [7, 'UP9']);
});

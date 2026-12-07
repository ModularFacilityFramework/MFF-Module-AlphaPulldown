// The AlphaPulldown step (a bait screened against a saved list of candidates).
// First part: which proteins need features. The bait's chains and the list's
// candidates are written as the proteins of the user's feature run in that
// project (the run, its log and its statistics are the ones under
// /projects/:id/msa/...); a protein the shared library already has features
// for is found there and not done again.
const express = require('express');
const library = require('../services/libraryService');
const store = require('../services/libraryStore');
const service = require('../services/targetService');
const science = require('../services/scienceProjects');
const makeAccessTarget = require('../services/targetAccess');
const { screenRows, SOURCE } = require('../services/screenSequences');
const { makeHelpers, httpError } = require('../services/routeHelpers');
const { pageGate } = require('../services/pageGate');

const INSERT_AT_A_TIME = 400;

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const guard = [coreApi.authenticateToken, ...pageGate(coreApi, 'alphapulldown')];
  const { withConn } = makeHelpers(coreApi);
  const accessTarget = makeAccessTarget(coreApi);

  // POST /targets/:tid/screen/sequences { listId } - makes the proteins of the
  // bait and of that saved list the ones the feature run is about. The run
  // itself is started and followed under /projects/:id/msa (:id is the
  // Science project, in the answer as scienceProjectId).
  router.post('/targets/:tid/screen/sequences', ...guard, withConn('Failed to prepare the proteins', async (req, res, conn) => {
    const { row, access } = await accessTarget(conn, req, { write: true });
    if (row.status !== 'confirmed') throw httpError(409, 'Confirm the bait first.');
    const listId = Number((req.body || {}).listId);
    const lists = await conn.query('SELECT * FROM alphapulldown_candidate_lists WHERE id = ? AND target_id = ?', [listId, row.id]);
    const list = lists[0];
    if (!list) throw httpError(404, 'That list of candidates is not there.');
    const config = await library.loadConfig(conn);
    if (!config.configured) throw httpError(409, config.problem || 'The shared library folder is not set.');
    const proteome = await library.findProteome(conn, list.proteome_id);
    const saved = service.parseJson(list.result_json, {});
    if (!proteome || !saved.proteome || proteome.sha256 !== saved.proteome.sha256) {
      throw httpError(409, 'The proteome copy this list was made from is no longer in the library. Make the list again.');
    }
    const target = await service.loadFull(conn, row);
    const entries = await store.loadIndex(config.libraryDir, library.versionOf(proteome));
    const { rows, notFound } = screenRows({
      chains: target.chains,
      entries,
      candidates: Array.isArray(saved.rows) ? saved.rows : []
    });
    if (rows.filter(r => r.role === 'candidate').length === 0) throw httpError(409, 'The list has no candidates.');

    const project = await science.openOwnLink(coreApi, conn, { user: req.user, params: { id: access.id }, method: 'POST' });
    await conn.query('DELETE FROM alphapulldown_project_sequences WHERE project_id = ? AND source = ?', [project.id, SOURCE]);
    for (let at = 0; at < rows.length; at += INSERT_AT_A_TIME) {
      const part = rows.slice(at, at + INSERT_AT_A_TIME);
      await conn.query(
        `INSERT INTO alphapulldown_project_sequences (project_id, role, name, source, description, length, sequence, copies, proteome_id, accession)
         VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
        part.flatMap(r => [project.id, r.role, r.name, SOURCE, String(r.description || '').slice(0, 500), r.length, r.sequence, r.copies, r.inProteome ? proteome.id : null, r.accession])
      );
    }
    res.json({
      scienceProjectId: Number(access.id),
      baitChains: rows.filter(r => r.role === 'bait').length,
      candidates: rows.filter(r => r.role === 'candidate').length,
      ownSequences: rows.filter(r => !r.inProteome).length,
      notInProteome: notFound.length
    });
  }));

  return router;
};

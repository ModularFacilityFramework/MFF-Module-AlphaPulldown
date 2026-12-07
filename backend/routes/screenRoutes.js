// The AlphaPulldown step (a bait screened against a saved list of candidates).
// First part: which proteins need features. The bait's chains and the list's
// candidates are written as the proteins of the user's feature run in that
// project (the run, its log and its statistics are the ones under
// /projects/:id/msa/...); a protein the shared library already has features
// for is found there and not done again.
const express = require('express');
const science = require('../services/scienceProjects');
const makeScreenInput = require('../services/screenInput');
const { SOURCE } = require('../services/screenSequences');
const { makeHelpers } = require('../services/routeHelpers');
const { pageGate } = require('../services/pageGate');

const INSERT_AT_A_TIME = 400;

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const guard = [coreApi.authenticateToken, ...pageGate(coreApi, 'alphapulldown')];
  const { withConn } = makeHelpers(coreApi);
  const loadScreenInput = makeScreenInput(coreApi);

  // POST /targets/:tid/screen/sequences { listId } - makes the proteins of the
  // bait and of that saved list the ones the feature run is about. The run
  // itself is started and followed under /projects/:id/msa (:id is the
  // Science project, in the answer as scienceProjectId).
  router.post('/targets/:tid/screen/sequences', ...guard, withConn('Failed to prepare the proteins', async (req, res, conn) => {
    const { access, proteome, rows, notFound } = await loadScreenInput(conn, req, (req.body || {}).listId, { write: true });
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

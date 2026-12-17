// The size and time figures of a project (:id is a Science project). Projects
// themselves are Science's: they are listed, created and shared there and
// picked with core's project picker; this module has no routes for them.
const express = require('express');
const { sendFailure } = require('../services/httpError');
const science = require('../services/scienceProjects');
const { collectItems } = require('../services/scienceMove');
const { ITEM_TYPES } = require('../services/projectItems');
const { nameLookup } = require('../services/people');
const { newestFirst } = require('../services/newestFirst');

module.exports = function buildRouter(coreApi) {
  const router = express.Router();

  // GET /api/alphapulldown/projects/:id/runs - the feature and co-folding
  // runs of a Science project, whoever started them, as last seen (nothing is
  // refreshed or started here). Under the Project template: the caller's runs
  // that have no project (never other users', staff included).
  router.get('/projects/:id/runs', coreApi.authenticateToken, coreApi.requirePage('alphapulldown'), async (req, res) => {
    let conn;
    try {
      const access = await science.requireAccess(coreApi, req.user, req.params.id);
      conn = await coreApi.pool.getConnection();
      let found = [];
      if (access.isTemplate) {
        const old = science.oldWork(req.user);
        found = await collectItems(conn, old.where, old.params);
      } else {
        const links = await science.linksFor(conn, access.id);
        if (links.length > 0) found = await collectItems(conn, `project_id IN (${links.map(() => '?').join(', ')})`, links.map(l => l.id));
      }
      const name = await nameLookup(coreApi);
      res.json({
        runs: newestFirst(found.filter(item => item.type !== ITEM_TYPES.target))
          .map(item => ({ kind: item.type, id: item.id, title: item.title, state: item.status, ownerName: name(item.ownerId), createdAt: item.createdAt }))
      });
    } catch (err) {
      sendFailure(res, 'Failed to list the runs', err);
    } finally {
      if (conn) conn.release();
    }
  });

  return router;
};

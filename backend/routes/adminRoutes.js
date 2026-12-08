// The one question the screens ask to show an administration tab or button
// only to those it works for: the same role check as the administration routes.
const express = require('express');
const { ADMIN_ROLES } = require('../services/adminRoles');

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  router.get('/can-administer', coreApi.authenticateToken, coreApi.checkRole(ADMIN_ROLES), (req, res) => res.json({ canAdminister: true }));
  return router;
};

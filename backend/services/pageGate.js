// The server's side of a tab's visibility: the same people who see the tab may
// use its routes. Two rules, both the screen's too:
//  - core's page access for a page this module declares in its manifest
//    (Setup -> Preferences -> Access; open to everyone with the module unless
//    an administrator narrows it);
//  - this module's own Page Access tab: staff always, others only with a role
//    granted for the page.
const { sendFailure } = require('./httpError');

// core's useRoles().canManageUsers, which is what the screen goes by
const SEES_ALL = ['developer', 'administrator', 'facility_manager', 'facility_staff'];

// core: false for a right that is not a page core knows of.
// callers: modules whose calls for their users are decided by their own page
// right (core marks such a call req.delegatedFrom), so this one does not apply.
function pageGate(coreApi, pageKey, { core = true, callers = [] } = {}) {
  const own = async (req, res, next) => {
    try {
      if (callers.includes(req.delegatedFrom)) return next();
      const roles = (req.user && req.user.roles) || [];
      if (roles.some(role => SEES_ALL.includes(role))) return next();
      const conn = await coreApi.pool.getConnection();
      let rows;
      try {
        rows = await conn.query('SELECT role FROM alphapulldown_page_access WHERE page_key = ?', [pageKey]);
      } finally {
        conn.release();
      }
      if (rows.some(r => roles.includes(r.role))) return next();
      return res.status(403).json({ error: 'You do not have access to this page.' });
    } catch (err) {
      return sendFailure(res, 'Failed to check page access', err);
    }
  };
  return core && typeof coreApi.requirePage === 'function' ? [coreApi.requirePage(pageKey), own] : [own];
}

module.exports = { pageGate, SEES_ALL };

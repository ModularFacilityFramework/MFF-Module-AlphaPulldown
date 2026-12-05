// Which roles can see which of this module's tabs - staff (canManageUsers,
// checked frontend-side via coreApi.useRoles) always see every tab
// regardless of what's configured here; this only ever adds visibility for
// non-staff roles. Everything this module needs from core comes through
// coreApi - see docs/MFF-Core_module-core-api.md for the full contract.
const express = require('express');
const { sendFailure } = require('../services/httpError');
const { ADMIN_ROLES } = require('../services/adminRoles');

const KNOWN_PAGES = [
  { key: 'library', label: 'Library' },
  { key: 'precompute', label: 'Library: precompute features' },
  { key: 'databases', label: 'Genetic databases' },
  { key: 'target', label: 'Bait' },
  { key: 'baits', label: 'Candidates' },
  { key: 'alphapulldown', label: 'AlphaPulldown' },
  { key: 'modelling', label: 'Modelling (ABCFold)' },
  { key: 'summary', label: 'Summary' },
  { key: 'setup', label: 'Setup' }
];

module.exports = function buildRouter(coreApi) {
  const router = express.Router();

  // GET /api/alphapulldown/page-access - any authenticated user (the frontend
  // uses this to decide which tabs to even show). `roles` comes straight
  // from coreApi.listRoles() - the real, authoritative role list core
  // exposes (see docs/MFF-Core_module-core-api.md's coreApi contract) - never invented or
  // derived from req.user.roles.
  router.get('/page-access', coreApi.authenticateToken, async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const roles = await coreApi.listRoles();
      const rows = await conn.query('SELECT page_key, role FROM alphapulldown_page_access');
      const access = {};
      for (const page of KNOWN_PAGES) access[page.key] = [];
      for (const row of rows) {
        if (!access[row.page_key]) access[row.page_key] = [];
        access[row.page_key].push(row.role);
      }
      res.json({ pages: KNOWN_PAGES, roles, access });
    } catch (err) {
      sendFailure(res, 'Failed to fetch page access', err);
    } finally {
      conn.release();
    }
  });

  // Who may change page access: the one rule, asked by the tab and enforced on
  // the save. Other staff see the tab read-only.
  const mayEdit = coreApi.checkRole(ADMIN_ROLES);

  // the same answer for the module's other administration tabs and buttons
  router.get('/can-administer', coreApi.authenticateToken, mayEdit, (req, res) => res.json({ canAdminister: true }));

  router.get('/page-access/can-save', coreApi.authenticateToken, mayEdit, (req, res) => res.json({ canSave: true }));

  // PUT /api/alphapulldown/page-access - developers and administrators only,
  // replaces the whole table.
  // Requested roles are checked against coreApi.listRoles() - only real,
  // currently-valid role names ever get stored.
  router.put('/page-access', coreApi.authenticateToken, mayEdit, async (req, res) => {
    const { access } = req.body;
    if (!access || typeof access !== 'object') return res.status(400).json({ error: 'access object is required' });

    const conn = await coreApi.pool.getConnection();
    try {
      const validRoles = await coreApi.listRoles();
      await conn.beginTransaction();
      await conn.query('DELETE FROM alphapulldown_page_access');
      for (const page of KNOWN_PAGES) {
        const requestedRoles = Array.isArray(access[page.key]) ? access[page.key] : [];
        for (const role of requestedRoles) {
          if (!validRoles.includes(role)) continue;
          await conn.query('INSERT INTO alphapulldown_page_access (page_key, role) VALUES (?, ?)', [page.key, role]);
        }
      }
      await conn.commit();
      res.json({ success: true });
    } catch (err) {
      await conn.rollback();
      sendFailure(res, 'Failed to update page access', err);
    } finally {
      conn.release();
    }
  });

  return router;
};

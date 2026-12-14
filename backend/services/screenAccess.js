// Finding a screen of the caller and its folder: shared by the routes that run
// a screen and those that go on from its results.
const path = require('path');
const { isInside } = require('./projectPaths');
const storage = require('./projectStorage');
const science = require('./scienceProjects');
const { httpError } = require('./httpError');
const { mayRead, mustBeOwner, isOwner, mayChange } = require('./staffView');

const SCREEN_DIRNAME = 'screen';

module.exports = function makeScreenAccess(coreApi) {
  // :sid of the request; the screen must be the caller's (administrators and
  // developers may read every user's), in a project they can read (write:
  // change, which only its maker, an administrator or a developer may). `mine` says whose it is.
  async function screenOf(conn, req, { write = false } = {}) {
    const rows = await conn.query('SELECT * FROM alphapulldown_screens WHERE id = ?', [Number(req.params.sid)]);
    if (!rows[0] || !mayRead(req, rows[0])) throw httpError(404, 'Screen not found');
    if (write) mustBeOwner(req, rows[0], 'change this screen');
    const link = await science.linkById(conn, rows[0].project_id);
    if (!link || !link.science_project_id) throw httpError(404, 'Screen not found');
    const access = await science.requireAccess(coreApi, req.user, link.science_project_id, { write });
    return { screen: rows[0], link, access, mine: isOwner(req, rows[0]), canChange: mayChange(req, rows[0]) };
  }

  function screenPath(workspace, link, screen) {
    const base = path.join(storage.linkDir(workspace.path, link), SCREEN_DIRNAME);
    const dir = path.join(base, `screen-${screen.id}`);
    if (!isInside(base, dir) || dir === base) throw httpError(500, 'Run folder is outside the project');
    return dir;
  }

  return { screenOf, screenPath };
};

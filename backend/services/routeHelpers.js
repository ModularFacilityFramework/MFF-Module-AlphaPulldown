// Small helpers shared by the route files: a status-carrying error, handler
// wrappers with and without a database connection, and the two lookups every
// project route starts with.
const { httpError, sendFailure } = require('./httpError');
const { openOwnLink } = require('./scienceProjects');
const storage = require('./projectStorage');

function makeHelpers(coreApi) {
  // A connection for as long as `fn` needs one. Nothing slow that does not
  // use it (UniProt, another service) belongs inside.
  async function db(fn) {
    const conn = await coreApi.pool.getConnection();
    try {
      return await fn(conn);
    } finally {
      conn.release();
    }
  }

  // Wraps a handler: thrown httpError()s become their status, anything else a 500.
  function handle(failureMessage, handler) {
    return async (req, res) => {
      try {
        await handler(req, res);
      } catch (err) {
        sendFailure(res, failureMessage, err);
      }
    };
  }

  // The same for a handler that uses one connection throughout.
  function withConn(failureMessage, handler) {
    return handle(failureMessage, (req, res) => db(conn => handler(req, res, conn)));
  }

  // :id is a Science project; returns the caller's link row in it (reading
  // needs read access, anything else write access).
  async function requireProject(conn, req) {
    return openOwnLink(coreApi, conn, req);
  }

  // The storage the files of `link` are in (in a project, its owner's).
  async function requireWorkspace(req, link, { write = true } = {}) {
    const workspace = link ? await storage.workspaceOfLink(coreApi, req.user, link, { write }) : await coreApi.getUserWorkspacePath(req.user);
    if (!workspace.active) throw httpError(503, storage.unavailableText(workspace, { mine: !link || !storage.keepLinkInside(link) }));
    return workspace;
  }

  return { db, handle, withConn, requireProject, requireWorkspace };
}

module.exports = { httpError, makeHelpers };

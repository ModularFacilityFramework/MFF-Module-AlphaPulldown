// Everyone who may read a Science project sees all the AlphaPulldown work in
// it (screens, runs, results, files), whoever made it: the project's access,
// checked by core, is the only gate for reading (user's order 14/12/2026).
// Administrators and developers read every project. Seeing is all it is: what
// changes or starts something stays with the user who made it.
const science = require('./scienceProjects');
const storage = require('./projectStorage');
const { httpError } = require('./httpError');

// administrator and developer (the same two roles as for old projects)
const seesAll = user => science.isStaff(user);

const isOwner = (req, row) => Number(row.owner_id) === Number(req.user.id);

// May this person read the row? Anybody who reads its project: the routes check
// that (requireAccess) before they come here.
const mayRead = () => true;

// Who may change or stop it: the user who made it, and administrators and
// developers, who act on every user's items (user's standing rule 14/12/2026).
const mayChange = (req, row) => isOwner(req, row) || seesAll(req.user);

// Refuses what only its maker, an administrator or a developer may do.
function mustBeOwner(req, row, what) {
  if (!mayChange(req, row)) throw httpError(403, `This belongs to another user, so only its owner, an administrator or a developer can ${what}.`);
}

// Nothing is filtered by who made it: whoever reads the project reads it all.
function ownerClause() {
  return { sql: '', params: [] };
}

// What the Slurm and ABCFold wrappers take as a token: the caller's own, or
// for staff reading another user's work, the owner's identity ({ asUser }),
// which core only lets this module use for the calls that read.
function tokenFor(req, ownerId) {
  return Number(ownerId) === Number(req.user.id) ? req.headers.authorization : { asUser: Number(ownerId) };
}

// The workspace the owner's files are in.
async function workspaceFor(coreApi, req, ownerId) {
  if (Number(ownerId) === Number(req.user.id)) return coreApi.getUserWorkspacePath(req.user);
  return coreApi.getUserWorkspacePathForUserId(Number(ownerId));
}

// One module call with either kind of token.
function callWithToken(coreApi, token, moduleId, method, path, opts) {
  if (token && typeof token === 'object' && token.asUser) return coreApi.callModuleAsUser(token.asUser, moduleId, method, path, opts);
  return coreApi.callModule(token, moduleId, method, path, opts);
}

// Ids of the link rows of the work in the open Science project (every member's
// link in it: the project's work, whoever made it, never another project's).
async function linkIdsFor(conn, req, project) {
  const links = await science.linksFor(conn, project.science.id);
  return links.length ? links.map(l => l.id) : [project.id];
}

// The project (link row) a run is in, for reading it: the caller's own, or for
// somebody else's run (staff) the owner's, never writable. With the token to
// ask Slurm and ABCFold about it, and the workspace its files are in.
async function placeOf(coreApi, conn, req, project, row) {
  // a run is in the link it was made under, which may not be the one open now
  const own = Number(row.project_id) === Number(project.id);
  const link = own ? project : await science.linkById(conn, row.project_id);
  if (isOwner(req, row)) {
    return { project: own ? project : { ...link, name: project.name, science: project.science }, req, workspace: await storage.workspaceOfLink(coreApi, req.user, link, { write: true }), mine: true, canChange: true };
  }
  return {
    project: { ...link, name: project.name, science: { ...project.science, canWrite: false } },
    req: { ...req, headers: { ...req.headers, authorization: tokenFor(req, row.owner_id) } },
    workspace: await storage.workspaceOfLink(coreApi, req.user, link, { write: false }),
    mine: false,
    canChange: seesAll(req.user)
  };
}

module.exports = { linkIdsFor, placeOf, seesAll, isOwner, mayChange, mayRead, mustBeOwner, ownerClause, tokenFor, workspaceFor, callWithToken };

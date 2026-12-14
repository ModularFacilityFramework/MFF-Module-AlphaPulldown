// Where the files of a project are kept. User's order (14/12/2026): the storage
// that is checked and written to for work in a project is the PROJECT OWNER's,
// never the storage of the people it is shared with; only work outside any
// project uses the caller's own.
//
// Rows stay one link per user and Science project (alphapulldown_projects), so
// what each member did stays separate. A link records whose storage its files
// are in (storage_user_id, the owner's user id when the link was made: a hand
// over of the project later does not move files, so it is read from the link,
// never looked up again). With storage_user_id empty, or the link's own user,
// the files are in that user's workspace, as they always were, in P<n>. With
// another user's id they are in that user's workspace, in
// module-AlphaPulldown/project-<science project>/u<link user>/.
const path = require('path');
const { MODULE_DIRNAME, projectDir } = require('./projectPaths');

const OWN = 'Workspace storage is not available for this user.';
const OWNERS = 'The owner of this project has no workspace storage, so there is nowhere to keep its files. Ask an administrator.';

const sameUser = (a, b) => Number(a) === Number(b);

// The folder of a link's files inside the workspace it is in.
function linkDir(workspacePath, link) {
  const elsewhere = link.storage_user_id && !sameUser(link.storage_user_id, link.owner_id) && link.science_project_id;
  if (!elsewhere) return projectDir(workspacePath, link.project_number);
  return path.join(workspacePath, MODULE_DIRNAME, `project-${Number(link.science_project_id)}`, `u${Number(link.owner_id)}`);
}

const keepLinkInside = link => !!link.storage_user_id && !sameUser(link.storage_user_id, link.owner_id);

// Core's answer for a Science project's storage: { ownerId, workspace } or null
// when core cannot say (an older core, the owner not known yet), in which case
// work stays in the caller's own storage as before.
async function storageOf(coreApi, user, scienceId, { write = true } = {}) {
  if (typeof coreApi.getProjectWorkspace !== 'function' || !scienceId) return null;
  let answer;
  try {
    answer = await coreApi.getProjectWorkspace(user, Number(scienceId), { forReading: !write });
  } catch (err) {
    return null;
  }
  if (!answer || !answer.owner_id) return null;
  return {
    ownerId: Number(answer.owner_id),
    workspace: { active: !!answer.active, path: answer.path || null, reason: answer.active ? null : (answer.reason || 'unavailable') }
  };
}

// The workspace that holds the files of `link`, for what `user` is doing.
// write: the caller will change something.
async function workspaceOfLink(coreApi, user, link, { write = false } = {}) {
  if (keepLinkInside(link)) {
    const found = await storageOf(coreApi, user, link.science_project_id, { write });
    if (found && sameUser(found.ownerId, link.storage_user_id)) return found.workspace;
    // the project has since been handed over: the files are where they were put
    return coreApi.getUserWorkspacePathForUserId(Number(link.storage_user_id));
  }
  if (sameUser(link.owner_id, user.id)) return coreApi.getUserWorkspacePath(user);
  // another user's own folders in a project the caller reads: core hands over the
  // project owner's workspace to those who may read the project
  if (link.science_project_id) {
    const found = await storageOf(coreApi, user, link.science_project_id, { write });
    if (found && found.workspace.active && sameUser(found.ownerId, link.owner_id)) return found.workspace;
  }
  return coreApi.getUserWorkspacePathForUserId(Number(link.owner_id));
}

// For work that may have no link yet (a first preview): where the caller's
// files will go. The caller's own storage when it works; otherwise, in a
// project whose owner is another person, the owner's.
// The answer says storageUserId when the files will go in the owner's storage
// and the link (if there is one) does not say so yet: the link takes it when
// the caller next changes something (linkForWork), so a plan made now names the
// same folders the run will use.
async function workspaceForWork(coreApi, user, access, link, { write = true } = {}) {
  if (link && (keepLinkInside(link) || !sameUser(link.owner_id, user.id))) return workspaceOfLink(coreApi, user, link, { write });
  const own = await coreApi.getUserWorkspacePath(user);
  // a link already made in the caller's own storage stays there while that works (linkForWork says the same)
  if (link && own.active) return own;
  const found = await storageOf(coreApi, user, access.id, { write });
  if (found && !sameUser(found.ownerId, user.id)) return { ...found.workspace, storageUserId: found.ownerId };
  return own;
}

// The link as its files will be found: with the owner's storage when a plan
// made by workspaceForWork says so.
const plannedLink = (link, workspace) => (link && workspace.storageUserId && !link.storage_user_id ? { ...link, storage_user_id: workspace.storageUserId } : link);

// A refusal text for a workspace that is not active.
function unavailableText(workspace, { mine = true } = {}) {
  if (workspace && workspace.reason === 'forbidden' && !mine) return OWNERS;
  return OWN;
}

module.exports = { plannedLink, linkDir, keepLinkInside, storageOf, workspaceOfLink, workspaceForWork, unavailableText, OWN, OWNERS };

// The bait (code name: target) named by :tid in a request path, with its link
// row (whose work it is) and what the caller may do in its project. Who may see
// or change a bait is who may see or change its Science project; a bait of a
// project from before the move to Science can only be read, by its owner or
// staff. Used by the bait routes and the candidate routes.
const service = require('./targetService');
const science = require('./scienceProjects');
const { isAdministrator } = require('./roles');
const { httpError } = require('./httpError');

module.exports = function makeAccessTarget(coreApi) {
  return async function accessTarget(conn, req, { write = false } = {}) {
    const row = await service.findById(conn, req.params.tid);
    if (!row) throw httpError(404, 'Bait not found');
    const link = (await science.linkById(conn, row.project_id)) || { id: row.project_id, owner_id: row.owner_id, name: 'an old project', science_project_id: null };
    if (!link.science_project_id) {
      if (Number(link.owner_id) !== Number(req.user.id) && !isAdministrator(req.user)) throw httpError(404, 'Bait not found');
      if (write) throw httpError(403, science.NOT_MOVED);
      return { row, link, access: { id: null, number: '', title: link.name, archived: false, isTemplate: false, canRead: true, canWrite: false, reason: science.NOT_MOVED } };
    }
    try {
      return { row, link, access: await science.requireAccess(coreApi, req.user, link.science_project_id, { write }) };
    } catch (err) {
      if (err.status === 404) throw httpError(404, 'Bait not found');
      throw err;
    }
  };
};

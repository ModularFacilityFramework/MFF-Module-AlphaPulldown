// What a screen is made of, read from the bait and its saved list of
// candidates: the rows of proteins (bait chains and candidates) the screen
// needs. Shared by the route that makes them the feature run's proteins and
// by the routes that plan and start a screen, so they cannot disagree.
const library = require('./libraryService');
const store = require('./libraryStore');
const service = require('./targetService');
const makeAccessTarget = require('./targetAccess');
const { screenRows } = require('./screenSequences');
const { httpError } = require('./httpError');
const candidateLists = require('./candidateLists');

module.exports = function makeScreenInput(coreApi) {
  const accessTarget = makeAccessTarget(coreApi);

  // { row, access, config, proteome, list, rows, notFound }. write: the caller
  // will change something in the project.
  return async function loadScreenInput(conn, req, listId, { write = false } = {}) {
    const { row, access, link } = await accessTarget(conn, req, { write });
    if (row.status !== 'confirmed') throw httpError(409, 'Confirm the bait first.');
    // a list of the bait's project, made for its genome
    const found = candidateLists.visible({ row, link });
    const lists = await conn.query(`SELECT l.* FROM alphapulldown_candidate_lists l ${found.where} AND l.id = ?`, [...found.params, Number(listId)]);
    const list = lists[0];
    if (!list) throw httpError(404, 'That list of candidates is not there.');
    const config = await library.loadConfig(conn);
    if (!config.configured) throw httpError(409, config.problem || 'The shared library folder is not set.');
    const proteome = await library.findProteome(conn, list.proteome_id);
    const saved = service.parseJson(list.result_json, {});
    if (!proteome || !saved.proteome || proteome.sha256 !== saved.proteome.sha256) {
      throw httpError(409, 'The proteome copy this list was made from is no longer in the library. Make the list again.');
    }
    const target = await service.loadFull(conn, row);
    const entries = await store.loadIndex(config.libraryDir, library.versionOf(proteome));
    const { rows, notFound } = screenRows({
      chains: target.chains,
      entries,
      candidates: Array.isArray(saved.rows) ? saved.rows : [],
      outside: (service.parseJson(list.definition_json, {}) || {}).outside
    });
    if (rows.filter(r => r.role === 'candidate').length === 0) throw httpError(409, 'The list has no candidates.');
    return { row, target, access, config, proteome, list, rows, notFound };
  };
};

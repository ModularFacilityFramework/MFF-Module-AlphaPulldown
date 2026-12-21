// The Candidates tab's backend: from the confirmed bait's genome (its proteome
// in the shared library) to a saved list of proteins to screen against it.
// Who may read or change a bait's candidates is who may read or change the
// bait (its Science project); the tab's own access rule applies on top.
const express = require('express');
const library = require('../services/libraryService');
const libraryStore = require('../services/libraryStore');
const annotationStore = require('../services/annotationStore');
const service = require('../services/targetService');
const makeAccessTarget = require('../services/targetAccess');
const filters = require('../services/candidateFilters');
const msaMethods = require('../services/msaMethods');
const exporter = require('../services/candidateExport');
const { loadModel, baitAnchors } = require('../services/candidateModel');
const { LOCATION_CHOICES } = require('../services/uniprotAnnotation');
const { splitOfRelease } = require('../services/proteinSets');
const { makeHelpers, httpError } = require('../services/routeHelpers');

const candidateLists = require('../services/candidateLists');

const MAX_LISTS = 200;
const NAME_MAX = candidateLists.NAME_MAX;

function listSummary(row) {
  return {
    madeFor: row.made_for || '',
    madeForId: row.target_id === null || row.target_id === undefined ? null : Number(row.target_id),
    id: Number(row.id),
    name: row.name,
    ownerId: Number(row.owner_id),
    proteomeId: Number(row.proteome_id),
    upid: row.upid,
    release: row.release_name,
    entries: row.entries,
    reviewed: row.reviewed,
    unreviewed: row.unreviewed,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const guard = [coreApi.authenticateToken, coreApi.requirePage('baits')];
  const { db, handle } = makeHelpers(coreApi);
  const accessTarget = makeAccessTarget(coreApi);

  // The confirmed bait of :tid, as the caller may use it, with its chains.
  async function confirmedBait(req, { write = false } = {}) {
    return db(async conn => {
      const { row, access, link } = await accessTarget(conn, req, { write });
      if (row.status !== 'confirmed') throw httpError(409, 'Confirm the bait first.');
      if (!row.genome_upid) throw httpError(409, 'The bait has no genome.');
      const target = await service.loadFull(conn, row);
      const signature = service.signatureOf({ chains: target.chains, genomeUpid: row.genome_upid });
      return { row, link, access, target, signature };
    });
  }

  async function configured(conn) {
    const config = await library.loadConfig(conn);
    if (!config.configured) throw httpError(503, config.problem || 'The shared library folder is not set.');
    return config;
  }

  // The library's copies of a proteome: one per release, the full set when it
  // is held.
  async function versionRows(conn, upid) {
    const rows = await conn.query('SELECT * FROM alphapulldown_library_proteomes WHERE upid = ?', [upid]);
    const byRelease = new Map();
    for (const row of rows) {
      const group = byRelease.get(row.release_name) || [];
      group.push(row);
      byRelease.set(row.release_name, group);
    }
    return [...byRelease.values()]
      .map(group => ({ row: group.find(r => r.subset === 'all') || group[0], group }))
      // newest release first; of one release, one sequence per gene first
      .sort((a, b) => {
        const x = a.row.release_name;
        const y = b.row.release_name;
        if (x.replace(/i$/, '') !== y.replace(/i$/, '')) return x.replace(/i$/, '') < y.replace(/i$/, '') ? 1 : -1;
        return x.length - y.length;
      });
  }

  // The library row asked for, which must be a copy of the bait's genome.
  async function proteomeOf(conn, upid, id) {
    const row = await library.findProteome(conn, Number(id) || 0);
    if (!row || row.upid !== upid) throw httpError(404, "That copy of the bait's proteome is no longer in the library.");
    return row;
  }

  function annotationState(libraryDir, version, record) {
    const job = annotationStore.jobOf(libraryDir, version);
    if (job && job.state === 'running') return { state: 'running', phase: job.phase };
    if (!record) return job ? { state: 'failed', error: job.error } : { state: 'none' };
    return {
      state: 'ready',
      fetchedAt: record.fetchedAt,
      assembly: record.assembly,
      genome: { status: record.genome.status, reason: record.genome.reason || '' },
      uniprot: { status: record.uniprot.status, reason: record.uniprot.reason || '', release: record.uniprot.release || '' }
    };
  }

  function describeVersion({ row, group }, annotation) {
    const meta = library.parseMetadata(row.metadata_json);
    const split = splitOfRelease(group.map(g => ({ subset: g.subset, entries: g.entries })), meta);
    return {
      proteomeId: Number(row.id),
      organism: row.organism,
      release: row.release_name,
      releaseDate: row.release_date,
      isoforms: row.release_name.endsWith('i'),
      subset: row.subset,
      entries: row.entries,
      reviewed: split.reviewed,
      unreviewed: split.unreviewed,
      annotation
    };
  }

  // What a result is made from, kept with a saved list.
  function origin(row, model) {
    const record = model.record;
    return {
      proteome: {
        proteomeId: Number(row.id), upid: row.upid, organism: row.organism, release: row.release_name,
        releaseDate: row.release_date, subset: row.subset, isoforms: row.release_name.endsWith('i'), sha256: row.sha256
      },
      annotation: record
        ? {
          fetchedAt: record.fetchedAt,
          assembly: record.assembly,
          genome: { status: record.genome.status },
          uniprot: { status: record.uniprot.status, release: record.uniprot.release || '' }
        }
        : null
    };
  }

  async function evaluateFor(req, { write = false } = {}) {
    const bait = await confirmedBait(req, { write });
    const body = req.body || {};
    const { config, row } = await db(async conn => {
      const config = await configured(conn);
      return { config, row: await proteomeOf(conn, bait.row.genome_upid, body.proteomeId) };
    });
    const model = await loadModel(config.libraryDir, row);
    const anchors = baitAnchors(model, bait.target.chains);
    const result = filters.evaluate(model, body.definition, anchors.map(a => a.accession).filter(Boolean));
    const used = new Set(result.anchors);
    const byAccession = new Map(anchors.map(a => [a.accession, a]));
    const chosen = [...used].map(accession => byAccession.get(accession)
      || { ...baitAnchors(model, [{ label: '', accession, sequence: '' }])[0], basis: 'chosen' });
    return { bait, config, row, model, result: { ...origin(row, model), ...result, anchors: chosen } };
  }

  // GET /targets/:tid/candidates - the proteome copies to pick from, how far
  // their annotation is, and the saved lists.
  router.get('/targets/:tid/candidates', ...guard, handle('Failed to read the candidates', async (req, res) => {
    const bait = await confirmedBait(req);
    const data = await db(async conn => {
      const config = await library.loadConfig(conn);
      const versions = config.configured ? await versionRows(conn, bait.row.genome_upid) : [];
      const lists = await visibleLists(conn, bait);
      return { config, versions, lists };
    });
    const versions = [];
    for (const version of data.versions) {
      const id = library.versionOf(version.row);
      const record = await annotationStore.readRecord(data.config.libraryDir, id).catch(() => null);
      versions.push(describeVersion(version, annotationState(data.config.libraryDir, id, record)));
    }
    res.json({
      genome: { upid: bait.row.genome_upid, organism: bait.row.genome_organism || '' },
      problem: data.config.configured ? '' : data.config.problem || 'The shared library folder is not set.',
      readOnly: !bait.access.canWrite,
      versions,
      lists: data.lists.map(row => ({ ...listSummary(row), baitChanged: Number(row.target_id) === Number(bait.row.id) && row.bait_signature !== bait.signature })),
      locationChoices: LOCATION_CHOICES,
      maxRows: filters.MAX_ROWS
    });
  }));

  // POST /targets/:tid/candidates/annotation { proteomeId, again } - fetches
  // the genome annotation and UniProt's table into the library, in the
  // background.
  router.post('/targets/:tid/candidates/annotation', ...guard, handle('Failed to start the annotation download', async (req, res) => {
    const bait = await confirmedBait(req, { write: true });
    const { config, row } = await db(async conn => ({
      config: await configured(conn),
      row: await proteomeOf(conn, bait.row.genome_upid, (req.body || {}).proteomeId)
    }));
    const version = library.versionOf(row);
    const record = await annotationStore.readRecord(config.libraryDir, version).catch(() => null);
    // "again": only for a part that was unavailable, never over a good record
    const incomplete = !!record && (record.genome.status !== 'ok' || record.uniprot.status !== 'ok');
    if (!record || (incomplete && (req.body || {}).again)) annotationStore.start(config.libraryDir, version, { force: !!record });
    res.json(annotationState(config.libraryDir, version, await annotationStore.readRecord(config.libraryDir, version).catch(() => null)));
  }));

  // GET /targets/:tid/candidates/proteome/:pid - which proteins are the bait's
  // own on this copy, and how many could be placed on the genome.
  router.get('/targets/:tid/candidates/proteome/:pid', ...guard, handle('Failed to read the proteome', async (req, res) => {
    const bait = await confirmedBait(req);
    const { config, row } = await db(async conn => ({ config: await configured(conn), row: await proteomeOf(conn, bait.row.genome_upid, req.params.pid) }));
    const model = await loadModel(config.libraryDir, row);
    res.json({
      anchors: baitAnchors(model, bait.target.chains),
      split: model.split,
      entries: model.entries.length,
      hasGenome: !!model.genome,
      hasAnnotation: model.annotation.size > 0,
      placement: model.placement,
      replicons: model.genome ? model.genome.replicons.map(r => ({ id: r.id, length: r.length, circular: r.circular, genes: r.genes.length })) : []
    });
  }));

  // GET /targets/:tid/candidates/proteome/:pid/search?kind=terms|proteins&q= -
  // the annotation terms, or the proteins, found by a few letters.
  router.get('/targets/:tid/candidates/proteome/:pid/search', ...guard, handle('The search failed', async (req, res) => {
    const bait = await confirmedBait(req);
    const { config, row } = await db(async conn => ({ config: await configured(conn), row: await proteomeOf(conn, bait.row.genome_upid, req.params.pid) }));
    const model = await loadModel(config.libraryDir, row);
    const q = String(req.query.q || '').slice(0, 200);
    if (req.query.kind === 'terms') return res.json({ terms: filters.suggestTerms(model, q) });
    return res.json({ proteins: filters.searchProteins(model, q) });
  }));

  // The alignment sets (jackhmmer, MMseqs2) each protein of a list already has in the shared store, with the date each was made.
  async function withSets(libraryDir, rows, sequences) {
    const sets = libraryDir ? await msaMethods.setsOfProteins(libraryDir, rows.map(r => ({ key: r.accession, sequence: sequences.get(r.accession) || '' }))).catch(() => new Map()) : new Map();
    return rows.map(r => ({ ...r, msaSets: sets.get(r.accession) || { jackhmmer: null, mmseqs2: null } }));
  }

  // POST /targets/:tid/candidates/evaluate { proteomeId, definition }
  router.post('/targets/:tid/candidates/evaluate', ...guard, handle('Failed to apply the filters', async (req, res) => {
    const { result, bait, model, config } = await evaluateFor(req);
    res.json({
      ...result,
      total: result.rows.length,
      rows: await withSets(config.libraryDir, result.rows.slice(0, filters.MAX_ROWS), sequencesOf(model)),
      methods: exporter.methodsText(result, bait.target.name)
    });
  }));

  function send(res, name, format, result, sequences, baitName) {
    if (format === 'fasta') {
      res.json({ fileName: exporter.fileName(name, 'fasta'), type: 'text/x-fasta', content: exporter.toFasta(result.rows, sequences) });
    } else if (format === 'csv') {
      res.json({ fileName: exporter.fileName(name, 'csv'), type: 'text/csv', content: exporter.toCsv(result.rows) });
    } else if (format === 'methods') {
      res.json({ fileName: exporter.fileName(`${name} methods`, 'txt'), type: 'text/plain', content: `${exporter.methodsText(result, baitName)}\n` });
    } else {
      throw httpError(400, 'The format must be csv, fasta or methods.');
    }
  }

  function sequencesOf(model) {
    return new Map(model.entries.map(e => [e.accession, e.sequence]));
  }

  // POST /targets/:tid/candidates/export { proteomeId, definition, format, name }
  router.post('/targets/:tid/candidates/export', ...guard, handle('Failed to export the list', async (req, res) => {
    const { result, bait, model } = await evaluateFor(req);
    send(res, String((req.body || {}).name || bait.target.name), (req.body || {}).format, result, sequencesOf(model), bait.target.name);
  }));

  // The lists this bait may use: its project's (made for its genome), by name.
  // Lists saved before they belonged to a project are taken into it first.
  async function visibleLists(conn, bait) {
    const sid = Number(bait.link && bait.link.science_project_id) || 0;
    if (sid) await candidateLists.ensureProject(conn, sid);
    const found = candidateLists.visible(bait);
    return conn.query(
      `SELECT l.id, l.target_id, l.owner_id, l.name, l.proteome_id, l.upid, l.release_name, l.entries, l.reviewed, l.unreviewed, l.bait_signature, l.created_at, l.updated_at,
              t.name AS made_for
         FROM alphapulldown_candidate_lists l LEFT JOIN alphapulldown_targets t ON t.id = l.target_id ${found.where} ORDER BY l.name`,
      found.params
    );
  }

  async function findList(conn, bait, id) {
    const found = candidateLists.visible(bait);
    const rows = await conn.query(
      `SELECT l.*, t.name AS made_for FROM alphapulldown_candidate_lists l LEFT JOIN alphapulldown_targets t ON t.id = l.target_id ${found.where} AND l.id = ?`,
      [...found.params, Number(id) || 0]
    );
    if (!rows[0]) throw httpError(404, 'That list no longer exists.');
    return rows[0];
  }

  function listName(body) {
    const name = String((body || {}).name || '').replace(/\s+/g, ' ').trim();
    if (!name) throw httpError(400, 'Give the list a name.');
    if (name.length > NAME_MAX) throw httpError(400, `The name may have at most ${NAME_MAX} characters.`);
    return name;
  }

  // Evaluates and stores a list: a new one, or in place of `existing`.
  async function save(req, res, existingId) {
    const name = listName(req.body);
    const { result, bait, row } = await evaluateFor(req, { write: true });
    const final = result.steps.find(s => s.key === 'final');
    const outsideCount = ((result.definition || {}).outside || []).length;
    if (final.count === 0 && outsideCount === 0) throw httpError(400, 'The list is empty: switch on a filter, paste ids or add proteins first.');
    if (final.count > filters.MAX_ROWS) throw httpError(400, `The list has ${final.count.toLocaleString('en-GB')} proteins; a saved list holds at most ${filters.MAX_ROWS.toLocaleString('en-GB')}. Narrow it further.`);
    const { definition, ...kept } = result;
    const values = [name, row.id, row.upid, row.release_name, row.subset, final.count + outsideCount, final.reviewed, final.unreviewed, bait.signature, JSON.stringify(definition), JSON.stringify(kept)];
    const id = await db(async conn => {
      // names are unique in the project, whatever the genome
      const sid = Number(bait.link && bait.link.science_project_id) || 0;
      const scope = sid ? '(science_project_id = ? OR target_id = ?)' : 'target_id = ?';
      const scopeParams = sid ? [sid, bait.row.id] : [bait.row.id];
      const clash = await conn.query(`SELECT id FROM alphapulldown_candidate_lists WHERE ${scope} AND name = ? AND id <> ?`, [...scopeParams, name, existingId || 0]);
      if (clash.length) throw httpError(409, sid ? 'This project already has a list with that name.' : 'This bait already has a list with that name.');
      if (existingId) {
        const old = await findList(conn, bait, existingId);
        // the list changes for every bait that uses it; a screen already run keeps what it recorded.
        // bait_signature is about the bait the list was made on, so only that bait changes it
        await conn.query(
          `UPDATE alphapulldown_candidate_lists SET name = ?, proteome_id = ?, upid = ?, release_name = ?, subset = ?, entries = ?, reviewed = ?, unreviewed = ?,
             bait_signature = IF(target_id = ?, ?, bait_signature), definition_json = ?, result_json = ?, updated_at = NOW() WHERE id = ?`,
          [values[0], values[1], values[2], values[3], values[4], values[5], values[6], values[7], bait.row.id, values[8], values[9], values[10], Number(old.id)]
        );
        return Number(existingId);
      }
      const count = await conn.query(`SELECT COUNT(*) AS n FROM alphapulldown_candidate_lists WHERE ${scope}`, scopeParams);
      if (Number(count[0].n) >= MAX_LISTS) throw httpError(400, `${sid ? 'A project' : 'A bait'} can have at most ${MAX_LISTS} lists.`);
      const made = await conn.query(
        `INSERT INTO alphapulldown_candidate_lists
           (target_id, owner_id, name, proteome_id, upid, release_name, subset, entries, reviewed, unreviewed, bait_signature, definition_json, result_json, science_project_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [bait.row.id, req.user.id, ...values, sid || null]
      );
      return Number(made.insertId);
    });
    await db(conn => service.addEvent(conn, bait.row.id, req.user.id, 'candidates_saved', { list: id, name, count: final.count + outsideCount }));
    res.json({ id });
  }

  router.post('/targets/:tid/candidate-lists', ...guard, handle('Failed to save the list', (req, res) => save(req, res, null)));
  router.put('/targets/:tid/candidate-lists/:lid', ...guard, handle('Failed to save the list', (req, res) => save(req, res, Number(req.params.lid) || -1)));

  // GET /targets/:tid/candidate-lists/:lid - a saved list as it was saved.
  router.get('/targets/:tid/candidate-lists/:lid', ...guard, handle('Failed to read the list', async (req, res) => {
    const bait = await confirmedBait(req);
    const row = await db(conn => findList(conn, bait, req.params.lid));
    const result = exporter.storedResult(row);
    // the sets are looked up in the proteome copy the list was made from, when it is still there
    let rows = result.rows;
    try {
      const { config, proteome } = await db(async conn => ({ config: await configured(conn), proteome: await library.findProteome(conn, row.proteome_id) }));
      if (proteome && result.proteome && proteome.sha256 === result.proteome.sha256) {
        const entries = await libraryStore.loadIndex(config.libraryDir, library.versionOf(proteome));
        rows = await withSets(config.libraryDir, rows, new Map(entries.map(e => [e.accession, e.sequence])));
      }
    } catch (err) {
      rows = result.rows;
    }
    res.json({
      ...listSummary(row),
      baitChanged: Number(row.target_id) === Number(bait.row.id) && row.bait_signature !== bait.signature,
      result: { ...result, rows, total: result.rows.length, methods: exporter.methodsText(result, bait.target.name) }
    });
  }));

  // GET /targets/:tid/candidate-lists/:lid/export?format=csv|fasta|methods
  router.get('/targets/:tid/candidate-lists/:lid/export', ...guard, handle('Failed to export the list', async (req, res) => {
    const bait = await confirmedBait(req);
    const row = await db(conn => findList(conn, bait, req.params.lid));
    const result = exporter.storedResult(row);
    let sequences = new Map();
    if (req.query.format === 'fasta') {
      const { config, proteome } = await db(async conn => ({ config: await configured(conn), proteome: await library.findProteome(conn, row.proteome_id) }));
      if (!proteome || !result.proteome || proteome.sha256 !== result.proteome.sha256) {
        throw httpError(409, 'The proteome copy this list was made from is no longer in the library, so its sequences cannot be exported. The CSV still can.');
      }
      const entries = await libraryStore.loadIndex(config.libraryDir, library.versionOf(proteome));
      sequences = new Map(entries.map(e => [e.accession, e.sequence]));
    }
    send(res, row.name, req.query.format, result, sequences, bait.target.name);
  }));

  router.delete('/targets/:tid/candidate-lists/:lid', ...guard, handle('Failed to delete the list', async (req, res) => {
    const bait = await confirmedBait(req, { write: true });
    await db(async conn => {
      const row = await findList(conn, bait, req.params.lid);
      await conn.query('DELETE FROM alphapulldown_candidate_lists WHERE id = ?', [row.id]);
      await service.addEvent(conn, bait.row.id, req.user.id, 'candidates_deleted', { list: Number(row.id), name: row.name });
    });
    res.json({ success: true });
  }));

  return router;
};

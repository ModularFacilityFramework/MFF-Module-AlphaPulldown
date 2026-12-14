// The Sequences tab's backend: UniProt search, browsing the shared library's
// proteomes, adding/removing a project's proteins, and writing the FASTA and
// protein-list files AlphaPulldown reads. Every project query is scoped to
// req.user.id. Everything this module needs from core comes through coreApi
// (see docs/MFF-Core_module-core-api.md).
const express = require('express');
const { sendFailure } = require('../services/httpError');
const path = require('path');
const { rolesForMode } = require('../services/sequenceStats');
const storage = require('../services/projectStorage');
const workspaceFiles = require('../services/workspaceFiles');
const { openOwnLink, linksFor } = require('../services/scienceProjects');
const { seesAll } = require('../services/staffView');
const { nameLookup } = require('../services/people');
const fasta = require('../services/fastaTools');
const uniprot = require('../services/uniprotClient');
const libraryStore = require('../services/libraryStore');
const library = require('../services/libraryService');
const { filterEntries, summarize } = require('../services/proteomeIndex');

const MAX_SEQUENCES_PER_PROJECT = 25000;
const MAX_PASTE_CHARS = 2000000;
const MAX_ACCESSIONS_PER_REQUEST = 500;
const MAX_PROTEOME_ACCESSIONS = 5000;
const MAX_REMOVE_IDS = 5000;
const MAX_REPORTED_PROBLEMS = 100;
const MAX_COPIES = 50;
const INSERT_BATCH = 500;
const SOURCES = ['paste', 'uniprot', 'proteome'];

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function intParam(value, fallback, min, max) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function fileNamesFor(mode) {
  return mode === 'pulldown'
    ? ['baits.fasta', 'candidates.fasta', 'baits.txt', 'candidates.txt']
    : ['proteins.fasta', 'proteins.txt'];
}

// rows: [{ role, name, sequence, copies }] in insertion order.
function renderFiles(mode, rows) {
  if (mode === 'pulldown') {
    const baits = rows.filter(r => r.role === 'bait');
    const candidates = rows.filter(r => r.role === 'candidate');
    return [
      { name: 'baits.fasta', content: fasta.formatFasta(baits) },
      { name: 'candidates.fasta', content: fasta.formatFasta(candidates) },
      { name: 'baits.txt', content: fasta.formatList(baits) },
      { name: 'candidates.txt', content: fasta.formatList(candidates) }
    ];
  }
  return [
    { name: 'proteins.fasta', content: fasta.formatFasta(rows) },
    { name: 'proteins.txt', content: fasta.formatList(rows) }
  ];
}

function normalizeFilter(filter) {
  const f = filter || {};
  const q = typeof f.q === 'string' ? f.q.slice(0, 200) : '';
  const minLen = Math.max(0, parseInt(f.minLen, 10) || 0);
  const maxLenParsed = parseInt(f.maxLen, 10);
  return { q, minLen, maxLen: Number.isNaN(maxLenParsed) || maxLenParsed <= 0 ? Infinity : maxLenParsed };
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const auth = coreApi.authenticateToken;
  // core's page check: read for a GET, write for anything else (module.manifest.json readRoutes lists the POSTs that only look)
  const page = keys => coreApi.requirePage(keys);

  // Wraps a handler that needs a database connection: releases it, and turns
  // thrown httpError()s into their status and anything else into a 500.
  function withConn(failureMessage, handler) {
    return async (req, res) => {
      const conn = await coreApi.pool.getConnection();
      try {
        await handler(req, res, conn);
      } catch (err) {
        sendFailure(res, failureMessage, err);
      } finally {
        conn.release();
      }
    };
  }

  // Wraps a handler that only talks to UniProt or the disk.
  function plain(failureMessage, handler) {
    return async (req, res) => {
      try {
        await handler(req, res);
      } catch (err) {
        sendFailure(res, failureMessage, err);
      }
    };
  }

  // :id is a Science project; returns the caller's link row in it (reading
  // needs read access, anything else write access).
  async function requireProject(conn, req) {
    return openOwnLink(coreApi, conn, req);
  }

  // The storage the files of this link are in (in a project, its owner's).
  async function requireWorkspace(req, link, { write = true } = {}) {
    const workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write });
    if (!workspace.active) throw httpError(503, storage.unavailableText(workspace, { mine: !storage.keepLinkInside(link) }));
    return workspace;
  }

  // UniProt being down or unreachable is the server's problem, not the
  // user's request being wrong.
  async function fromUniprot(call) {
    try {
      return await call();
    } catch (err) {
      throw httpError(502, `UniProt could not be reached: ${err.message}`);
    }
  }

  // ---- UniProt ----------------------------------------------------------

  router.get('/uniprot/search', auth, page(['alphapulldown', 'target', 'baits']), plain('UniProt search failed', async (req, res) => {
    const q = String(req.query.q || '').trim();
    const organism = String(req.query.organism || '').trim();
    if (!q) throw httpError(400, 'q is required');
    if (q.length > 200 || organism.length > 100) throw httpError(400, 'Search text is too long');
    // reviewed=both (the bait's chain search): reviewed first, then unreviewed, with the totals of each
    if (req.query.reviewed === 'both') return res.json(await fromUniprot(() => uniprot.searchProteinsBoth({ query: q, organism })));
    const results = await fromUniprot(() => uniprot.searchProteins({ query: q, organism, reviewedOnly: req.query.reviewed !== '0' }));
    res.json({ results });
  }));

  router.get('/uniprot/proteomes', auth, page(['alphapulldown', 'target', 'baits']), plain('Proteome search failed', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw httpError(400, 'q is required');
    if (q.length > 200) throw httpError(400, 'Search text is too long');
    res.json({ results: await fromUniprot(() => uniprot.searchProteomes({ query: q })) });
  }));

  // ---- Proteomes of the shared library ----------------------------------

  // Browsing reads the library's one copy; nothing is downloaded or kept per user.
  async function requireProteome(conn, id) {
    const config = await library.loadConfig(conn);
    if (!config.configured) throw httpError(503, config.problem || 'The shared library folder is not set.');
    const row = await library.findProteome(conn, id);
    if (!row) throw httpError(404, 'This proteome is not in the library');
    return { config, row };
  }

  async function loadProteomeIndex(config, row) {
    try {
      return await libraryStore.loadIndex(config.libraryDir, library.versionOf(row));
    } catch (err) {
      if (err.code === 'ENOENT') throw httpError(404, 'The library has no file for this proteome');
      throw err;
    }
  }

  router.get('/library/proteomes/:id/entries', auth, page(['alphapulldown', 'target', 'baits']), withConn('Failed to read proteome', async (req, res, conn) => {
    const { config, row } = await requireProteome(conn, req.params.id);
    const index = await loadProteomeIndex(config, row);
    const filtered = filterEntries(index, normalizeFilter({ q: req.query.q, minLen: req.query.minLen, maxLen: req.query.maxLen }));
    const page = intParam(req.query.page, 1, 1, 1000000);
    const limit = intParam(req.query.limit, 50, 1, 200);
    res.json({ total: filtered.length, page, limit, items: filtered.slice((page - 1) * limit, page * limit).map(summarize) });
  }));

  // ---- A project's sequences --------------------------------------------

  // The caller's sequences in the project; administrators and developers see
  // every user's (each with its owner's name), read-only.
  router.get('/projects/:id/sequences', auth, page('alphapulldown'), withConn('Failed to list sequences', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const everyone = seesAll(req.user);
    const links = everyone ? await linksFor(conn, project.science.id) : [];
    const ids = everyone && links.length ? links.map(l => l.id) : [project.id];
    const where = [`s.project_id IN (${ids.map(() => '?').join(', ')})`];
    const params = [...ids];
    if (req.query.role) {
      if (!rolesForMode(project.mode).includes(req.query.role)) throw httpError(400, 'Unknown role for this project');
      where.push('s.role = ?');
      params.push(req.query.role);
    }
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      where.push('(s.name LIKE ? OR s.description LIKE ?)');
      params.push(like, like);
    }
    const page = intParam(req.query.page, 1, 1, 1000000);
    const limit = intParam(req.query.limit, 50, 1, 200);
    const [{ total }] = await conn.query(`SELECT COUNT(*) AS total FROM alphapulldown_project_sequences s WHERE ${where.join(' AND ')}`, params);
    const rows = await conn.query(
      `SELECT s.id, s.role, s.name, s.source, s.description, s.length, s.copies, s.project_id FROM alphapulldown_project_sequences s
       WHERE ${where.join(' AND ')} ORDER BY s.id LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    const owners = new Map(links.map(l => [Number(l.id), Number(l.owner_id)]));
    const name = everyone ? await nameLookup(coreApi) : null;
    const items = rows.map(({ project_id: link, ...item }) => {
      const owner = owners.get(Number(link));
      return everyone && owner && owner !== Number(req.user.id) ? { ...item, mine: false, ownerName: name(owner) } : item;
    });
    res.json({ total, page, limit, items });
  }));


  // Turns a request body into candidate entries ({ name, description,
  // sequence, length, errors[] }) plus problems found on the way.
  async function collectEntries(conn, req, body, problems) {
    if (body.source === 'paste') {
      if (typeof body.text !== 'string' || !body.text.trim()) throw httpError(400, 'text is required');
      if (body.text.length > MAX_PASTE_CHARS) throw httpError(400, 'Too much text in one request');
      const records = fasta.parseFasta(body.text);
      if (records.length === 0) throw httpError(400, 'No sequences found in the text');
      return records.map((record, i) => fasta.buildEntry(record, `sequence_${i + 1}`));
    }

    if (body.source === 'uniprot') {
      const requested = [...new Set((Array.isArray(body.accessions) ? body.accessions : []).map(a => String(a).trim().toUpperCase()).filter(Boolean))];
      if (requested.length === 0) throw httpError(400, 'accessions is required');
      if (requested.length > MAX_ACCESSIONS_PER_REQUEST) throw httpError(400, `At most ${MAX_ACCESSIONS_PER_REQUEST} accessions at a time`);
      const valid = requested.filter(a => uniprot.ACCESSION.test(a));
      requested.filter(a => !uniprot.ACCESSION.test(a)).forEach(a => problems.push({ name: a, reason: 'not a valid UniProt accession' }));
      if (valid.length === 0) return [];
      const text = await fromUniprot(() => uniprot.fetchFasta(valid));
      const entries = fasta.parseFasta(text).map(record => fasta.buildEntry(record, ''));
      const found = new Set(entries.map(e => e.name.toUpperCase()));
      valid.filter(a => !found.has(a)).forEach(a => problems.push({ name: a, reason: 'UniProt has no entry with this accession' }));
      return entries;
    }

    if (body.source === 'proteome') {
      if (!Number.isInteger(Number(body.proteomeId)) || Number(body.proteomeId) < 1) throw httpError(400, 'proteomeId is required');
      const { config, row } = await requireProteome(conn, body.proteomeId);
      const index = await loadProteomeIndex(config, row);
      let selected;
      if (Array.isArray(body.accessions)) {
        if (body.accessions.length > MAX_PROTEOME_ACCESSIONS) throw httpError(400, `Select at most ${MAX_PROTEOME_ACCESSIONS} proteins by hand; use a filter for more`);
        const wanted = new Set(body.accessions.map(String));
        selected = index.filter(e => wanted.has(e.accession));
      } else if (body.filter) {
        selected = filterEntries(index, normalizeFilter(body.filter));
      } else {
        throw httpError(400, 'accessions or filter is required');
      }
      return selected.map(e => ({
        name: fasta.sanitizeName(e.accession),
        description: e.description.slice(0, 500),
        sequence: e.sequence,
        length: e.length,
        proteomeId: Number(row.id),
        accession: e.accession,
        errors: fasta.validateSequence(e.sequence)
      }));
    }

    throw httpError(400, `source must be one of ${SOURCES.join(', ')}`);
  }

  // POST /api/alphapulldown/projects/:id/sequences
  //   { role, source: 'paste', text }
  //   { role, source: 'uniprot', accessions: [...] }
  //   { role, source: 'proteome', upid, reviewedOnly, accessions: [...] | filter: { q, minLen, maxLen } }
  // Entries that cannot be added (bad residues, too short, already in the
  // list) are reported back, not treated as a failure of the whole request.
  router.post('/projects/:id/sequences', auth, page('alphapulldown'), withConn('Failed to add sequences', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const body = req.body || {};
    if (!rolesForMode(project.mode).includes(body.role)) {
      throw httpError(400, `role must be one of ${rolesForMode(project.mode).join(', ')} for this project`);
    }

    const problems = [];
    const entries = await collectEntries(conn, req, body, problems);

    const valid = [];
    entries.forEach(entry => {
      if (entry.errors.length > 0) problems.push({ name: entry.name || '(no name)', reason: entry.errors.join('; ') });
      else valid.push(entry);
    });

    const existing = new Set(
      (await conn.query('SELECT name FROM alphapulldown_project_sequences WHERE project_id = ? AND role = ?', [project.id, body.role])).map(r => r.name)
    );
    const fresh = [];
    fasta.uniqueNames(valid).forEach(entry => {
      if (existing.has(entry.name)) problems.push({ name: entry.name, reason: 'already in this list' });
      else fresh.push(entry);
    });

    const [{ total }] = await conn.query('SELECT COUNT(*) AS total FROM alphapulldown_project_sequences WHERE project_id = ?', [project.id]);
    if (total + fresh.length > MAX_SEQUENCES_PER_PROJECT) {
      throw httpError(400, `A project holds at most ${MAX_SEQUENCES_PER_PROJECT.toLocaleString()} sequences (it has ${total}, this would add ${fresh.length})`);
    }

    if (fresh.length > 0) {
      await conn.beginTransaction();
      try {
        for (let i = 0; i < fresh.length; i += INSERT_BATCH) {
          const batch = fresh.slice(i, i + INSERT_BATCH);
          await conn.query(
            `INSERT INTO alphapulldown_project_sequences (project_id, role, name, source, description, length, sequence, proteome_id, accession)
             VALUES ${batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
            batch.flatMap(e => [project.id, body.role, e.name, body.source, e.description || null, e.length, e.sequence, e.proteomeId || null, e.accession || null])
          );
        }
        await conn.query('UPDATE alphapulldown_projects SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [project.id]);
        await conn.commit();
      } catch (err) {
        await conn.rollback();
        throw err;
      }
    }

    res.status(201).json({ added: fresh.length, skippedCount: problems.length, skipped: problems.slice(0, MAX_REPORTED_PROBLEMS) });
  }));

  // PATCH /api/alphapulldown/projects/:id/sequences/:seqId - { copies }
  router.patch('/projects/:id/sequences/:seqId', auth, page('alphapulldown'), withConn('Failed to update sequence', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const copies = Number((req.body || {}).copies);
    if (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) throw httpError(400, `copies must be a whole number from 1 to ${MAX_COPIES}`);
    const result = await conn.query(
      'UPDATE alphapulldown_project_sequences SET copies = ? WHERE id = ? AND project_id = ?',
      [copies, req.params.seqId, project.id]
    );
    if (result.affectedRows === 0) throw httpError(404, 'Sequence not found');
    await conn.query('UPDATE alphapulldown_projects SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [project.id]);
    res.json({ success: true });
  }));

  // POST /api/alphapulldown/projects/:id/sequences/remove - { ids } | { role } | { all: true }
  // POST rather than DELETE-with-a-body, which some proxies drop.
  router.post('/projects/:id/sequences/remove', auth, page('alphapulldown'), withConn('Failed to remove sequences', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const body = req.body || {};
    let result;
    if (Array.isArray(body.ids)) {
      const ids = body.ids.map(Number).filter(Number.isInteger);
      if (ids.length === 0 || ids.length > MAX_REMOVE_IDS) throw httpError(400, `ids must hold 1 to ${MAX_REMOVE_IDS} sequence ids`);
      result = await conn.query(
        `DELETE FROM alphapulldown_project_sequences WHERE project_id = ? AND id IN (${ids.map(() => '?').join(', ')})`,
        [project.id, ...ids]
      );
    } else if (body.role) {
      if (!rolesForMode(project.mode).includes(body.role)) throw httpError(400, 'Unknown role for this project');
      result = await conn.query('DELETE FROM alphapulldown_project_sequences WHERE project_id = ? AND role = ?', [project.id, body.role]);
    } else if (body.all === true) {
      result = await conn.query('DELETE FROM alphapulldown_project_sequences WHERE project_id = ?', [project.id]);
    } else {
      throw httpError(400, 'Send ids, role or all');
    }
    await conn.query('UPDATE alphapulldown_projects SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [project.id]);
    res.json({ removed: result.affectedRows });
  }));

  // ---- The files AlphaPulldown reads ------------------------------------

  // workspace: whose files they are (the caller's own when left out).
  async function describeFiles(req, project, workspaceOf) {
    const names = fileNamesFor(project.mode);
    const workspace = workspaceOf || await storage.workspaceOfLink(coreApi, req.user, project, { write: false });
    if (!workspace.active) {
      return { workspace: { active: false, reason: workspace.reason }, dir: null, files: names.map(name => ({ name, exists: false })), projectUpdatedAt: project.updated_at };
    }
    const dir = storage.linkDir(workspace.path, project);
    const files = [];
    for (const name of names) {
      try {
        const stat = await workspaceFiles.stat(workspace.path, path.join(dir, name));
        files.push(stat.isFile() ? { name, exists: true, size: stat.size, modified: stat.mtime } : { name, exists: false });
      } catch (err) {
        if (err.code !== 'ENOENT' && !err.outsideWorkspace) throw err;
        files.push({ name, exists: false });
      }
    }
    return { workspace: { active: true }, dir, files, projectUpdatedAt: project.updated_at };
  }

  router.get('/projects/:id/files', auth, page('alphapulldown'), withConn('Failed to list project files', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const own = await describeFiles(req, project);
    if (!seesAll(req.user)) return res.json(own);
    // administrators and developers also get every other user's folder of the project, to read
    const name = await nameLookup(coreApi);
    const others = [];
    for (const link of await linksFor(conn, project.science.id)) {
      if (Number(link.owner_id) === Number(req.user.id)) continue;
      others.push({ ownerId: Number(link.owner_id), ownerName: name(link.owner_id), ...(await describeFiles(req, link, await storage.workspaceOfLink(coreApi, req.user, link, { write: false }))) });
    }
    return res.json({ ...own, others });
  }));

  // POST /api/alphapulldown/projects/:id/files - (re)writes every file for
  // the project's current sequences.
  router.post('/projects/:id/files', auth, page('alphapulldown'), withConn('Failed to write project files', async (req, res, conn) => {
    const project = await requireProject(conn, req);
    const workspace = await requireWorkspace(req, project);
    const rows = await conn.query(
      'SELECT role, name, sequence, copies FROM alphapulldown_project_sequences WHERE project_id = ? ORDER BY id',
      [project.id]
    );
    if (project.mode === 'pulldown') {
      if (!rows.some(r => r.role === 'bait') || !rows.some(r => r.role === 'candidate')) {
        throw httpError(400, 'Add at least one bait and one candidate first');
      }
    } else if (rows.length === 0) {
      throw httpError(400, 'Add at least one sequence first');
    }

    const dir = storage.linkDir(workspace.path, project);
    await workspaceFiles.mkdir(workspace.path, dir);
    for (const file of renderFiles(project.mode, rows)) {
      await workspaceFiles.writeFile(workspace.path, path.join(dir, file.name), file.content);
    }
    res.json(await describeFiles(req, project));
  }));

  // GET /api/alphapulldown/projects/:id/files/:name - only the fixed file
  // names this module writes can be fetched, never an arbitrary path.
  // ?owner=<user id> (administrators and developers): that user's file of the project
  router.get('/projects/:id/files/:name', auth, page('alphapulldown'), withConn('Failed to download file', async (req, res, conn) => {
    let project = await requireProject(conn, req);
    let workspace;
    const owner = Number(req.query.owner);
    if (req.query.owner !== undefined && owner !== Number(req.user.id)) {
      if (!seesAll(req.user)) throw httpError(404, 'File not found');
      const link = (await linksFor(conn, project.science.id)).find(l => Number(l.owner_id) === owner);
      if (!link) throw httpError(404, 'File not found');
      project = link;
      workspace = await storage.workspaceOfLink(coreApi, req.user, link, { write: false });
      if (!workspace.active) throw httpError(503, storage.OWN);
    }
    if (!fileNamesFor(project.mode).includes(req.params.name)) throw httpError(404, 'File not found');
    if (!workspace) workspace = await requireWorkspace(req, project, { write: false });
    let content;
    try {
      content = await workspaceFiles.readFile(workspace.path, path.join(storage.linkDir(workspace.path, project), req.params.name));
    } catch (err) {
      if (err.outsideWorkspace) throw err;
      throw httpError(404, 'File has not been written yet');
    }
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}"`);
    res.type('text/plain').send(content);
  }));

  return router;
};

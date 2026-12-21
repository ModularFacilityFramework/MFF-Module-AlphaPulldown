// The shared library's backend: which proteomes it holds and what each one is
// (everyone), searching UniProt's proteomes and describing one before it is
// taken (everyone), downloading one into the library in the background
// (everyone - it is one shared copy per UniProt release, so a repeat costs
// nothing), removing one and the feature set tag (staff). The library folder is
// not set here: it comes from core's .env (services/siteConfig.js). Everything
// this module needs from core comes through coreApi (see
// docs/MFF-Core_module-core-api.md).
const express = require('express');
const uniprot = require('../services/uniprotClient');
const store = require('../services/libraryStore');
const paths = require('../services/libraryPaths');
const library = require('../services/libraryService');
const siteConfig = require('../services/siteConfig');
const msaStore = require('../services/msaStore');
const msaMethods = require('../services/msaMethods');
const reuse = require('../services/featureReuse');
const serviceSettings = require('../services/serviceSettings');
const dates = require('../services/dates');
const { adviseSet, splitOfRelease } = require('../services/proteinSets');
const { warningsFor, estimateDownloadBytes } = require('../services/proteomeWarnings');
const { LISTED, hasEmblFeatures } = require('../services/suggestedProteomes');
const { createDownloads } = require('../services/libraryDownloads');
const { cleanEnvironment } = require('../services/provenance');
const { httpError, makeHelpers } = require('../services/routeHelpers');
const { isStaff, staffOnly, administratorOnly } = require('../services/roles');

const REMOTE_TTL_MS = 12 * 60 * 60 * 1000;
const RELEASE_TTL_MS = 60 * 60 * 1000;
const RELEASE_RETRY_MS = 5 * 60 * 1000;
const remote = new Map(); // key -> { at, value }
let release = { until: 0, value: '' };

// UniProt's release now ('' when it cannot be asked; asked again a bit later).
async function uniprotReleaseNow() {
  if (Date.now() < release.until) return release.value;
  const value = await uniprot.currentRelease().catch(() => '');
  release = { until: Date.now() + (value ? RELEASE_TTL_MS : RELEASE_RETRY_MS), value };
  return value;
}

async function remembered(key, load) {
  const hit = remote.get(key);
  if (hit && Date.now() - hit.at < REMOTE_TTL_MS) return hit.value;
  const value = await load();
  remote.set(key, { at: Date.now(), value });
  return value;
}

// The card of a proteome version that is held, from its metadata.json as
// stored in the database row. Proteomes kept in the older layout have only
// what that layout recorded.
function cardOf(meta, row) {
  if (meta.card) return meta.card;
  return {
    upid: row.upid,
    organism: meta.organism || row.organism,
    taxId: meta.taxId || row.tax_id,
    strain: meta.strain || '',
    proteomeType: meta.proteomeType || row.proteome_type || '',
    isReference: /^reference/i.test(meta.proteomeType || row.proteome_type || ''),
    modified: meta.proteomeModified || '',
    genomeAssembly: meta.genomeAssembly || null,
    busco: meta.busco
      ? { complete: meta.busco.complete, total: meta.busco.total, score: meta.busco.score, lineage: meta.busco.lineage || '', duplicated: undefined }
      : null,
    proteinCount: (meta.uniprot && meta.uniprot.proteomeProteinCount) || row.entries || 0,
    reviewedCount: null,
    components: [],
    lineage: []
  };
}

// One release of one proteome as the tab shows it: the rows (all, reviewed)
// of that release together.
function describeHeld(rows, { featureSets, usedBy, disk }) {
  const first = rows[0];
  const meta = library.parseMetadata(first.metadata_json);
  const card = cardOf(meta, first);
  const uni = meta.uniprot || {};
  const release = first.release_name;
  const releaseDateIso = uni.releaseDateIso || dates.toIso(first.release_date) || '';
  return {
    upid: first.upid,
    release,
    isoforms: release.endsWith('i'),
    releaseDate: releaseDateIso,
    organism: card.organism,
    taxId: card.taxId,
    strain: card.strain,
    folder: meta.folder || null,
    legacy: !meta.folder,
    path: meta.folder ? `proteomes/${meta.folder}/${paths.releaseDirName(release)}` : `proteomes/${first.upid}/${release}`,
    files: rows.map(r => ({ id: Number(r.id), subset: r.subset, entries: r.entries, bytes: Number(r.bytes), sha256: r.sha256 })),
    // reviewed and unreviewed proteins held; null where the release does not say
    ...(({ reviewed, unreviewed }) => ({ reviewedCount: reviewed, unreviewedCount: unreviewed }))(splitOfRelease(rows, meta)),
    bytesOnDisk: disk,
    downloadedAt: first.downloaded_at,
    source: first.source,
    card,
    warnings: warningsFor(card),
    stats: meta.stats || null,
    citation: meta.citation || '',
    projectProteins: rows.reduce((n, r) => n + (usedBy.get(Number(r.id)) || 0), 0),
    featureSets: featureSets.filter(s => rows.some(r => Number(r.id) === Number(s.proteomeId)))
  };
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const auth = coreApi.authenticateToken;
  // core's page check: read for a GET, write for anything else (module.manifest.json readRoutes lists the POSTs that only look)
  const page = keys => coreApi.requirePage(keys);
  const staff = administratorOnly;
  const { db, handle, withConn } = makeHelpers(coreApi);
  const downloads = createDownloads({ pool: coreApi.pool, library, libraryDir: () => siteConfig.libraryDir() });

  // Downloads a stopped backend left running are marked as interrupted.
  downloads.markInterrupted().catch(() => {});

  async function requireLibrary(conn) {
    const config = await library.loadConfig(conn);
    if (!config.configured) throw httpError(503, config.problem);
    return config;
  }

  // The same words as the file on disk: what a feature set was built with.
  async function describeSet(config, row) {
    const record = await store.readFeatureSet(config.libraryDir, row.set_key).catch(() => null);
    const environment = record && cleanEnvironment(record.environment);
    return {
      id: Number(row.id),
      proteomeId: Number(row.proteome_id),
      key: row.set_key,
      tag: row.tag,
      format: row.format,
      maxTemplateDate: row.max_template_date,
      createdAt: row.created_at,
      features: await store.countFeatures(config.libraryDir, row.set_key),
      environment: environment
        ? { capturedAt: environment.capturedAt, software: environment.software, databases: environment.databases, host: environment.host }
        : null
    };
  }

  // How many of each held proteome's proteins the shared store has features
  // for, whoever computed them: one entry per proteome release.
  const sequencesOf = new Map(); // proteome file sha256 -> sequence sha256s
  async function fromStore(config, key, rows) {
    const record = await store.readFeatureSet(config.libraryDir, key).catch(() => null);
    const environment = record && cleanEnvironment(record.environment);
    const held = await msaStore.held(config.libraryDir, key);
    const out = [];
    const seen = new Set();
    // the file of all entries when there is one
    for (const row of rows.slice().sort((a, b) => Number(b.subset === 'all') - Number(a.subset === 'all'))) {
      const id = `${row.upid}:${row.release_name}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (!sequencesOf.has(row.sha256)) {
        const entries = await store.loadIndex(config.libraryDir, library.versionOf(row)).catch(() => null);
        if (!entries) continue;
        sequencesOf.set(row.sha256, entries.map(e => reuse.shaOf(e.sequence)));
      }
      const features = sequencesOf.get(row.sha256).filter(sha => held.has(sha)).length;
      if (features === 0) continue;
      out.push({
        method: msaMethods.methodOfKey(key) || msaMethods.JACKHMMER, methodLabel: msaMethods.label(msaMethods.methodOfKey(key) || msaMethods.JACKHMMER),
        id: Number(row.id), proteomeId: Number(row.id), key, tag: config.featureSetTag, format: record ? 'af3_json' : '', maxTemplateDate: '', createdAt: record ? record.createdAt : null, features,
        environment: environment
          ? { capturedAt: environment.capturedAt, software: environment.software, databases: environment.databases, host: environment.host }
          : null
      });
    }
    return out;
  }

  // The proteomes the library holds, one entry per UniProt release.
  async function heldProteomes(conn, config) {
    const rows = await conn.query('SELECT * FROM alphapulldown_library_proteomes ORDER BY organism, upid, release_name DESC, subset');
    const sets = await conn.query('SELECT * FROM alphapulldown_library_feature_sets ORDER BY id');
    const key = await msaStore.keyFor(siteConfig.geneticDbDir(), config.featureSetTag);
    let featureSets = [];
    if (key) {
      featureSets = await fromStore(config, key, rows);
      // the proteins' sets made with the other MSA methods, side by side
      const stores = await msaMethods.storesOf(config.libraryDir);
      for (const other of Object.values(stores)) if (other !== key) featureSets.push(...await fromStore(config, other, rows));
    } else for (const s of sets) featureSets.push(await describeSet(config, s));
    const used = await conn.query(
      'SELECT proteome_id, COUNT(*) AS n FROM alphapulldown_project_sequences WHERE proteome_id IS NOT NULL GROUP BY proteome_id'
    );
    const usedBy = new Map(used.map(r => [Number(r.proteome_id), Number(r.n)]));
    const groups = new Map();
    for (const row of rows) {
      const key = `${row.upid}:${row.release_name}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const out = [];
    for (const group of groups.values()) {
      let disk = 0;
      for (const row of group) disk += (await store.diskState(config.libraryDir, library.versionOf(row))).bytes;
      const h = describeHeld(group, { featureSets, usedBy, disk });
      // Its row in the proteome table, from what was recorded: no UniProt needed.
      const recorded = h.card.reviewedCount === null || h.card.reviewedCount === undefined
        ? { ...h.card, reviewedCount: h.reviewedCount, unreviewedCount: h.unreviewedCount }
        : h.card;
      out.push({ ...h, summary: summaryOf(recorded, new Map()) });
    }
    return out;
  }

  // What the library holds now, by proteome id.
  function heldNow() {
    return db(async conn => {
      const config = await library.loadConfig(conn);
      return config.configured ? heldIndex(await heldProteomes(conn, config)) : new Map();
    });
  }

  function heldIndex(held) {
    const byUpid = new Map();
    for (const h of held) {
      if (!byUpid.has(h.upid)) byUpid.set(h.upid, []);
      byUpid.get(h.upid).push({ release: h.release, isoforms: h.isoforms });
    }
    return byUpid;
  }

  // One row of the proteome table: the record, its warnings and the size.
  function summaryOf(card, held) {
    return {
      upid: card.upid,
      organism: card.organism,
      strain: card.strain,
      taxId: card.taxId,
      proteomeType: card.proteomeType,
      isReference: card.isReference,
      proteinCount: card.proteinCount,
      reviewedCount: card.reviewedCount,
      unreviewedCount: card.unreviewedCount,
      advice: adviseSet(card),
      busco: card.busco ? { score: card.busco.score, duplicated: card.busco.duplicated, total: card.busco.total } : null,
      assemblyId: card.genomeAssembly ? card.genomeAssembly.id : '',
      estimatedBytes: estimateDownloadBytes(card.proteinCount),
      sizeIsEstimate: true,
      emblFeatures: hasEmblFeatures(card.upid),
      warnings: warningsFor(card),
      inLibrary: (held.get(card.upid) || []).map(h => h.release)
    };
  }

  // GET /api/alphapulldown/library - the library as the Library tab shows it
  router.get('/library', auth, page(['library', 'target', 'baits', 'alphapulldown']), handle('Failed to read the library', async (req, res) => {
    const config = await db(conn => library.loadConfig(conn));
    const geneticDb = siteConfig.read().geneticDb;
    const base = {
      configured: config.configured,
      problem: config.problem,
      canDownload: isStaff(req.user),
      featureSetTag: config.featureSetTag,
      geneticDb: { configured: !!geneticDb.dir, problem: geneticDb.problem },
      currentRelease: await uniprotReleaseNow()
    };
    if (!config.configured) return res.json({ ...base, proteomes: [] });
    res.json({ ...base, proteomes: await db(conn => heldProteomes(conn, config)) });
  }));

  // PUT /api/alphapulldown/library/config - staff: { featureSetTag }
  router.put('/library/config', auth, page('setup'), staff, withConn('Failed to save the library settings', async (req, res, conn) => {
    const featureSetTag = String((req.body || {}).featureSetTag || library.DEFAULT_TAG).trim();
    if (!paths.TAG.test(featureSetTag)) throw httpError(400, 'The feature set tag must be 1 to 32 letters, digits, dots, dashes or underscores.');
    await library.saveConfig(conn, { featureSetTag }, req.user.id);
    res.json({ featureSetTag });
  }));

  // What the jobs of the precompute service ask for (developers and
  // administrators): they run as the facility's account, not as a person.
  router.get('/library/service-settings', auth, page('setup'), staff, withConn('Failed to read the service settings', async (req, res, conn) => {
    res.json(await serviceSettings.read(conn));
  }));

  router.put('/library/service-settings', auth, page('setup'), staff, withConn('Failed to save the service settings', async (req, res, conn) => {
    const { values, error } = await serviceSettings.save(conn, req.body, req.user.id);
    if (error) throw httpError(400, error);
    res.json(values);
  }));

  // The rows of the proteomes always listed, with live sizes; UniProt is asked a few at
  // a time and one that does not answer says so without losing the others.
  async function suggestions(group, held) {
    const out = [];
    for (let i = 0; i < group.length; i += 4) {
      out.push(...await Promise.all(group.slice(i, i + 4).map(async s => {
        try {
          const card = await remembered(`card:${s.upid}`, () => uniprot.proteomeInfo(s.upid));
          return { ...summaryOf(card, held), suggestedName: s.name, emblFeatures: s.emblFeatures };
        } catch (err) {
          return { upid: s.upid, suggestedName: s.name, emblFeatures: s.emblFeatures, error: err.message, warnings: [], inLibrary: [] };
        }
      })));
    }
    return out;
  }

  // GET /api/alphapulldown/msa-methods - the ways the alignments (MSA) can be made, which can be chosen now, and what
  // the shared store holds of each (proteins and the store's folder)
  router.get('/msa-methods', auth, page(['library', 'target', 'baits', 'alphapulldown']), handle('Failed to read the MSA methods', async (req, res) => {
    const dir = siteConfig.libraryDir();
    res.json({ default: msaMethods.DEFAULT_METHOD, methods: msaMethods.choices(), stores: dir ? await msaMethods.countsOf(dir).catch(() => ({})) : {} });
  }));

  // GET /api/alphapulldown/library/suggested - the proteomes always listed, with live sizes
  router.get('/library/suggested', auth, page(['library', 'target', 'baits', 'alphapulldown']), handle('Failed to read the suggestions', async (req, res) => {
    res.json({ results: await suggestions(LISTED, await heldNow()) });
  }));

  // GET /api/alphapulldown/library/search?q=&more= - UniProt proteomes by organism
  // name, taxon id or proteome id: the reference ones first, the rest in pages
  // (`more` is the `next` of the last answer)
  router.get('/library/search', auth, page(['library', 'target', 'baits', 'alphapulldown']), handle('Proteome search failed', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) throw httpError(400, 'q is required');
    if (q.length > 200) throw httpError(400, 'Search text is too long');
    const more = String(req.query.more || '');
    if (more.length > 500) throw httpError(400, 'Not a place in the list');
    const held = await heldNow();
    let found;
    try {
      found = await remembered(`search:${q.toLowerCase()}:${more}`, () => uniprot.searchProteomesPaged({ query: q, more }));
    } catch (err) {
      throw httpError(502, `UniProt did not answer the search: ${err.message}`);
    }
    if (!more) for (const card of found.results) remote.set(`card:${card.upid}`, { at: Date.now(), value: card });
    res.json({ results: found.results.map(card => summaryOf(card, held)), total: found.total, referenceTotal: found.referenceTotal, next: found.next });
  }));

  // GET /api/alphapulldown/library/card/:upid - everything UniProt says about
  // one proteome before it is taken, and what the library holds of it.
  router.get('/library/card/:upid', auth, page(['library', 'target', 'baits', 'alphapulldown']), handle('Failed to read the proteome', async (req, res) => {
    const upid = String(req.params.upid || '').toUpperCase();
    if (!uniprot.UPID.test(upid)) throw httpError(400, 'Not a proteome id (expected UP followed by 9 digits)');
    const held = await db(async conn => {
      const config = await library.loadConfig(conn);
      return config.configured ? (await heldProteomes(conn, config)).filter(h => h.upid === upid) : [];
    });
    let card;
    let facets = null;
    let offline = '';
    try {
      card = await remembered(`card:${upid}`, () => uniprot.proteomeInfo(upid));
      facets = await remembered(`facets:${upid}`, () => uniprot.proteomeFacets(upid)).catch(() => null);
    } catch (err) {
      // What the library recorded when it took the proteome still tells the story.
      if (held.length === 0) throw httpError(502, `UniProt did not answer: ${err.message}`);
      card = held[0].card;
      offline = `UniProt did not answer (${err.message}); this is what was recorded when the proteome was downloaded.`;
    }
    res.json({
      card,
      warnings: warningsFor(card),
      advice: adviseSet(card),
      facets,
      estimatedBytes: estimateDownloadBytes(card.proteinCount),
      sizeIsEstimate: true,
      emblFeatures: hasEmblFeatures(upid),
      currentRelease: await uniprotReleaseNow(),
      offline,
      held
    });
  }));

  // GET /api/alphapulldown/library/downloads - recent downloads with progress
  router.get('/library/downloads', auth, page(['library', 'target', 'baits', 'alphapulldown']), handle('Failed to read the downloads', async (req, res) => {
    res.json({ downloads: await downloads.list() });
  }));

  // POST /api/alphapulldown/library/downloads - staff: { upid, isoforms }. Starts the
  // download in the background; 409 while the same one is already running. The
  // same call restarts one that failed or was interrupted.
  router.post('/library/downloads', auth, page(['library', 'target', 'baits']), staffOnly('download proteomes'), handle('Failed to start the download', async (req, res) => {
    await db(conn => requireLibrary(conn));
    const body = req.body || {};
    const upid = String(body.upid || '').toUpperCase();
    if (!uniprot.UPID.test(upid)) throw httpError(400, 'Not a proteome id (expected UP followed by 9 digits)');
    res.status(202).json(await downloads.start({ upid, isoforms: !!body.isoforms, userId: req.user.id }));
  }));

  // DELETE /api/alphapulldown/library/proteomes/:id - staff. Removes the whole
  // release (its all and reviewed files); features computed from it stay, since
  // a finished entry of the shared store is never removed. A proteome that a project still
  // points at is not removed: those projects' records (and their runs'
  // provenance) must stay true.
  router.delete('/library/proteomes/:id', auth, page('library'), staff, withConn('Failed to remove the proteome', async (req, res, conn) => {
    const config = await requireLibrary(conn);
    const row = await library.findProteome(conn, req.params.id);
    if (!row) throw httpError(404, 'Proteome not found');
    const rows = await conn.query('SELECT * FROM alphapulldown_library_proteomes WHERE upid = ? AND release_name = ?', [row.upid, row.release_name]);
    const ids = rows.map(r => Number(r.id));
    const [{ n }] = await conn.query(`SELECT COUNT(*) AS n FROM alphapulldown_project_sequences WHERE proteome_id IN (${ids.map(() => '?').join(', ')})`, ids);
    if (Number(n) > 0) throw httpError(409, `${Number(n).toLocaleString('en-GB')} protein(s) in projects come from this proteome. Remove them from those projects first.`);
    const [{ busy }] = await conn.query(
      `SELECT COUNT(*) AS busy FROM alphapulldown_feature_jobs j JOIN alphapulldown_feature_runs r ON r.id = j.run_id
       WHERE r.proteome_id IN (${ids.map(() => '?').join(', ')}) AND j.state IN ('WAITING', 'PENDING', 'RUNNING', 'CONFIGURING', 'COMPLETING', 'SUSPENDED', 'UNKNOWN') AND r.status = 'running'`,
      ids
    );
    if (Number(busy) > 0) throw httpError(409, 'Features of this proteome are being computed. Stop that run first.');
    for (const r of rows) await store.removeProteome(config.libraryDir, library.versionOf(r));
    await conn.query(`DELETE FROM alphapulldown_library_feature_sets WHERE proteome_id IN (${ids.map(() => '?').join(', ')})`, ids);
    await conn.query(`DELETE FROM alphapulldown_library_proteomes WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
    res.json({ success: true });
  }));

  return router;
};

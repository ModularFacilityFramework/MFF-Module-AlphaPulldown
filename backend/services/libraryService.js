// Database-side helpers of the shared library, used by the library routes,
// the sequence routes and the feature/prediction routes: the one config row,
// proteome versions, and the feature set a protein is built into. The files
// themselves are libraryStore.js; names and layout are libraryPaths.js.
const paths = require('./libraryPaths');
const store = require('./libraryStore');
const siteConfig = require('./siteConfig');

const DEFAULT_TAG = 'v1';

// The library's settings: the folder comes from core's .env (siteConfig) and
// is never stored here; only the feature set tag, bumped by staff, is.
// `problem` says why the folder cannot be used when `configured` is false.
async function loadConfig(conn) {
  const rows = await conn.query('SELECT * FROM alphapulldown_library_config WHERE id = 1');
  const row = rows[0];
  const folder = siteConfig.read().library;
  return {
    libraryDir: folder.dir,
    featureSetTag: row ? row.feature_set_tag : DEFAULT_TAG,
    configured: !!folder.dir,
    problem: folder.problem,
    updatedAt: row ? row.updated_at : null
  };
}

async function saveConfig(conn, { featureSetTag }, userId) {
  await conn.query(
    `INSERT INTO alphapulldown_library_config (id, feature_set_tag, updated_by) VALUES (1, ?, ?)
     ON DUPLICATE KEY UPDATE feature_set_tag = VALUES(feature_set_tag), updated_by = VALUES(updated_by)`,
    [featureSetTag, userId]
  );
}

function parseMetadata(text) {
  try {
    return text ? JSON.parse(text) : {};
  } catch (err) {
    return {};
  }
}

// What names a proteome version on disk. folder is set for a proteome kept in
// the current layout and absent for one in the older layout.
function versionOf(row) {
  const meta = parseMetadata(row.metadata_json);
  return { upid: row.upid, release: row.release_name, subset: row.subset, folder: meta.folder || null };
}

// One row per FASTA file of a downloaded proteome (all, and reviewed when it
// has reviewed entries). Each row keeps the whole metadata plus its own file.
async function insertProteome(conn, metadata, userId) {
  const uni = metadata.uniprot || {};
  const files = metadata.files || {};
  for (const subset of paths.SUBSETS) {
    const file = files[subset];
    if (!file) continue;
    await conn.query(
      `INSERT INTO alphapulldown_library_proteomes
         (upid, release_name, release_date, subset, organism, tax_id, proteome_type, entries, bytes, sha256, source, metadata_json, downloaded_at, added_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE id = id`,
      [
        metadata.upid, uni.releaseLabel, uni.releaseDate || '', subset, metadata.organism || '', metadata.taxId || null,
        metadata.proteomeType || '', file.entries || 0, file.bytes || 0, file.sha256 || '',
        metadata.source || '', JSON.stringify({ ...metadata, subset, file }), new Date(metadata.downloadedAt), userId || null
      ]
    );
  }
}

async function findProteome(conn, id) {
  const rows = await conn.query('SELECT * FROM alphapulldown_library_proteomes WHERE id = ?', [id]);
  return rows[0] || null;
}

// The name of the feature set of one proteome version built with `settings`.
// settings.key_dir (featureSetIdentity) stands for the database folder in the
// name, so a set keeps its name when the folder moves.
function setKeyOf(config, proteome, settings) {
  return paths.featureSetKey({
    ...versionOf(proteome), tag: config.featureSetTag, format: paths.FEATURE_FORMAT,
    maxTemplateDate: settings.max_template_date, dataDir: settings.key_dir || settings.data_dir, envName: settings.env_name
  });
}

// The template cut-off date is not part of what a feature set is for the user:
// a proteome version has ONE shared feature set (per tag, format, database
// folder and environment), whatever day someone asks for features. This gives
// the date of the set the proteome already has, so what is asked for next goes
// into it and everything already computed is found; null when the proteome has
// no set yet (the caller takes today). With several, the one with most
// features, then the newest. countFeatures(key): how many features a set holds.
async function existingSetDate(conn, config, proteome, settings, countFeatures) {
  const rows = await conn.query('SELECT * FROM alphapulldown_library_feature_sets WHERE proteome_id = ? ORDER BY created_at DESC, id DESC', [proteome.id]);
  const matching = rows.filter(row => row.max_template_date && setKeyOf(config, proteome, { ...settings, max_template_date: row.max_template_date }) === row.set_key);
  if (matching.length === 0) return null;
  const counted = [];
  for (const row of matching) counted.push({ row, count: await countFeatures(row.set_key) });
  counted.sort((a, b) => b.count - a.count);
  return counted[0].row.max_template_date;
}

// The feature set of one proteome version under one build configuration,
// created (row and folder) when it does not exist yet. settings: the values it
// is built with. service: the precompute service is going to build into it, so
// the folder must be one the module made. Returns { row, dir }.
// rowOnly: the features live in the shared store, so no folder is made for
// this set; the row only records which proteome a run is about.
async function ensureSet(conn, config, proteome, settings, userId, { service = false, rowOnly = false } = {}) {
  const build = { format: paths.FEATURE_FORMAT, maxTemplateDate: settings.max_template_date, dataDir: settings.data_dir };
  const key = setKeyOf(config, proteome, settings);
  const dir = rowOnly ? null : await store.ensureFeatureSet(config.libraryDir, key, {
    proteome: {
      upid: proteome.upid, organism: proteome.organism, taxId: proteome.tax_id, release: proteome.release_name,
      releaseDate: proteome.release_date, subset: proteome.subset, sha256: proteome.sha256
    },
    config: { tag: config.featureSetTag, format: build.format, maxTemplateDate: build.maxTemplateDate, databaseDir: build.dataDir }
  }, { service });
  await conn.query(
    `INSERT INTO alphapulldown_library_feature_sets (proteome_id, set_key, tag, format, max_template_date, data_dir, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
    [proteome.id, key, config.featureSetTag, build.format, build.maxTemplateDate, build.dataDir, userId || null]
  );
  const rows = await conn.query('SELECT * FROM alphapulldown_library_feature_sets WHERE set_key = ?', [key]);
  return { row: rows[0], dir };
}

module.exports = { DEFAULT_TAG, loadConfig, saveConfig, parseMetadata, versionOf, insertProteome, findProteome, setKeyOf, existingSetDate, ensureSet };

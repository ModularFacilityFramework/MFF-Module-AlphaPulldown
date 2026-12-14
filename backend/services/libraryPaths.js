// Where things live inside the shared library, and how they are named. Pure
// functions - no disk, no database - so the layout is unit-tested and every
// path a route or a generated script uses comes from exactly one place.
//
//   <library folder>/                  (MODULE_ALPHAPULLDOWN_LIBRARY_DIR)
//     README.txt
//     proteomes/<Genus_species>_<strain>_<UPID>/<UniProt release>/
//                                       proteome_all.fasta
//                                       proteome_reviewed.fasta  (when it has reviewed entries)
//                                       metadata.json
//     proteomes/<UPID>/<release>/<all|reviewed>/proteome.fasta   (older layout, still read)
//     features/<feature set key>/set.json
//                               /<name>_af3_input.json.xz   (one per protein)
//                               /.locks/                    (per-protein locks)
//
// A proteome release folder is immutable: a newer UniProt release is a new
// folder next to it. The same release with isoforms is its own folder,
// <release>_isoforms (its release label is <release>i). A feature set is tied
// to ONE proteome version and ONE build configuration (see featureSetKey), so
// a file in it can only ever belong to the sequence that proteome version holds.
const crypto = require('crypto');
const path = require('path');

const DEFAULT_ENV_NAME = 'alphafold3_alphapulldown';
const UPID = /^UP\d{9}$/;
// UniProt release names look like 2025_03; a trailing i marks the isoform variant.
const RELEASE = /^\d{4}_\d{2}i?$/;
const SUBSETS = ['all', 'reviewed'];
const TAG = /^[A-Za-z0-9][\w.-]{0,31}$/;
// An absolute path of plain characters; ends up inside generated scripts.
const LIBRARY_DIR = /^\/[\w./-]{1,499}$/;

const LEGACY_PROTEOME_FILE = 'proteome.fasta';
const FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9_]{0,150}_UP\d{9}$/;
const PROTEOME_META = 'metadata.json';
const SET_FILE = 'set.json';
const FEATURE_FORMAT = 'af3_json';
const LOCKS_DIRNAME = '.locks';

function isValidLibraryDir(dir) {
  return typeof dir === 'string' && LIBRARY_DIR.test(dir) && !dir.split('/').some(seg => seg === '..' || seg === '.');
}

function assertPart(value, pattern, what) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid ${what}`);
  return value;
}

// The folder a release is kept in: 2026_04, or 2026_04_isoforms.
function releaseDirName(release) {
  assertPart(release, RELEASE, 'UniProt release');
  return release.endsWith('i') ? `${release.slice(0, -1)}_isoforms` : release;
}

function proteomeFileName(subset) {
  if (!SUBSETS.includes(subset)) throw new Error('Invalid proteome subset');
  return `proteome_${subset}.fasta`;
}

function ascii(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// The strain as a short word: the part of UniProt's scientific name in
// brackets ("Escherichia coli (strain K12)" -> K12), else its strain field;
// of "ATCC 25618 / H37Rv" the name that is not a culture-collection number.
function strainWord(scientificName, strainField) {
  const bracket = /\(([^)]*)\)\s*$/.exec(String(scientificName || ''));
  const text = (bracket ? bracket[1].replace(/^(strain|substrain)\s+/i, '') : '') || String(strainField || '');
  const parts = text.split(/\s+\/\s+/).map(t => t.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  const pick = parts.find(t => !/^(ATCC|DSM|DSMZ|NCTC|CCUG|NBRC|JCM|CIP|LMG|NCIMB)\b/i.test(t)) || parts[0];
  return ascii(pick).slice(0, 40);
}

// <Genus_species>_<strain>_<UPID>, ASCII with every run of spaces and
// symbols turned into one underscore: Escherichia_coli_K12_UP000000625.
function proteomeFolderName({ organism, strain, upid }) {
  assertPart(upid, UPID, 'proteome id');
  const binomial = String(organism || '').replace(/\s*\([^)]*\)\s*$/, '').split(/\s+/).slice(0, 2).join(' ');
  const name = [ascii(binomial).slice(0, 60) || 'Unknown_species', strainWord(organism, strain)].filter(Boolean).join('_');
  return `${name}_${upid}`;
}

// version: { upid, release, subset, folder? }. With a folder it is a proteome
// kept in the current layout; without one, in the older layout.
function proteomeDir(libraryDir, { upid, release, subset, folder }) {
  assertPart(upid, UPID, 'proteome id');
  assertPart(release, RELEASE, 'UniProt release');
  if (!SUBSETS.includes(subset)) throw new Error('Invalid proteome subset');
  if (folder) {
    assertPart(folder, FOLDER_NAME, 'proteome folder');
    return path.join(libraryDir, 'proteomes', folder, releaseDirName(release));
  }
  return path.join(libraryDir, 'proteomes', upid, release, subset);
}

function proteomeFile(libraryDir, version) {
  return path.join(proteomeDir(libraryDir, version), version.folder ? proteomeFileName(version.subset) : LEGACY_PROTEOME_FILE);
}

function proteomeMetaFile(libraryDir, version) {
  return path.join(proteomeDir(libraryDir, version), PROTEOME_META);
}

// The shortest text that tells two build configurations apart: what changes
// the features (the pipeline format, the template cut-off, the database
// folder) - not who asked for them. 8 hex characters of its hash.
// The software environment counts when it is not the default one, so sets made
// with the default keep their names.
function configHash({ format, maxTemplateDate, dataDir, envName }) {
  const parts = [format, maxTemplateDate, dataDir];
  if (envName && envName !== DEFAULT_ENV_NAME) parts.push(envName);
  const text = JSON.stringify(parts);
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 8);
}

// <UPID>_<release>_<subset>_<tag>_<config hash>: readable in a directory
// listing, unique per proteome version and configuration.
function featureSetKey({ upid, release, subset, tag, format, maxTemplateDate, dataDir, envName }) {
  assertPart(upid, UPID, 'proteome id');
  assertPart(release, RELEASE, 'UniProt release');
  if (!SUBSETS.includes(subset)) throw new Error('Invalid proteome subset');
  assertPart(tag, TAG, 'feature set tag');
  return `${upid}_${release}_${subset}_${tag}_${configHash({ format, maxTemplateDate, dataDir, envName })}`;
}

// the shared store (msaStore.js), a feature set of no proteome
const STORE_KEY = /^msa_[A-Za-z0-9][\w.-]{0,31}_[0-9a-f]{8}$/;

function featureSetDir(libraryDir, key) {
  assertPart(key, STORE_KEY.test(key) ? STORE_KEY : SET_KEY, 'feature set key');
  return path.join(libraryDir, 'features', key);
}

const SET_KEY = /^UP\d{9}_\d{4}_\d{2}i?_(all|reviewed)_[A-Za-z0-9][\w.-]{0,31}_[0-9a-f]{8}$/;

// The feature set a file belongs to, from the path of the file (for example
// where a project's link points): the folder directly under features/, or
// null for a path outside the library or not inside a set.
function featureSetKeyOfPath(libraryDir, filePath) {
  const base = path.join(path.resolve(libraryDir), 'features') + path.sep;
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(base)) return null;
  const key = resolved.slice(base.length).split(path.sep)[0];
  return SET_KEY.test(key) || STORE_KEY.test(key) ? key : null;
}

function isInside(base, candidate) {
  const b = path.resolve(base);
  const c = path.resolve(candidate);
  return c === b || c.startsWith(b + path.sep);
}

module.exports = {
  DEFAULT_ENV_NAME,
  UPID,
  RELEASE,
  SUBSETS,
  TAG,
  LEGACY_PROTEOME_FILE,
  FOLDER_NAME,
  PROTEOME_META,
  SET_FILE,
  FEATURE_FORMAT,
  LOCKS_DIRNAME,
  isValidLibraryDir,
  releaseDirName,
  proteomeFileName,
  proteomeFolderName,
  proteomeDir,
  proteomeFile,
  proteomeMetaFile,
  configHash,
  featureSetKey,
  featureSetDir,
  featureSetKeyOfPath,
  STORE_KEY,
  isInside
};

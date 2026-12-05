// The genetic databases in the site's database folder: what each one is, what
// is on disk, how old it is and whether something is updating it. Nothing here
// changes a database; dbWorker.js does that.
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const { formatDate } = require('./dates');

const AF3_SOURCE = 'https://storage.googleapis.com/alphafold-databases/v3.0';
const PDB_RSYNC = 'rsync.rcsb.org::ftp_data/structures/divided/mmCIF/';
const PDB_RSYNC_PORT = 33444;
const PDB_SEQRES_URL = 'https://files.wwpdb.org/pub/pdb/derived_data/pdb_seqres.txt';
const PDB_OBSOLETE_URL = 'https://files.wwpdb.org/pub/pdb/data/status/obsolete.dat';

const MMCIF_DIR = path.join('pdb_mmcif', 'mmcif_files');
const DIVIDED_DIR = path.join('pdb_mmcif', 'divided');
const SEQRES_FILE = path.join('pdb_seqres', 'pdb_seqres.txt');
// The updater's own folder inside the database folder.
const STATE_DIRNAME = '.database-updates';

const SEARCH = 'AlphaFold 3 sequence search (proteins)';
const PAIRED = 'AlphaFold 3 paired search (complexes)';
const TEMPLATES = 'AlphaFold 3 templates';
const RNA = 'AlphaFold 3 sequence search (RNA)';
const OLDER = 'AlphaFold 2';

const af3 = (id, name, file, release, usedBy, what) => ({
  id, name, what, usedBy: [usedBy], path: file, release, group: id, kind: 'fasta', source: 'af3', url: `${AF3_SOURCE}/${file}.zst`
});
const older = (id, name, entry, what, release = '') => ({
  id, name, what, usedBy: [OLDER], path: entry, release, group: id, kind: 'listed', optional: true,
  noUpdateReason: 'It is not read by the AlphaFold 3 pipeline and has no update from here.'
});

const CATALOGUE = [
  {
    id: 'pdb_mmcif', name: 'PDB structures (mmCIF)', what: 'Experimental structures from the Protein Data Bank, one file per entry.',
    usedBy: [TEMPLATES], path: 'pdb_mmcif', release: '', group: 'pdb', kind: 'mmcif', source: 'pdb'
  },
  {
    id: 'pdb_seqres', name: 'PDB sequences (pdb_seqres)', what: 'The sequence of every PDB chain, searched to find templates.',
    usedBy: [TEMPLATES], path: SEQRES_FILE, release: '', group: 'pdb', kind: 'seqres', source: 'pdb'
  },
  af3('uniref90', 'UniRef90', 'uniref90_2022_05.fa', '2022_05', SEARCH, 'UniProt sequences clustered at 90% identity.'),
  af3('mgnify', 'MGnify', 'mgy_clusters_2022_05.fa', '2022_05', SEARCH, 'Protein sequences from metagenomes.'),
  af3('small_bfd', 'Small BFD', 'bfd-first_non_consensus_sequences.fasta', '', SEARCH, 'The reduced BFD set of metagenomic sequences.'),
  af3('uniprot', 'UniProt (all)', 'uniprot_all_2021_04.fa', '2021_04', PAIRED, 'All of UniProt, used to pair chains by species.'),
  af3('rfam', 'Rfam', 'rfam_14_9_clust_seq_id_90_cov_80_rep_seq.fasta', '14.9', RNA, 'RNA families.'),
  af3('rnacentral', 'RNAcentral', 'rnacentral_active_seq_id_90_cov_80_linclust.fasta', '', RNA, 'Non-coding RNA sequences.'),
  af3('nt_rna', 'Nucleotide (nt_rna)', 'nt_rna_2023_02_23_clust_seq_id_90_cov_80_rep_seq.fasta', '23/02/2023', RNA, 'RNA sequences from the NCBI nucleotide collection.'),
  older('uniref90_af2', 'UniRef90 (AlphaFold 2 copy)', 'uniref90', 'The AlphaFold 2 layout of UniRef90.'),
  older('uniprot_af2', 'UniProt (AlphaFold 2 copy)', 'uniprot', 'The AlphaFold 2 layout of UniProt.'),
  older('mgnify_af2', 'MGnify (AlphaFold 2 copy)', 'mgnify', 'The AlphaFold 2 layout of MGnify.', '2022_05'),
  older('bfd', 'BFD (full)', 'bfd', 'The full BFD, searched by AlphaFold 2.'),
  older('uniref30', 'UniRef30', 'uniref30', 'UniProt clustered at 30% identity, searched by AlphaFold 2.'),
  older('pdb70', 'PDB70', 'pdb70', 'Template profiles used by AlphaFold 2.'),
  older('params', 'AlphaFold 2 model parameters', 'params', 'The AlphaFold 2 network weights. AlphaFold 3 parameters are not in this folder.'),
  older('pdb_tar', 'PDB structures archive (2022)', 'pdb_2022_09_28_mmcif_files.tar', 'The packed copy of the structures AlphaFold 3 was released with.', '28/09/2022')
];

const byId = id => CATALOGUE.find(d => d.id === id) || null;
const groupMembers = group => CATALOGUE.filter(d => d.group === group);
const canUpdate = entry => !!entry.source;

// ---- what is on disk -------------------------------------------------------

const BATCH = 256;

// Counts the files under a folder: { files, bytes, newest (ms), partial }.
async function walk(dir, { match = () => true, depth = 3 } = {}) {
  const out = { files: 0, bytes: 0, newest: 0 };
  const queue = [{ dir, level: 0 }];
  while (queue.length) {
    const current = queue.pop();
    const names = await fsp.readdir(current.dir).catch(() => []);
    for (let at = 0; at < names.length; at += BATCH) {
      const slice = names.slice(at, at + BATCH).filter(n => !n.startsWith('.'));
      const infos = await Promise.all(slice.map(n => fsp.lstat(path.join(current.dir, n)).catch(() => null)));
      infos.forEach((info, i) => {
        if (!info) return;
        if (info.isDirectory()) {
          if (current.level < depth) queue.push({ dir: path.join(current.dir, slice[i]), level: current.level + 1 });
        } else if (info.isFile() && match(slice[i])) {
          out.files += 1;
          out.bytes += info.size;
          if (info.mtimeMs > out.newest) out.newest = info.mtimeMs;
        }
      });
    }
  }
  return out;
}

// The figures of a folder database. Counting a few hundred thousand files
// takes a while, so it goes on behind the request: null until it is done.
function createCounter({ ttlMs = 10 * 60 * 1000 } = {}) {
  const known = new Map(); // dir -> { at, value, pending }
  return {
    get(key, work) {
      let entry = known.get(key);
      if (!entry) {
        entry = { at: 0, value: null, pending: null };
        known.set(key, entry);
      }
      if (!entry.pending && Date.now() - entry.at > ttlMs) {
        entry.pending = work()
          .then(value => { entry.value = value; })
          .catch(err => console.error('[alphapulldown] counting a database folder failed:', err.message))
          .finally(() => { entry.at = Date.now(); entry.pending = null; });
      }
      return entry.value;
    },
    forget() {
      for (const entry of known.values()) entry.at = 0;
    },
    settled: () => Promise.all([...known.values()].map(e => e.pending))
  };
}

async function mmcifFigures(root) {
  const unpacked = await walk(path.join(root, MMCIF_DIR), { match: n => n.endsWith('.cif'), depth: 0 });
  const packed = await walk(path.join(root, DIVIDED_DIR), { match: n => n.endsWith('.cif.gz'), depth: 1 });
  return { files: unpacked.files, bytes: unpacked.bytes + packed.bytes, newest: unpacked.newest };
}

const statOf = file => fsp.stat(file).catch(() => null);

// When the structures or sequences templates are made from last changed here:
// features made before this used the older ones. null when neither is there.
async function pdbChangedAt(root) {
  const seqres = await statOf(path.join(root, SEQRES_FILE));
  const dir = await statOf(path.join(root, MMCIF_DIR));
  const times = [seqres && seqres.ctimeMs, dir && dir.mtimeMs].filter(Boolean);
  return times.length ? new Date(Math.max(...times)) : null;
}

// ---- updates started outside the app ---------------------------------------

const PROGRAMS = /^(rsync|gunzip|gzip|zcat|zstd|wget|curl|tar|aria2c|pigz|xargs|find)$/;
const PDB_SCRIPT = /(update|fetch|sync|download)[^/]*(pdb|mmcif)|(pdb|mmcif)[^/]*(update|fetch|sync|download)/i;

// processes: [{ pid, ppid, args: [] }]. The groups being changed by a process
// that is not the updater's own or one it started.
function outsideGroups(processes, root) {
  const groups = new Set();
  const stateDir = `${path.join(root, STATE_DIRNAME)}/`;
  // the updater itself, of this backend or another, speaks through its files
  const updaters = new Set(processes.filter(p => p.args.some(a => a.startsWith(stateDir))).map(p => p.pid));
  for (const { pid, ppid, args } of processes) {
    if (updaters.has(pid) || updaters.has(ppid) || args.length === 0) continue;
    const program = path.basename(args[0]);
    if (/^(bash|sh)$/.test(program) && args[1] && args[1].endsWith('.sh') && PDB_SCRIPT.test(path.basename(args[1]))) groups.add('pdb');
    if (!PROGRAMS.test(program)) continue;
    for (const arg of args.slice(1)) {
      if (!arg.startsWith(`${root}/`)) continue;
      const rest = arg.slice(root.length + 1);
      if (rest.startsWith('pdb_mmcif') || rest.startsWith('pdb_seqres')) groups.add('pdb');
      for (const entry of CATALOGUE) {
        if (entry.source === 'af3' && rest.startsWith(entry.path)) groups.add(entry.group);
      }
    }
  }
  return groups;
}

async function listProcesses(proc = '/proc') {
  const pids = (await fsp.readdir(proc).catch(() => [])).filter(n => /^\d+$/.test(n));
  const out = [];
  for (const pid of pids) {
    const line = await fsp.readFile(path.join(proc, pid, 'cmdline'), 'utf8').catch(() => '');
    if (!line) continue;
    // "pid (name) state ppid ...": the name may hold spaces and brackets
    const stat = await fsp.readFile(path.join(proc, pid, 'stat'), 'utf8').catch(() => '');
    const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) || 0;
    out.push({ pid: Number(pid), ppid, args: line.split('\0').filter(Boolean) });
  }
  return out;
}

// ---- how old it is ----------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
const PDB_STALE_DAYS = 8; // the PDB releases every Wednesday
const DISAGREE_DAYS = 14;

function datesWarning(mmcifDate, seqresDate) {
  if (!mmcifDate || !seqresDate) return '';
  const apart = Math.abs(seqresDate - mmcifDate) / DAY;
  if (apart <= DISAGREE_DAYS) return '';
  return `The PDB structures (newest file ${formatDate(mmcifDate)}) and the PDB sequences (${formatDate(seqresDate)}) are ${Math.round(apart)} days apart. `
    + 'Templates found in the newer of the two can be missing from the other, so some proteins lose templates or fail. Update PDB to bring them to the same date.';
}

// What the source says it has now, asked at most once an hour per address.
function createRemote({ fetcher = fetch, ttlMs = 60 * 60 * 1000, timeoutMs = 8000 } = {}) {
  const known = new Map();
  return async url => {
    const hit = known.get(url);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    let value = null;
    try {
      const res = await fetcher(url, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) {
        const modified = Date.parse(res.headers.get('last-modified') || '');
        const length = Number(res.headers.get('content-length'));
        value = { modified: Number.isFinite(modified) ? modified : null, bytes: Number.isFinite(length) && length > 0 ? length : null };
      }
    } catch (err) {
      value = null;
    }
    known.set(url, { at: Date.now(), value });
    return value;
  };
}

// One database as it is on disk. status: up_to_date, update_available,
// missing or unknown; updating, failed and stopped come from the jobs.
async function describe(root, entry, { counter, remote, now = Date.now() }) {
  const file = path.join(root, entry.path);
  const info = await statOf(file);
  const out = {
    id: entry.id, name: entry.name, what: entry.what, usedBy: entry.usedBy, path: entry.path, release: entry.release,
    bytes: null, files: null, dataDate: null, updatedAt: null, status: 'unknown', statusNote: '',
    canUpdate: canUpdate(entry), noUpdateReason: entry.noUpdateReason || '', canCheck: canUpdate(entry), group: entry.group
  };
  if (!info) return { ...out, status: 'missing', statusNote: 'Not in the database folder.', canCheck: false };
  out.updatedAt = new Date(info.mtimeMs);

  if (info.isDirectory()) {
    const figures = counter.get(file, () => (entry.kind === 'mmcif' ? mmcifFigures(root) : walk(file)));
    if (figures) {
      out.bytes = figures.bytes;
      out.files = figures.files;
      if (figures.newest) out.dataDate = new Date(figures.newest);
    } else {
      out.statusNote = 'Counting the files.';
    }
  } else {
    out.bytes = info.size;
    out.files = 1;
  }

  if (entry.kind === 'mmcif') {
    const dir = await statOf(path.join(root, MMCIF_DIR));
    if (dir) out.updatedAt = new Date(dir.mtimeMs);
    if (!dir) return { ...out, status: 'missing', statusNote: 'The unpacked structures are not there.' };
  }
  if (entry.kind === 'seqres') {
    out.dataDate = new Date(info.mtimeMs);
    out.updatedAt = new Date(info.ctimeMs);
  }
  if (entry.source === 'pdb' && out.dataDate) {
    out.status = now - out.dataDate > PDB_STALE_DAYS * DAY ? 'update_available' : 'up_to_date';
    if (out.status === 'update_available') out.statusNote = 'The PDB releases new entries every Wednesday.';
  }
  if (entry.source === 'af3') {
    if (info.size === 0) return { ...out, status: 'missing', statusNote: 'The file is empty.' };
    const there = await remote(entry.url);
    if (!there || !there.modified) out.statusNote = 'The source could not be asked.';
    else if (there.modified > info.mtimeMs) {
      out.status = 'update_available';
      out.statusNote = `The source's file is of ${formatDate(new Date(there.modified))}.`;
    } else {
      out.status = 'up_to_date';
      out.statusNote = 'The release AlphaFold 3 publishes. It changes only when AlphaFold 3 names a new one.';
    }
  }
  return out;
}

// Every database to list: the older ones only when they are there.
async function listDatabases(root, options) {
  const out = [];
  for (const entry of CATALOGUE) {
    if (entry.optional && !fs.existsSync(path.join(root, entry.path))) continue;
    out.push(await describe(root, entry, options));
  }
  return out;
}

module.exports = {
  AF3_SOURCE, PDB_RSYNC, PDB_RSYNC_PORT, PDB_SEQRES_URL, PDB_OBSOLETE_URL, MMCIF_DIR, DIVIDED_DIR, SEQRES_FILE, STATE_DIRNAME,
  CATALOGUE, byId, groupMembers, canUpdate, walk, createCounter, pdbChangedAt, outsideGroups, listProcesses, datesWarning,
  createRemote, describe, listDatabases
};

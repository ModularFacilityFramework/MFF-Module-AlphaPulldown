// Downloading proteomes into the shared library, in the background. A
// download runs in this process, so it goes on when the person leaves the
// page; its progress is written to alphapulldown_library_downloads so the
// page can show it again on return. The UniProt stream cannot be resumed, so a
// download that was cut off (an error, or core restarted) is shown as such
// and can be restarted from the start; a half-written folder is never left
// where the library would read it.
//
// One download makes one release folder:
//   proteomes/<Genus_species>_<strain>_<UPID>/<release>/
//     proteome_all.fasta, proteome_reviewed.fasta, metadata.json
// A release that is already held is never overwritten or downloaded again.
const fs = require('fs');
const fsp = fs.promises;
const readline = require('readline');
const crypto = require('crypto');
const path = require('path');
const uniprot = require('./uniprotClient');
const store = require('./libraryStore');
const paths = require('./libraryPaths');
const guarded = require('./workspaceFiles');
const dates = require('./dates');
const stats = require('./proteomeStats');
const { estimateDownloadBytes } = require('./proteomeWarnings');
const { splitText, splitOfRelease } = require('./proteinSets');
const { httpError } = require('./httpError');
const manifest = require('../../module.manifest.json');

const SOURCE = 'UniProt REST API (rest.uniprot.org): proteomes/{UPID}, uniprotkb/stream (fasta, tsv)';
const CITATION = 'The UniProt Consortium. UniProt: the Universal Protein Knowledgebase in 2025. Nucleic Acids Research 53(D1), D609-D617 (2025).';
const PERSIST_EVERY_MS = 1000;
const FINISHED = ['done', 'error', 'interrupted'];
// Each download takes disk, memory and UniProt's bandwidth.
const LIMITS = { running: 8, runningPerUser: 3, perUserPerDay: 40 };

const live = new Map(); // `${upid}:${variant}` -> state of the running download
const finishing = new Map(); // download id -> promise of its final state
const owners = new Map(); // the key of a running download -> who started it

const variantOf = isoforms => (isoforms ? 'isoforms' : 'canonical');

// What a failed download says to everyone who sees the list: no server paths
// or database statements.
function failureWords(err) {
  if (err.sql || err.sqlState) return 'The database did not take the record.';
  if (err.syscall || err.path) return `The library folder could not be read or written${err.code ? ` (${err.code})` : ''}.`;
  return err.message;
}

function describeRow(row) {
  return {
    id: Number(row.id),
    upid: row.upid,
    organism: row.organism || '',
    isoforms: row.variant === 'isoforms',
    state: row.state,
    phase: row.phase || '',
    bytes: Number(row.bytes) || 0,
    estimatedBytes: Number(row.estimated_bytes) || 0,
    entries: Number(row.entries) || 0,
    expectedEntries: Number(row.expected_entries) || 0,
    release: row.release_name || '',
    message: row.message || '',
    alreadyHeld: !!row.already_held,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at
  };
}

function citationText({ card, release, releaseDateIso, downloadedAt, files }) {
  const when = dates.formatDate(downloadedAt) || '';
  const released = dates.formatDate(releaseDateIso) || releaseDateIso || '';
  const sums = Object.entries(files).map(([subset, f]) => `${f.name} SHA-256 ${f.sha256}`).join('; ');
  // a download with no reviewed file has none (its counts were checked)
  const { reviewed, unreviewed } = splitOfRelease(Object.entries(files).map(([subset, f]) => ({ subset, entries: f.entries })), { uniprot: { expectedReviewed: 0 } });
  const held = files.all
    ? `It holds ${files.all.entries.toLocaleString('en-GB')} proteins (${splitText(reviewed, unreviewed)}), `
      + `${String(release).endsWith('i') ? 'canonical sequences and isoforms' : 'canonical sequences only'}. `
    : '';
  return `The proteome of ${card.organism} (UniProt proteome ${card.upid}, ${card.proteomeType || 'proteome'}) was taken from UniProt release ${String(release).replace(/i$/, '')}`
    + `${released ? ` (${released})` : ''} and downloaded on ${when} from rest.uniprot.org (${sums}). ${held}${CITATION}`;
}

// Writes the reviewed (Swiss-Prot, ">sp|") records of a FASTA file to another
// file and returns their number, size and SHA-256. Nothing is written for none.
async function splitReviewed(allFile, outFile) {
  const out = fs.createWriteStream(outFile);
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  let entries = 0;
  let keep = false;
  const rl = readline.createInterface({ input: fs.createReadStream(allFile), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.startsWith('>')) {
      keep = line.startsWith('>sp|');
      if (keep) entries += 1;
    }
    if (keep) {
      const text = `${line}\n`;
      hash.update(text);
      bytes += Buffer.byteLength(text);
      if (!out.write(text)) await new Promise(resolve => out.once('drain', resolve));
    }
  }
  await new Promise((resolve, reject) => { out.end(err => (err ? reject(err) : resolve())); });
  if (entries === 0) {
    await fsp.rm(outFile, { force: true });
    return null;
  }
  return { entries, bytes, sha256: hash.digest('hex') };
}

function createDownloads({ pool, library, libraryDir: getLibraryDir }) {
  async function withConn(fn) {
    const conn = await pool.getConnection();
    try {
      return await fn(conn);
    } finally {
      conn.release();
    }
  }

  async function persist(id, s, extra = {}) {
    const finished = FINISHED.includes(s.state);
    await withConn(conn => conn.query(
      `UPDATE alphapulldown_library_downloads SET state = ?, phase = ?, bytes = ?, estimated_bytes = ?, entries = ?, expected_entries = ?,
         release_name = ?, message = ?, already_held = ?, organism = ?, finished_at = ${finished ? 'NOW()' : 'NULL'} WHERE id = ?`,
      [s.state, s.phase, s.bytes, s.estimatedBytes, s.entries, s.expectedEntries, s.release, (extra.message ?? s.message ?? '').slice(0, 1000), s.alreadyHeld ? 1 : 0, s.organism || '', id]
    )).catch(() => {});
  }

  async function run(s, id, { upid, isoforms, userId }) {
    const libraryDir = getLibraryDir();
    if (!libraryDir) throw new Error('The library folder is not set.');
    await store.ensureLayout(libraryDir);

    s.phase = 'asking UniProt';
    const card = await uniprot.proteomeInfo(upid);
    s.organism = card.organism;
    let database = 'uniprotkb';
    let all = await uniprot.peekRelease({ upid, reviewedOnly: false, isoforms });
    if (all.total === 0) {
      // A proteome that is not a reference one has no UniProtKB entries: its sequences are in UniParc.
      database = 'uniparc';
      all = await uniprot.peekRelease({ upid, reviewedOnly: false, isoforms, database });
    }
    const reviewed = database === 'uniparc' ? { total: 0 } : await uniprot.peekRelease({ upid, reviewedOnly: true, isoforms });
    if (!/^\d{4}_\d{2}$/.test(all.release)) throw new Error('UniProt did not report a release for this proteome');
    if (all.total === 0) throw new Error('UniProt has no entries for this proteome');
    const releaseLabel = isoforms ? `${all.release}i` : all.release;
    s.release = releaseLabel;
    s.expectedEntries = all.total;
    s.expectedReviewed = reviewed.total;
    s.estimatedBytes = estimateDownloadBytes(all.total);

    const folder = (await store.findProteomeFolder(libraryDir, upid)) || paths.proteomeFolderName({ organism: card.organism, strain: card.strain, upid });
    const version = { upid, release: releaseLabel, subset: 'all', folder };
    const finalDir = paths.proteomeDir(libraryDir, version);
    const held = await store.readJson(libraryDir, path.join(finalDir, paths.PROTEOME_META));
    if (held) {
      // Immutable: what is there stays. Make sure the database knows it.
      s.alreadyHeld = true;
      await withConn(conn => library.insertProteome(conn, held, userId));
      return;
    }

    const incoming = path.join(libraryDir, 'proteomes', `.incoming-${upid}-${variantOf(isoforms)}-${process.pid}`);
    await fsp.rm(incoming, { recursive: true, force: true });
    await fsp.mkdir(incoming, { recursive: true });
    try {
      s.phase = 'downloading';
      const allFile = path.join(incoming, paths.proteomeFileName('all'));
      const got = await uniprot.downloadProteome({
        upid, reviewedOnly: false, isoforms, database, destPath: allFile,
        onBytes: n => { s.bytes = n; }, onEntries: n => { s.entries = n; }
      });
      if (got.release !== all.release) {
        throw new Error(`UniProt moved to release ${got.release} during the download (it was ${all.release}). Start the download again.`);
      }
      if (got.entries !== all.total) {
        throw new Error(`UniProt lists ${all.total.toLocaleString('en-GB')} entries but ${got.entries.toLocaleString('en-GB')} arrived. Nothing was kept; start the download again.`);
      }
      s.entries = got.entries;

      s.phase = 'checking';
      const files = { all: { name: paths.proteomeFileName('all'), bytes: got.bytes, sha256: got.sha256, entries: got.entries }, reviewed: null };
      const rev = await splitReviewed(allFile, path.join(incoming, paths.proteomeFileName('reviewed')));
      if (rev) {
        if (rev.entries !== reviewed.total) {
          throw new Error(`UniProt lists ${reviewed.total.toLocaleString('en-GB')} reviewed entries but ${rev.entries.toLocaleString('en-GB')} were found in the file. Nothing was kept.`);
        }
        files.reviewed = { name: paths.proteomeFileName('reviewed'), ...rev };
      }

      s.phase = 'counting annotations';
      let counted = null;
      if (database === 'uniprotkb') {
        try {
          const acc = stats.createAccumulator();
          const table = await uniprot.streamProteomeTable({ upid, isoforms, onLine: line => acc.addLine(line) });
          counted = table.release === all.release ? acc.result() : null;
        } catch (err) {
          counted = null;
        }
      }

      const downloadedAt = new Date().toISOString();
      const releaseDateIso = dates.fromUniprot(got.releaseDate);
      const metadata = {
        schema: 2,
        folder,
        upid,
        organism: card.organism,
        taxId: card.taxId,
        strain: card.strain,
        mnemonic: card.mnemonic,
        proteomeType: card.proteomeType,
        proteomeModified: card.modified,
        genomeAssembly: card.genomeAssembly,
        busco: card.busco,
        card,
        stats: counted,
        uniprot: {
          release: all.release, releaseLabel, releaseDate: got.releaseDate, releaseDateIso, isoforms, database,
          expectedEntries: all.total, expectedReviewed: reviewed.total
        },
        files: Object.fromEntries(Object.entries(files).filter(([, f]) => f)),
        source: database === 'uniparc' ? SOURCE.replace('uniprotkb/stream (fasta, tsv)', 'uniparc/stream (fasta)') : SOURCE,
        downloadedAt,
        addedBy: `${manifest.id} ${manifest.version}`
      };
      metadata.citation = citationText({ card, release: releaseLabel, releaseDateIso, downloadedAt, files: metadata.files });
      await fsp.writeFile(path.join(incoming, paths.PROTEOME_META), `${JSON.stringify(metadata, null, 2)}\n`);

      await fsp.mkdir(path.dirname(finalDir), { recursive: true });
      try {
        await fsp.rename(incoming, finalDir);
      } catch (err) {
        if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') {
          // The same release appeared meanwhile (another download): keep that one.
          await fsp.rm(incoming, { recursive: true, force: true });
          const there = await store.readJson(libraryDir, path.join(finalDir, paths.PROTEOME_META));
          if (!there) throw err;
          s.alreadyHeld = true;
          await withConn(conn => library.insertProteome(conn, there, userId));
          return;
        }
        throw err;
      }
      await guarded.chmodDir(libraryDir, finalDir, store.OWNER_WRITABLE).catch(() => {});
      await guarded.chmodDir(libraryDir, path.dirname(finalDir), store.OWNER_WRITABLE).catch(() => {});
      await withConn(conn => library.insertProteome(conn, metadata, userId));
    } catch (err) {
      await fsp.rm(incoming, { recursive: true, force: true });
      throw err;
    }
  }

  // Starts the download of one proteome. While it runs, the same one (proteome
  // and variant) is refused, whoever asks.
  async function start({ upid, isoforms = false, userId }) {
    const key = `${upid}:${variantOf(isoforms)}`;
    if (live.has(key)) throw httpError(409, 'This download is already running.');
    if (live.size >= LIMITS.running) throw httpError(429, `${LIMITS.running} downloads are already running, which is the most at one time. Try again when one has finished.`);
    if (userId && [...owners.values()].filter(id => id === userId).length >= LIMITS.runningPerUser) {
      throw httpError(429, `You already have ${LIMITS.runningPerUser} downloads running, which is the most at one time. Try again when one has finished.`);
    }
    const s = {
      state: 'downloading', phase: 'starting', bytes: 0, estimatedBytes: 0, entries: 0, expectedEntries: 0,
      release: '', message: '', alreadyHeld: false, organism: ''
    };
    let id = null;
    s.public = () => ({ id, upid, isoforms, ...s, public: undefined });
    live.set(key, s); // before any await: a second request must find this one
    owners.set(key, userId || null);
    const forget = () => { live.delete(key); owners.delete(key); };
    try {
      if (userId) {
        const found = await withConn(conn => conn.query(
          'SELECT COUNT(*) AS n FROM alphapulldown_library_downloads WHERE started_by = ? AND started_at > NOW() - INTERVAL 1 DAY',
          [userId]
        ));
        const recent = Array.isArray(found) ? found[0] : null;
        if (recent && Number(recent.n) >= LIMITS.perUserPerDay) {
          throw httpError(429, `You have started ${LIMITS.perUserPerDay} downloads in the last 24 hours, which is the most allowed. Try again later.`);
        }
      }
      const result = await withConn(conn => conn.query(
        'INSERT INTO alphapulldown_library_downloads (upid, variant, state, phase, started_by) VALUES (?, ?, ?, ?, ?)',
        [upid, variantOf(isoforms), 'downloading', 'starting', userId || null]
      ));
      id = Number(result.insertId);
    } catch (err) {
      forget();
      throw err;
    }
    let lastSaved = 0;
    const ticker = setInterval(() => {
      if (Date.now() - lastSaved >= PERSIST_EVERY_MS) { lastSaved = Date.now(); persist(id, s); }
    }, PERSIST_EVERY_MS);
    const done = run(s, id, { upid, isoforms, userId })
      .then(() => { s.state = 'done'; s.phase = s.alreadyHeld ? 'already in the library' : 'done'; })
      .catch(err => {
        s.state = 'error';
        s.phase = 'failed';
        s.message = failureWords(err);
        console.error(`[alphapulldown] download of ${upid} failed: ${err.stack || err.message}`);
      })
      .finally(async () => {
        clearInterval(ticker);
        await persist(id, s);
        forget();
      })
      .then(() => s.public());
    finishing.set(id, done);
    return s.public();
  }

  // The recent downloads: the running ones (always all of them, so a page can
  // tell what is busy), then newest first; a running one with live progress.
  async function list(limit = 30) {
    const rows = await withConn(conn => conn.query("SELECT * FROM alphapulldown_library_downloads ORDER BY (state = 'downloading') DESC, started_at DESC, id DESC LIMIT ?", [limit]));
    return rows.map(row => {
      const d = describeRow(row);
      const s = live.get(`${row.upid}:${row.variant}`);
      return s && s.state === 'downloading' && s.public().id === d.id ? { ...d, ...s.public(), isoforms: d.isoforms, public: undefined } : d;
    });
  }

  // At start-up: downloads a stopped backend left running become "interrupted".
  async function markInterrupted() {
    await withConn(conn => conn.query(
      "UPDATE alphapulldown_library_downloads SET state = 'interrupted', phase = 'interrupted', finished_at = NOW(), message = 'The backend stopped during this download. Start it again.' WHERE state = 'downloading'"
    ));
    // Half-written folders of such downloads.
    const dir = getLibraryDir();
    if (!dir) return;
    const names = await fsp.readdir(path.join(dir, 'proteomes')).catch(() => []);
    for (const n of names.filter(x => x.startsWith('.incoming-'))) await fsp.rm(path.join(dir, 'proteomes', n), { recursive: true, force: true }).catch(() => {});
  }

  // Resolves with the final state of a download started in this process.
  function wait(id) {
    return finishing.get(id) || Promise.resolve(null);
  }

  async function find(id) {
    const rows = await withConn(conn => conn.query('SELECT * FROM alphapulldown_library_downloads WHERE id = ?', [id]));
    return rows[0] ? describeRow(rows[0]) : null;
  }

  return { start, list, find, wait, markInterrupted };
}

module.exports = { createDownloads, splitReviewed, citationText, describeRow, failureWords, LIMITS };

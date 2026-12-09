// Candidates that are not proteins of the bait's genome (a colicin, a toxin
// from another species, a designed binder): a UniProt entry or a pasted
// sequence the user adds to a list by hand. They are kept inside the saved
// list's definition, marked "outside the genome" in every table, and their
// features are built for the user's project alone (they are in no proteome's
// shared feature set). Pure functions.
const { sanitizeName } = require('./fastaTools');

const MAX_OUTSIDE = 200;
const MIN_LENGTH = 5;
const MAX_LENGTH = 5000;
const RESIDUES = /^[ACDEFGHIKLMNPQRSTVWYXBZUO]+$/;
const ACCESSION = /^[A-Z][0-9][A-Z0-9]{3}[0-9]([A-Z][A-Z0-9]{2}[0-9])?(-\d+)?$/i;

const text = (value, max) => String(value === undefined || value === null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

// The residues of a pasted sequence: a FASTA header line and any spaces,
// digits and line breaks are dropped; '' when something else is left.
function cleanSequence(raw) {
  const body = String(raw || '').split(/\r?\n/).filter(line => !line.trim().startsWith('>')).join('');
  const letters = body.replace(/[\s\d*-]/g, '').toUpperCase();
  return RESIDUES.test(letters) && letters.length >= MIN_LENGTH && letters.length <= MAX_LENGTH ? letters : '';
}

// What the browser sent, cut to the known shape; entries without a usable
// name or sequence are dropped, and each sequence is kept once.
function cleanOutside(raw) {
  const out = [];
  const seen = new Set();
  for (const item of (Array.isArray(raw) ? raw : []).slice(0, MAX_OUTSIDE * 2)) {
    if (!item || typeof item !== 'object') continue;
    const sequence = cleanSequence(item.sequence);
    const accession = ACCESSION.test(String(item.accession || '').trim()) ? String(item.accession).trim().toUpperCase() : '';
    const name = text(item.name, 60) || accession;
    if (!sequence || !name || seen.has(sequence)) continue;
    seen.add(sequence);
    out.push({ name, accession, description: text(item.description, 200), organism: text(item.organism, 120), sequence });
    if (out.length >= MAX_OUTSIDE) break;
  }
  return out;
}

// The rows a screen needs for them ({ role, name, description, sequence,
// length, copies, accession, inProteome, outside }); `taken` holds the
// candidate names already used. A name is "ext_" and the accession or label,
// so it never meets a proteome protein's accession.
function outsideRows(list, taken = new Set()) {
  const rows = [];
  for (const item of cleanOutside(list)) {
    const base = `ext_${sanitizeName(item.accession || item.name) || 'protein'}`;
    let name = base;
    for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
    taken.add(name);
    const where = item.organism ? `${item.description || item.name} (${item.organism})` : (item.description || item.name);
    rows.push({
      role: 'candidate', name, description: `${where}, outside the genome`, sequence: item.sequence, length: item.sequence.length,
      copies: 1, accession: null, inProteome: false, outside: true
    });
  }
  return rows;
}

module.exports = { MAX_OUTSIDE, cleanSequence, cleanOutside, outsideRows };

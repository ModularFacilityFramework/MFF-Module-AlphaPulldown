// A candidate list as files (CSV, FASTA) and as text for a paper's methods.
// Pure functions over a saved or just evaluated result:
//   { proteome, annotation, anchors, steps, rows, ids, warnings, definition }
const { formatDate } = require('./dates');
const { normalizeDefinition } = require('./candidateFilters');

const CSV_COLUMNS = [
  ['Accession', r => r.accession],
  ['Entry name', r => r.entry],
  ['Protein name', r => r.name],
  ['Gene', r => r.gene],
  ['Locus tag', r => r.locusTag],
  ['Replicon', r => (r.position ? r.position.replicon : '')],
  ['Start', r => (r.position ? r.position.start : '')],
  ['End', r => (r.position ? r.position.end : '')],
  ['Strand', r => (r.position ? r.position.strand : '')],
  ['Genes from bait (+ downstream)', r => (r.relation ? r.relation.genes : '')],
  ['Bases from bait', r => (r.relation ? r.relation.bp : '')],
  ['Same strand as bait', r => (r.relation ? (r.relation.sameStrand ? 'yes' : 'no') : '')],
  ['Reviewed', r => (r.reviewed ? 'yes' : 'no')],
  ['Length', r => r.length],
  ['Location', r => r.location],
  ['Transmembrane helices', r => (r.helices === null ? '' : r.helices)],
  ['Signal peptide', r => (r.signal === null ? '' : r.signal ? 'yes' : 'no')],
  ['Function', r => r.function],
  ['Why included', r => r.why.join('; ')]
];

// A cell a spreadsheet could take for a formula is kept as text.
function cell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text) && text !== '-' && text !== '+') text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(rows) {
  const lines = [CSV_COLUMNS.map(([label]) => cell(label)).join(',')];
  for (const row of rows) lines.push(CSV_COLUMNS.map(([, value]) => cell(value(row))).join(','));
  // the byte order mark makes spreadsheets read it as UTF-8
  return `﻿${lines.join('\r\n')}\r\n`;
}

// UniProt's own header shape. sequences: Map(accession -> sequence).
function toFasta(rows, sequences) {
  return rows.filter(r => sequences.has(r.accession)).map(r => {
    const id = /^UPI[0-9A-F]{10}$/.test(r.accession) ? r.accession : `${r.reviewed ? 'sp' : 'tr'}|${r.accession}|${r.entry}`;
    const header = [id, r.name, r.gene ? `GN=${r.gene}` : '', r.locusTag ? `LT=${r.locusTag}` : ''].filter(Boolean).join(' ').replace(/[\r\n>]+/g, ' ');
    const sequence = sequences.get(r.accession).replace(/(.{60})/g, '$1\n').replace(/\n$/, '');
    return `>${header}\n${sequence}\n`;
  }).join('');
}

function fileName(name, extension, now = new Date()) {
  const safe = String(name || 'candidates').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'candidates';
  return `candidates_${safe}_${formatDate(now).replace(/\//g, '-')}.${extension}`;
}

const split = s => `${s.reviewed.toLocaleString('en-GB')} reviewed, ${s.unreviewed.toLocaleString('en-GB')} unreviewed`;
const proteins = n => `${n.toLocaleString('en-GB')} protein${n === 1 ? '' : 's'}`;

// The methods paragraph: every filter with its settings and what it left. A
// fact that was not recorded is left out.
function methodsText(result, baitName) {
  if (!result || !result.proteome) return '';
  // A list saved by an older version lacks the filters added since (and maybe
  // the steps or the identifier counts): every missing part reads as "not used".
  const { proteome: p, annotation: note, anchors } = result;
  const d = normalizeDefinition(result.definition);
  const steps = Array.isArray(result.steps) ? result.steps : [];
  const ids = result.ids || { total: 0, matched: 0, unmatched: [] };
  const step = key => steps.find(s => s.key === key);
  const start = step('start');
  const final = step('final');
  if (!start || !final) return '';
  const out = [];
  const set = `${p.subset === 'reviewed' ? 'reviewed entries only' : 'all entries'}, ${p.isoforms ? 'with isoforms' : 'one sequence per gene'}`;
  const released = p.releaseDate ? `, ${formatDate(p.releaseDate)}` : '';
  out.push(`Candidate proteins to screen against the bait${baitName ? ` ${baitName}` : ''} were selected from UniProt proteome ${p.upid} (${p.organism}), release ${p.release.replace(/i$/, '')}${released}, ${set}: ${proteins(start.count)} (${split(start)}).`);
  const genes = (anchors || []).filter(a => a.placed);
  if (note && note.genome && note.genome.status === 'ok') {
    out.push(`Gene positions and strands were taken from the NCBI annotation of genome assembly ${note.assembly.id}, retrieved on ${formatDate(note.fetchedAt)}.`);
  }
  if (note && note.uniprot && note.uniprot.status === 'ok') {
    out.push(`Protein function, keywords, GO terms, InterPro and Pfam entries, subcellular location, transmembrane segments and signal peptides were taken from UniProtKB release ${note.uniprot.release}; matches on reviewed entries count as curated annotation, on unreviewed entries as automatic.`);
  } else if (note) {
    out.push('This proteome has no UniProt annotation, so no annotation filter was used.');
  }
  if (genes.length && (d.neighbourhood.on || d.operon.on)) {
    out.push(`The bait gene${genes.length === 1 ? ' was' : 's were'} ${genes.map(a => [a.gene, a.locusTag].filter(Boolean).join(' ') || a.accession).join(', ')}.`);
  }
  if (!d.includeBait && step('bait')) out.push("The bait's own proteins were left out.");

  const used = [];
  const say = (key, words, extra) => {
    const s = step(key);
    if (!s) return;
    const how = s.evidence ? `; ${s.evidence.curated} matched on curated and ${s.evidence.automatic} on automatic annotation` : '';
    used.push(`${words}${extra || ''}: ${proteins(s.count)} left (${split(s)}${how})`);
  };
  const n = d.neighbourhood;
  say('neighbourhood', `genes within ${n.mode === 'kb' ? `${n.kb} kb` : `${n.genes} gene${n.genes === 1 ? '' : 's'}`} of the bait gene on the same replicon${n.sameStrandOnly ? ', same strand only' : ', either strand'}`);
  say('operon', `predicted operon of the bait gene (an unbroken run on the same strand with intergenic gaps of at most ${d.operon.maxGap} bp; a prediction, not an experimental result)`);
  const f = d.function;
  say('function', `function: ${[f.text.trim() ? `any of the words "${f.text.trim().replace(/\s*[\n;,]+\s*/g, '", "')}" in ${f.fields.join(', ')}` : '', f.terms.length ? `any of the terms ${f.terms.map(t => `${t.label || t.id} (${t.type} ${t.id === t.label ? '' : t.id})`.replace(' )', ')')).join(', ')}` : ''].filter(Boolean).join(' or ')}`);
  say('location', `subcellular location in ${d.location.categories.join(', ')}${d.location.categories.includes('tm') ? ` (at least ${d.location.minTm} transmembrane helices)` : ''}`);
  say('text', `name or gene containing "${d.text.query.trim()}"`);
  say('ids', 'only the identifiers listed by the user');
  say('chromosome', `on the chromosome${d.chromosome.ids.length === 1 ? '' : 's'} or plasmid${d.chromosome.ids.length === 1 ? '' : 's'} ${d.chromosome.ids.join(', ')}`);
  say('reviewed', 'reviewed (Swiss-Prot) entries only');
  if (used.length) out.push(`The following filters were applied one after another: ${used.map((u, i) => `(${i + 1}) ${u}`).join('; ')}.`);
  else out.push('No genome-wide filter was used.');
  if (step('idsAdded')) out.push(`A list of ${ids.total} identifier${ids.total === 1 ? '' : 's'} was added; ${ids.matched} matched the proteome${ids.unmatched.length ? ` and ${ids.unmatched.length} did not (${ids.unmatched.slice(0, 20).join(', ')}${ids.unmatched.length > 20 ? ', …' : ''})` : ''}.`);
  const byHand = (result.rows || []).filter(r => r.why.includes('added by hand')).length;
  if (byHand) out.push(`${proteins(byHand)} ${byHand === 1 ? 'was' : 'were'} added by hand.`);
  if (result.removed && result.removed.length) out.push(`${proteins(result.removed.length)} ${result.removed.length === 1 ? 'was' : 'were'} removed by hand (${result.removed.slice(0, 20).map(r => r.gene || r.accession).join(', ')}${result.removed.length > 20 ? ', …' : ''}).`);
  out.push(`The final list holds ${proteins(final.count)} (${split(final)}).`);
  return out.join(' ');
}

function parsed(text, fallback) {
  try {
    const value = text ? JSON.parse(text) : fallback;
    return value && typeof value === 'object' ? value : fallback;
  } catch (err) {
    return fallback;
  }
}

// A saved list as stored (row: result_json, definition_json), with what an older
// version did not write filled in: every filter added later reads as not used,
// missing rows or steps as empty.
function storedResult(row) {
  const kept = parsed(row.result_json, {});
  return {
    ...kept,
    rows: Array.isArray(kept.rows) ? kept.rows : [],
    steps: Array.isArray(kept.steps) ? kept.steps : [],
    definition: normalizeDefinition(parsed(row.definition_json, {}))
  };
}

module.exports = { storedResult, CSV_COLUMNS, toCsv, toFasta, fileName, methodsText };

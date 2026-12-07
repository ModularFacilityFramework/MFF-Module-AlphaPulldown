// Reading one finished AlphaFold 3 fold: the numbers of its summary
// confidences, and the scores of the interface between the bait's chains and
// the candidate's chains (the ones to compare folds of different sizes by:
// whole-complex ipTM depends on how big the complex is). Pure functions; the
// files themselves are read by the caller, with size caps.
//
// AlphaFold 3 writes, per fold, <name>_summary_confidences.json with iptm,
// ptm, ranking_score, has_clash, fraction_disordered, chain_iptm, chain_ptm,
// chain_pair_iptm and chain_pair_pae_min (both n x n, in chain order), and
// <name>_model.cif, whose residues give each chain's length (the confidences
// file is far too large to read for that: it holds the whole PAE matrix).

const number = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function matrixOf(value, size) {
  if (!Array.isArray(value) || value.length !== size) return null;
  const rows = value.map(row => (Array.isArray(row) && row.length === size ? row.map(number) : null));
  return rows.every(Boolean) ? rows : null;
}

// How many residues each chain has, in the order the chains first appear.
function chainLengths(tokenChainIds) {
  const order = [];
  const counts = new Map();
  for (const id of tokenChainIds || []) {
    if (!counts.has(id)) { counts.set(id, 0); order.push(id); }
    counts.set(id, counts.get(id) + 1);
  }
  return order.map(id => ({ id, length: counts.get(id) }));
}

// The chains the fold line asked for, one per copy, in the order written
// (AlphaPulldown lists the proteins as given and repeats each copy).
function expectedChains(foldChains) {
  const list = [];
  for (const c of foldChains) for (let k = 0; k < c.copies; k += 1) list.push({ name: c.name, role: c.role, length: c.length });
  return list;
}

// Which chain of the file is which of the expected ones. In file order when the
// lengths agree; otherwise each expected chain takes a not yet used file chain
// of its length; { ok: false } when that cannot be done (the numbers are then
// kept but the interface scores are not worked out).
function matchChains(expected, observed) {
  if (expected.length !== observed.length) return { ok: false, chains: [] };
  if (expected.every((e, i) => e.length === observed[i].length)) {
    return { ok: true, inOrder: true, chains: observed.map((o, i) => ({ ...expected[i], id: o.id, index: i })) };
  }
  const used = new Set();
  const chains = [];
  for (const e of expected) {
    const at = observed.findIndex((o, i) => !used.has(i) && o.length === e.length);
    if (at < 0) return { ok: false, chains: [] };
    used.add(at);
    chains.push({ ...e, id: observed[at].id, index: at });
  }
  return { ok: true, inOrder: false, chains: chains.sort((a, b) => a.index - b.index) };
}

const mean = values => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : null);

// summary: parsed summary confidences; observed: the chains of the model file
// as [{ id, length }] in file order, e.g. from chainsOfCif (may be empty);
// foldChains: the fold's chains ({ name, copies, length, role }).
// Returns the scores of the whole complex and of the bait-candidate interfaces.
function scoreFold({ summary, observed = [], foldChains }) {
  const s = summary || {};
  const out = {
    iptm: number(s.iptm),
    ptm: number(s.ptm),
    rankingScore: number(s.ranking_score),
    hasClash: s.has_clash === undefined ? null : !!s.has_clash,
    fractionDisordered: number(s.fraction_disordered),
    interfaces: 0,
    interfaceIptmBest: null,
    interfaceIptmMean: null,
    interfacePaeMinBest: null,
    chainsMatched: false
  };
  const expected = expectedChains(foldChains);
  const size = Array.isArray(s.chain_pair_iptm) ? s.chain_pair_iptm.length : 0;
  const pair = matrixOf(s.chain_pair_iptm, size);
  const pae = matrixOf(s.chain_pair_pae_min, size);
  if (!pair || observed.length !== size) return out;
  const match = matchChains(expected, observed);
  if (!match.ok) return out;
  out.chainsMatched = true;
  const bait = match.chains.filter(c => c.role === 'bait');
  const cand = match.chains.filter(c => c.role === 'candidate');
  const values = [];
  const paes = [];
  for (const b of bait) {
    for (const c of cand) {
      // the two directions are averaged: AlphaFold 3 reports each separately
      const forward = pair[b.index][c.index];
      const backward = pair[c.index][b.index];
      const both = [forward, backward].filter(v => v !== null);
      if (both.length) values.push(mean(both));
      if (pae) {
        const pe = [pae[b.index][c.index], pae[c.index][b.index]].filter(v => v !== null);
        if (pe.length) paes.push(Math.min(...pe));
      }
    }
  }
  out.interfaces = bait.length * cand.length;
  out.interfaceIptmBest = values.length ? Math.max(...values) : null;
  out.interfaceIptmMean = mean(values);
  out.interfacePaeMinBest = paes.length ? Math.min(...paes) : null;
  return out;
}

// The chains of an mmCIF model with their residue counts, in order of first
// appearance: the _atom_site loop's label_asym_id and label_seq_id. A chain of
// ligands (no residue number) is counted by its atoms' entries, one per
// distinct label_comp_id/atom group, so it is never matched to a protein.
function chainsOfCif(text) {
  const lines = String(text || '').split('\n');
  const order = [];
  const residues = new Map();
  let columns = null;
  let asymAt = -1;
  let seqAt = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!columns) {
      if (line === 'loop_') {
        const names = [];
        let j = i + 1;
        while (j < lines.length && lines[j].trim().startsWith('_')) { names.push(lines[j].trim()); j += 1; }
        if (names.length && names[0].startsWith('_atom_site.')) {
          columns = names;
          asymAt = names.indexOf('_atom_site.label_asym_id');
          seqAt = names.indexOf('_atom_site.label_seq_id');
          if (asymAt < 0 || seqAt < 0) return [];
          i = j - 1;
        }
      }
      continue;
    }
    if (line === '' || line.startsWith('#') || line === 'loop_' || line.startsWith('_')) break;
    const fields = line.split(/\s+/);
    if (fields.length < columns.length) continue;
    const id = fields[asymAt];
    const seq = fields[seqAt];
    if (!residues.has(id)) { residues.set(id, new Set()); order.push(id); }
    if (seq !== '.' && seq !== '?') residues.get(id).add(seq);
  }
  return order.map(id => ({ id, length: residues.get(id).size }));
}

module.exports = { chainsOfCif, chainLengths, expectedChains, matchChains, scoreFold };

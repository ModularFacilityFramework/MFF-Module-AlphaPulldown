// The rules of the Bait tab (code name: target), as pure functions (no database, no network) so
// they are unit-tested without a running mff-core: cleaning the chains a user
// typed, describing what they edited, checking a chain against the chosen
// genome, deciding whether a complex is chimeric, matching a 3D model to the
// chains, and writing the methods paragraph.
//
// Words used throughout:
//   bait    (called "target" in the code, tables and routes) the protein or
//           complex the user is interested in; one or more chains. In a
//           pulldown the bait is screened against the candidates (Yu et al.
//           2023; Molodenskiy et al. 2025)
//   genome  the UniProt proteome the bait comes from (and the candidates will be
//           picked from, in the next step)
//   chimera a multi-chain complex with a chain that is not confirmed to come
//           from that genome - its chains may never meet in any real organism
const crypto = require('crypto');
const { parseFasta, validateSequence, sanitizeName, uniqueNames, MAX_LENGTH } = require('./fastaTools');
const { compareSequences, findBestMatches, MAX_CELLS } = require('./sequenceMatch');
const { formatDate } = require('./dates');
const { splitText } = require('./proteinSets');

const MAX_CHAINS = 20;
const MAX_COPIES = 24;
// Residues of a bait's different chain sequences together (each is searched once).
const MAX_TOTAL_RESIDUES = 50000;
const ACCESSION = /^[A-Z][0-9][A-Z0-9]{3}[0-9]([A-Z][A-Z0-9]{2}[0-9])?(-\d+)?$/;

const CHIMERA_WARNING = 'This bait is a chimeric complex: at least one of its chains is not confirmed to come from the chosen genome, '
  + 'so these chains may never meet in a real organism. You can go ahead, but the predictions and anything built on them '
  + 'need a huge grain of salt.';

const MODEL_SOURCES = {
  pdb: 'PDB entry',
  alphafold_db: 'AlphaFold Protein Structure Database model',
  abcfold: 'model predicted with ABCFold',
  upload: 'uploaded model'
};

function cleanSequence(raw) {
  const text = String(raw || '');
  if (text.includes('>')) {
    const [first] = parseFasta(text);
    return first ? first.sequence : '';
  }
  return text.replace(/\s+/g, '').replace(/\*/g, '').toUpperCase();
}

// The chains that can be checked at once: none longer than a protein may be,
// and the different sequences together within the total.
function withinLimits(chains) {
  const seen = new Set();
  let total = 0;
  return chains.filter(c => {
    if (c.sequence.length > MAX_LENGTH) return false;
    if (seen.has(c.sequence)) return true;
    if (total + c.sequence.length > MAX_TOTAL_RESIDUES) return false;
    total += c.sequence.length;
    seen.add(c.sequence);
    return true;
  });
}

// input: [{ origin: 'uniprot' | 'sequence', accession, sequence, copies, label }]
// Returns { chains, errors }. A chain keeps the user's sequence exactly as
// typed (cleaned of whitespace and case): it is the golden rule - it IS what
// is used.
function normalizeChains(input) {
  const errors = [];
  if (!Array.isArray(input) || input.length === 0) return { chains: [], errors: ['Add at least one chain.'] };
  if (input.length > MAX_CHAINS) return { chains: [], errors: [`A bait has at most ${MAX_CHAINS} chains.`] };
  const chains = input.map((raw, index) => {
    const where = `Chain ${index + 1}`;
    const origin = raw && raw.origin === 'uniprot' ? 'uniprot' : 'sequence';
    const accession = origin === 'uniprot' ? String((raw && raw.accession) || '').trim().toUpperCase() : null;
    if (origin === 'uniprot' && !ACCESSION.test(accession)) errors.push(`${where}: "${accession}" is not a UniProt accession.`);
    const sequence = cleanSequence(raw && raw.sequence);
    for (const problem of validateSequence(sequence)) errors.push(`${where}: ${problem}.`);
    const copies = Number.parseInt(raw && raw.copies, 10);
    if (raw && raw.copies !== undefined && raw.copies !== '' && (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES)) {
      errors.push(`${where}: copies must be between 1 and ${MAX_COPIES}.`);
    }
    const label = sanitizeName(raw && raw.label) || sanitizeName(accession) || `chain_${index + 1}`;
    return { origin, accession, sequence, copies: Number.isInteger(copies) && copies >= 1 ? Math.min(copies, MAX_COPIES) : 1, label };
  });
  const different = [...new Set(chains.map(c => c.sequence))].reduce((n, sequence) => n + sequence.length, 0);
  if (different > MAX_TOTAL_RESIDUES) errors.push(`The chains of a bait have at most ${MAX_TOTAL_RESIDUES.toLocaleString('en-GB')} residues together (identical chains count once).`);
  const named = uniqueNames(chains.map(c => ({ ...c, name: c.label }))).map(({ name, ...c }) => ({ ...c, label: name }));
  return { chains: named, errors };
}

// What the user changed from the UniProt sequence, in words: null original
// means the sequence was the user's own from the start.
function describeEdit(original, edited) {
  if (!original) return { edited: false, kind: 'own', summary: '' };
  if (original === edited) return { edited: false, kind: 'none', summary: '' };
  const cmp = compareSequences(edited, original);
  if (cmp.status === 'contained') {
    const start = cmp.referenceStart - 1;
    const end = original.length - cmp.referenceEnd;
    const parts = [];
    if (start > 0) parts.push(`${start} residue${start === 1 ? '' : 's'} removed from the start (1-${start})`);
    if (end > 0) parts.push(`${end} residue${end === 1 ? '' : 's'} removed from the end (${cmp.referenceEnd + 1}-${original.length})`);
    return { edited: true, kind: 'trimmed', summary: `${parts.join(' and ')} of the UniProt sequence` };
  }
  if (cmp.status === 'extended') {
    const start = cmp.queryStart - 1;
    const end = edited.length - cmp.queryEnd;
    const parts = [];
    if (start > 0) parts.push(`${start} added before the start`);
    if (end > 0) parts.push(`${end} added after the end`);
    return { edited: true, kind: 'extended', summary: `${parts.join(' and ')}; the UniProt sequence is unchanged inside` };
  }
  const pct = Math.round(cmp.identity * 1000) / 10;
  return {
    edited: true,
    kind: 'modified',
    summary: `Changed from the UniProt sequence: ${cmp.differences} difference${cmp.differences === 1 ? '' : 's'} (${pct}% identity over residues ${cmp.referenceStart}-${cmp.referenceEnd})`
  };
}

// Checks one chain against the chosen genome and says how it knows.
// genome: { upid, organism, taxId } or null. libraryEntries: the parsed
// proteome from the shared library ([{ accession, entry, gene, description,
// sequence }]) or null when that proteome is not in the library.
// Returns { status: 'matched' | 'not_matched' | 'not_checked', basis, detail, match }.
function checkChain(chain, genome, libraryEntries) {
  if (!genome) return { status: 'not_checked', basis: 'no_genome', detail: 'No genome has been chosen yet.', match: null };

  if (chain.origin === 'uniprot' && chain.uniprot) {
    const u = chain.uniprot;
    if ((u.proteomes || []).some(p => p.upid === genome.upid)) {
      return { status: 'matched', basis: 'uniprot_proteome', detail: `UniProt lists ${chain.accession} in proteome ${genome.upid}.`, match: null };
    }
    if (u.taxId && genome.taxId && Number(u.taxId) === Number(genome.taxId)) {
      return { status: 'matched', basis: 'taxon', detail: `${chain.accession} is from taxon ${u.taxId}, the same as the genome (${genome.organism}).`, match: null };
    }
    return {
      status: 'not_matched',
      basis: 'other_organism',
      detail: `${chain.accession} is from ${u.organism || 'another organism'}${u.taxId ? ` (taxon ${u.taxId})` : ''}, not from ${genome.organism || genome.upid}.`,
      match: null
    };
  }

  if (!libraryEntries) {
    return {
      status: 'not_checked',
      basis: 'library_missing',
      detail: `This sequence can only be checked against the proteome ${genome.upid}, which is not in the shared library yet. Add it in the Library tab, then check again.`,
      match: null
    };
  }
  const [best] = findBestMatches(chain.sequence, libraryEntries, { top: 1 });
  if (!best) {
    return { status: 'not_matched', basis: 'not_in_proteome', detail: `No protein of ${genome.organism || genome.upid} matches this sequence.`, match: null };
  }
  const c = best.comparison;
  const entry = best.record;
  const what = {
    exact: `is identical to ${entry.accession}`,
    contained: `is a stretch of ${entry.accession} (residues ${c.referenceStart}-${c.referenceEnd})`,
    extended: `contains all of ${entry.accession}, with extra residues`,
    similar: `is ${Math.round(c.identity * 1000) / 10}% identical to ${entry.accession} (${c.differences} difference${c.differences === 1 ? '' : 's'})`
  }[c.status];
  return {
    status: 'matched',
    basis: `library_${c.status}`,
    detail: `This sequence ${what}${entry.gene ? ` (${entry.gene})` : ''} in the proteome ${genome.upid}.`,
    match: {
      accession: entry.accession,
      entry: entry.entry,
      gene: entry.gene,
      description: entry.description,
      reviewed: !!entry.reviewed,
      status: c.status,
      identity: c.identity,
      coverage: c.coverage,
      differences: c.differences,
      referenceStart: c.referenceStart,
      referenceEnd: c.referenceEnd
    }
  };
}

// A heteromer has two or more different chain sequences. It is chimeric when
// any of its chains is not confirmed to come from the genome. A single chain
// or a homo-oligomer is never called chimeric (it may still be unchecked).
function assessChimera(chains) {
  const distinct = new Set(chains.map(c => c.sequence)).size;
  const heteromer = distinct >= 2;
  const unconfirmed = chains.filter(c => !(c.validation && c.validation.status === 'matched'));
  return {
    heteromer,
    flagged: heteromer && unconfirmed.length > 0,
    chains: heteromer ? unconfirmed.map(c => c.label) : [],
    warning: CHIMERA_WARNING
  };
}

// Why a bait cannot be confirmed yet (empty = it can, apart from a
// chimera acknowledgement, which is asked for separately).
function confirmProblems(target) {
  const problems = [];
  if (!target || target.chains.length === 0) return ['Add at least one chain.'];
  if (!target.genome) problems.push('Choose the genome (source organism) the bait comes from.');
  if (target.model && target.model.state !== 'accepted') problems.push('Accept the 3D model, or remove it, before confirming.');
  return problems;
}

const MAPPING_ORDER = { exact: 0, contained: 1, extended: 2, similar: 3, different: 4 };

// Alignment work one mapping may do, in table cells (chain x model chain
// residues), and how many mappings are kept: a bait is mapped every time it is
// read, and the same pair gives the same answer.
const ALIGN_BUDGET = 100 * 1000 * 1000;
const MAPPINGS_KEPT = 100;
const mappings = new Map();

function bestOf(sequence, modelChains, options) {
  let best = null;
  for (const mc of modelChains) {
    const cmp = compareSequences(sequence, mc.sequence, options);
    const better = !best
      || MAPPING_ORDER[cmp.status] < MAPPING_ORDER[best.cmp.status]
      || (cmp.status === best.cmp.status && cmp.identity * cmp.coverage > best.cmp.identity * best.cmp.coverage);
    if (better) best = { mc, cmp };
  }
  return best;
}

// For each target chain, the model chain that holds its sequence best:
// [{ chain, modelChain, status, identity, coverage }]. modelChain is null
// when nothing in the model resembles the chain. Whole stretches are looked
// for first; only a chain with none is aligned, within the budget.
function mapModelToChains(chains, modelChains) {
  const key = crypto.createHash('sha256')
    .update(JSON.stringify([chains.map(c => [c.label, c.sequence]), modelChains.map(m => [m.id, m.sequence])]))
    .digest('hex');
  if (mappings.has(key)) return mappings.get(key).map(m => ({ ...m }));

  // Copies of one sequence compare alike: the first stands for them.
  const bySequence = new Map();
  for (const mc of modelChains) if (!bySequence.has(mc.sequence)) bySequence.set(mc.sequence, mc);
  const references = [...bySequence.values()];

  let budget = ALIGN_BUDGET;
  const result = chains.map(chain => {
    let best = bestOf(chain.sequence, references, { align: false });
    if (!best || best.cmp.status === 'different') {
      const affordable = references.filter(mc => {
        const cells = chain.sequence.length * mc.sequence.length;
        if (cells > Math.min(budget, MAX_CELLS)) return false;
        budget -= cells;
        return true;
      });
      best = bestOf(chain.sequence, affordable);
    }
    if (!best || best.cmp.status === 'different') return { chain: chain.label, modelChain: null, status: 'none', identity: 0, coverage: 0 };
    return { chain: chain.label, modelChain: best.mc.id, status: best.cmp.status, identity: best.cmp.identity, coverage: best.cmp.coverage };
  });

  if (mappings.size >= MAPPINGS_KEPT) mappings.delete(mappings.keys().next().value);
  mappings.set(key, result);
  return result.map(m => ({ ...m }));
}

// A model "covers" a chain when it holds the whole chain sequence.
function modelCovers(mapping) {
  return mapping.length > 0 && mapping.every(m => m.status === 'exact' || m.status === 'contained');
}

function plural(n, word) {
  if (n === 1) return `${n} ${word}`;
  return `${n} ${word.endsWith('y') ? `${word.slice(0, -1)}ies` : `${word}s`}`;
}

const statusWords = reviewed => (reviewed ? 'reviewed, Swiss-Prot' : 'unreviewed, TrEMBL');

// The bait's chains as a set: how many are reviewed and unreviewed UniProt
// entries, and how many are the user's own sequences (which are neither).
function chainSplit(chains) {
  const entries = chains.filter(c => c.origin === 'uniprot' && c.uniprot);
  const reviewed = entries.filter(c => c.uniprot.reviewed === true).length;
  const unreviewed = entries.filter(c => c.uniprot.reviewed === false).length;
  const own = chains.filter(c => c.origin !== 'uniprot').length;
  const parts = [`${reviewed} reviewed, ${unreviewed} unreviewed UniProt ${reviewed + unreviewed === 1 ? 'entry' : 'entries'}`];
  if (own > 0) parts.push(`${own} sequence${own === 1 ? '' : 's'} supplied by the user`);
  return parts.join('; ');
}

// What the chosen proteome held, and which copy of it (release, all or
// reviewed entries, with or without isoforms) own sequences were searched in.
function genomeSetSentences(target) {
  const g = target.genome;
  const out = [];
  const split = splitText(g.reviewedCount, g.unreviewedCount);
  if (split) {
    out.push(`When it was chosen UniProt had ${(g.reviewedCount + g.unreviewedCount).toLocaleString('en-GB')} proteins for it: ${split}.`);
  }
  if (g.uniparcOnly) out.push('UniProt keeps no protein entries for this proteome, only unannotated sequences (UniParc).');
  const used = new Map();
  for (const chain of target.chains) {
    const p = chain.origin !== 'uniprot' && chain.validation && chain.validation.proteome;
    if (!p) continue;
    const key = `${p.release}:${p.subset}:${p.sha256}`;
    if (!used.has(key)) used.set(key, { p, labels: [] });
    used.get(key).labels.push(chain.label);
  }
  for (const { p, labels } of used.values()) {
    const release = String(p.release).replace(/i$/, '');
    const date = p.releaseDate && formatDate(p.releaseDate) ? ` (${formatDate(p.releaseDate)})` : '';
    const content = p.subset === 'reviewed' ? 'reviewed entries only' : 'all entries, reviewed and unreviewed';
    const iso = p.isoforms || String(p.release).endsWith('i') ? 'canonical sequences and isoforms' : 'canonical sequences only';
    const counts = splitText(p.reviewed, p.unreviewed);
    out.push(`${labels.length === 1 ? 'Chain' : 'Chains'} ${labels.join(', ')} ${labels.length === 1 ? 'was' : 'were'} searched for in the library copy of this proteome, `
      + `UniProt release ${release}${date}: ${content}, ${iso}${counts ? ` (${counts})` : ''}.`);
  }
  return out;
}

// The methods paragraph for the bait, from what was recorded. A fact that
// was not recorded is left out rather than guessed.
function methodsText(target) {
  if (!target || target.chains.length === 0) return '';
  const sentences = [];
  const total = target.chains.reduce((n, c) => n + c.copies, 0);
  sentences.push(`The bait was defined as ${plural(target.chains.length, 'chain')}${total !== target.chains.length ? ` (${plural(total, 'copy')} in the complex)` : ''}: ${chainSplit(target.chains)}.`);

  for (const chain of target.chains) {
    const copies = chain.copies > 1 ? `, present in ${chain.copies} copies` : '';
    if (chain.origin === 'uniprot' && chain.uniprot) {
      const u = chain.uniprot;
      const release = u.release ? ` (UniProt release ${u.release}${u.releaseDate ? `, ${formatDate(u.releaseDate)}` : ''})` : '';
      const edit = chain.edited ? `, with the sequence edited: ${chain.editSummary}` : ', with the UniProt sequence used unchanged';
      const checkedStatus = typeof u.reviewed === 'boolean' ? ` (${statusWords(u.reviewed)})` : '';
      sentences.push(`Chain ${chain.label} (${chain.length} residues${copies}) is UniProt entry ${chain.accession}${checkedStatus}${u.organism ? ` from ${u.organism}` : ''}${release}${edit}.`);
    } else {
      const match = chain.validation && chain.validation.match;
      const closest = match && typeof match.reviewed === 'boolean' ? `, closest to UniProt entry ${match.accession} (${statusWords(match.reviewed)})` : '';
      sentences.push(`Chain ${chain.label} (${chain.length} residues${copies}) is a sequence supplied by the user${closest}.`);
    }
  }

  if (target.genome) {
    const g = target.genome;
    const assembly = g.genomeAssembly && g.genomeAssembly.id ? `, genome assembly ${g.genomeAssembly.id}` : '';
    const type = g.proteomeType ? `, ${g.proteomeType.toLowerCase()}` : '';
    const what = `UniProt proteome ${g.upid} (${g.organism}, taxon ${g.taxId}${type}${assembly})`;
    if (g.via === 'chain' && g.fromAccession) {
      sentences.push(`The source genome was taken from the proteome cross-reference of UniProt entry ${g.fromAccession}: ${what}.`);
    } else {
      const instead = g.insteadOf ? `, in place of ${g.insteadOf.upid}, the proteome cross-referenced by UniProt entry ${g.insteadOf.accession}` : '';
      sentences.push(`The source genome was chosen by the user as the ${what}${instead}.`);
    }
    if (g.changedFrom) sentences.push(`It replaced the genome recorded before, ${g.changedFrom}${g.chosenAt ? `, on ${formatDate(g.chosenAt)}` : ''}.`);
    sentences.push(...genomeSetSentences(target));
    const checked = target.chains.filter(c => c.validation && c.validation.status === 'matched');
    const notMatched = target.chains.filter(c => !c.validation || c.validation.status !== 'matched');
    if (checked.length > 0) sentences.push(`${plural(checked.length, 'chain')} (${checked.map(c => c.label).join(', ')}) ${checked.length === 1 ? 'was' : 'were'} confirmed to come from this genome.`);
    if (notMatched.length > 0) sentences.push(`${plural(notMatched.length, 'chain')} (${notMatched.map(c => c.label).join(', ')}) could not be confirmed to come from this genome.`);
  }

  if (target.chimera && target.chimera.acknowledged) {
    sentences.push(`The complex was flagged as chimeric (${target.chimera.acknowledged.chains.join(', ')} not confirmed to come from the genome) and the user acknowledged this warning on ${formatDate(target.chimera.acknowledged.at)}.`);
  }

  const m = target.model;
  if (m) {
    const kind = MODEL_SOURCES[m.source] || 'model';
    const id = m.modelId ? ` ${m.modelId}` : '';
    const version = m.version ? `, version ${formatDate(m.version)}` : '';
    const when = m.fetchedAt ? `, obtained on ${formatDate(m.fetchedAt)}` : '';
    const state = m.state === 'accepted' ? ' and accepted by the user as the bait model' : '';
    sentences.push(`A 3D model of the bait (${kind}${id}${version}${when}) was ${m.state === 'accepted' ? 'compared with the chains' : 'loaded'}${state}; it was not used for structure prediction.`);
  }
  if (target.confirmedAt) sentences.push(`The bait was confirmed on ${formatDate(target.confirmedAt)}.`);
  return sentences.join(' ');
}

module.exports = {
  MAX_CHAINS,
  MAX_COPIES,
  MAX_TOTAL_RESIDUES,
  withinLimits,
  ACCESSION,
  CHIMERA_WARNING,
  MODEL_SOURCES,
  cleanSequence,
  normalizeChains,
  describeEdit,
  checkChain,
  assessChimera,
  confirmProblems,
  mapModelToChains,
  modelCovers,
  methodsText
};

// Narrowing a bait's genome to a list of candidate proteins. Pure functions
// over a "model" of one proteome:
//   { entries: [{ accession, entry, gene, description, reviewed, length }],
//     annotation: Map(accession -> record of uniprotAnnotation),
//     genome: parseGff result or null, genesOf: Map(accession -> [gene ranks]) }
// A definition says which filters are on and with what settings; evaluate()
// returns the count after each step, and every candidate with why it is there.
//
// The filters narrow one another (a candidate passes all that are on). Pasted
// ids (unless set to narrow), hand picks add to that; hand removals take away.
// With no narrowing filter on, nothing comes from the genome by itself.
const { LOCATION_CHOICES, LOCATION_LABELS } = require('./uniprotAnnotation');
const { cleanOutside } = require('./outsideCandidates');

const FUNCTION_FIELDS = ['name', 'function', 'keywords', 'go', 'domains', 'families'];
const TERM_TYPES = ['keyword', 'go', 'interpro', 'pfam', 'family'];
const TERM_LABELS = { keyword: 'keyword', go: 'GO term', interpro: 'InterPro', pfam: 'Pfam', family: 'family' };
const MAX_ROWS = 3000;
const MAX_ID_TEXT = 200000;
const MAX_IDS = 5000;
const MAX_PICKS = 5000;
const MAX_TERMS = 100;
const MAX_PHRASES = 50;
const MAX_REPLICONS = 500;

function whole(value, fallback, min, max) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && value !== '' && value !== null ? Math.min(max, Math.max(min, n)) : fallback;
}

function decimal(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && value !== '' && value !== null ? Math.min(max, Math.max(min, n)) : fallback;
}

function words(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function accessionList(value, max = MAX_PICKS) {
  return [...new Set((Array.isArray(value) ? value : []).slice(0, max).map(a => String(a).trim().slice(0, 40)).filter(Boolean))];
}

// What the browser sent, cut to the known shape and ranges.
function normalizeDefinition(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const part = key => (d[key] && typeof d[key] === 'object' ? d[key] : {});
  const n = part('neighbourhood');
  const o = part('operon');
  const f = part('function');
  const l = part('location');
  const t = part('text');
  const i = part('ids');
  const c = part('chromosome');
  const fields = FUNCTION_FIELDS.filter(x => Array.isArray(f.fields) && f.fields.includes(x));
  return {
    includeBait: !!d.includeBait,
    anchors: Array.isArray(d.anchors) ? accessionList(d.anchors, 50) : null,
    neighbourhood: {
      on: !!n.on,
      mode: n.mode === 'kb' ? 'kb' : 'genes',
      genes: whole(n.genes, 10, 1, 500),
      kb: decimal(n.kb, 10, 0.1, 5000),
      sameStrandOnly: !!n.sameStrandOnly
    },
    operon: { on: !!o.on, maxGap: whole(o.maxGap, 100, 0, 2000) },
    function: {
      on: !!f.on,
      text: words(f.text, 1000),
      fields: fields.length ? fields : [...FUNCTION_FIELDS],
      terms: (Array.isArray(f.terms) ? f.terms : []).slice(0, MAX_TERMS)
        .filter(x => x && TERM_TYPES.includes(x.type) && typeof x.id === 'string' && x.id)
        .map(x => ({ type: x.type, id: x.id.slice(0, 200), label: words(x.label, 200) }))
    },
    location: {
      on: !!l.on,
      categories: LOCATION_CHOICES.map(c => c.key).filter(k => Array.isArray(l.categories) && l.categories.includes(k)),
      minTm: whole(l.minTm, 1, 1, 100)
    },
    text: { on: !!t.on, query: words(t.query, 1000) },
    // replicon ids (chromosomes, plasmids...); the key "unplaced" is the proteins with no gene on the genome
    chromosome: { on: !!c.on, ids: [...new Set((Array.isArray(c.ids) ? c.ids : []).slice(0, MAX_REPLICONS).map(x => String(x).slice(0, 200)).filter(Boolean))] },
    reviewedOnly: !!d.reviewedOnly,
    ids: { text: words(i.text, MAX_ID_TEXT), mode: i.mode === 'keep' ? 'keep' : 'add' },
    added: accessionList(d.added),
    removed: accessionList(d.removed),
    // proteins from outside the genome, added by hand (see outsideCandidates.js)
    outside: cleanOutside(d.outside)
  };
}

function counts(accessions, byAccession) {
  let reviewed = 0;
  for (const a of accessions) if (byAccession.get(a).reviewed) reviewed += 1;
  return { count: accessions.size, reviewed, unreviewed: accessions.size - reviewed };
}

function genesFor(model, accession) {
  return model.genome ? (model.genesOf.get(accession) || []).map(rank => model.genome.genes[rank]) : [];
}

// gene rank -> its position in its replicon's order
function repliconPositions(genome) {
  const at = new Map();
  genome.replicons.forEach(r => r.genes.forEach((rank, i) => at.set(rank, i)));
  return at;
}

// Bases between two genes of one replicon, the shorter way round a circle; 0
// when they overlap.
function distance(a, b, replicon) {
  if (a.start <= b.end && b.start <= a.end) return 0;
  const [first, second] = a.start < b.start ? [a, b] : [b, a];
  const straight = Math.max(0, second.start - first.end - 1);
  if (!replicon.circular) return straight;
  return Math.min(straight, Math.max(0, replicon.length - second.end + first.start - 1));
}

// For every gene near an anchor gene: how far from the closest one. `genes` is
// the number of genes along the BAIT's strand (positive: downstream).
function relations(model, anchorRanks) {
  const out = new Map();
  if (!model.genome) return out;
  const { genome } = model;
  const at = repliconPositions(genome);
  for (const anchorRank of anchorRanks) {
    const anchor = genome.genes[anchorRank];
    const replicon = genome.replicons[anchor.repliconIndex];
    const n = replicon.genes.length;
    for (const rank of replicon.genes) {
      const gene = genome.genes[rank];
      let offset = at.get(rank) - at.get(anchorRank);
      if (replicon.circular) {
        if (offset > n / 2) offset -= n;
        else if (offset < -n / 2) offset += n;
      }
      const found = {
        genes: anchor.strand === '-' ? -offset || 0 : offset,
        bp: distance(anchor, gene, replicon),
        sameStrand: gene.strand === anchor.strand,
        anchorRank
      };
      const best = out.get(rank);
      if (!best || Math.abs(found.genes) < Math.abs(best.genes) || (Math.abs(found.genes) === Math.abs(best.genes) && found.bp < best.bp)) out.set(rank, found);
    }
  }
  return out;
}

// The genes predicted to be in an operon with an anchor gene: an unbroken run
// on the same strand, each gap to the next at most maxGap bases.
function operonRanks(model, anchorRanks, maxGap) {
  const out = new Map(); // rank -> anchor rank
  if (!model.genome) return out;
  const { genome } = model;
  const at = repliconPositions(genome);
  for (const anchorRank of anchorRanks) {
    const anchor = genome.genes[anchorRank];
    const replicon = genome.replicons[anchor.repliconIndex];
    const n = replicon.genes.length;
    out.set(anchorRank, anchorRank);
    for (const step of [1, -1]) {
      let previous = anchor;
      for (let k = 1; k < n; k += 1) {
        let i = at.get(anchorRank) + step * k;
        if (i < 0 || i >= n) {
          if (!replicon.circular) break;
          i = (i + n) % n;
        }
        const next = genome.genes[replicon.genes[i]];
        let gap = step > 0 ? next.start - previous.end - 1 : previous.start - next.end - 1;
        if (replicon.circular && gap < -replicon.length / 2) gap += replicon.length;
        if (next.strand !== anchor.strand || gap > maxGap) break;
        out.set(next.rank, anchorRank);
        previous = next;
      }
    }
  }
  return out;
}

function geneLabel(model, rank, nameOfAccession) {
  const gene = model.genome.genes[rank];
  return nameOfAccession.get(rank) || gene.name || gene.locusTag || 'the bait gene';
}

// Every name a protein can be asked for by.
function idsOf(model, entry) {
  const a = model.annotation.get(entry.accession);
  const genes = genesFor(model, entry.accession);
  return [
    entry.accession, entry.entry, entry.gene,
    ...(a ? [a.gene, ...a.synonyms, ...a.locusTags, ...a.proteinIds] : []),
    ...genes.flatMap(g => [g.locusTag, g.name, ...g.proteinIds])
  ].filter(Boolean);
}

// The ids in pasted or uploaded text: separated by spaces, commas, semicolons
// or lines; of a FASTA header the accession is taken, sequence lines skipped.
function parseIdText(text) {
  const out = [];
  const fasta = /^\s*>/m.test(String(text));
  for (const line of String(text).split(/\r?\n/)) {
    if (fasta) {
      const header = /^\s*>\s*(\S+)/.exec(line);
      if (!header) continue;
      const parts = header[1].split('|');
      out.push(parts.length > 1 && parts[1] ? parts[1] : parts[0]);
      continue;
    }
    for (const token of line.split(/[\s,;]+/)) {
      const clean = token.replace(/^["']+|["']+$/g, '');
      if (clean) out.push(clean);
    }
  }
  return [...new Set(out)].slice(0, MAX_IDS);
}

// id text -> { matched: Map(accession -> [ids as written]), unmatched: [ids] }
function matchIds(model, text) {
  const tokens = parseIdText(text);
  const matched = new Map();
  const unmatched = [];
  if (tokens.length === 0) return { matched, unmatched, total: 0 };
  const index = new Map();
  for (const entry of model.entries) {
    for (const id of idsOf(model, entry)) {
      const key = id.toUpperCase();
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(entry.accession);
    }
  }
  for (const token of tokens) {
    const key = token.toUpperCase();
    const found = index.get(key) || index.get(key.replace(/\.\d+$/, '')) || index.get(key.replace(/-\d+$/, ''));
    if (!found) {
      unmatched.push(token.slice(0, 60));
      continue;
    }
    for (const accession of found) {
      if (!matched.has(accession)) matched.set(accession, []);
      matched.get(accession).push(token.slice(0, 60));
    }
  }
  return { matched, unmatched, total: tokens.length };
}

// "a b, c" -> [['a','b'], ['c']]: any phrase, all words of it.
function phrases(text) {
  return String(text).split(/[,;\n]+/).map(p => p.trim().toLowerCase()).filter(Boolean).slice(0, MAX_PHRASES)
    .map(p => ({ text: p, words: p.split(/\s+/) }));
}

function fieldText(entry, a, field) {
  if (field === 'name') return a ? a.allNames : entry.description;
  if (!a) return '';
  if (field === 'function') return a.functionText;
  if (field === 'keywords') return a.keywords.join('; ');
  if (field === 'go') return [...a.go.process, ...a.go.function, ...a.go.component].map(t => `${t.id} ${t.name}`).join('; ');
  if (field === 'domains') return [...a.interpro, ...a.pfam].map(t => `${t.id} ${t.name}`).join('; ');
  return a.families;
}

const FIELD_LABELS = { name: 'protein name', function: 'function text', keywords: 'keywords', go: 'GO terms', domains: 'InterPro/Pfam', families: 'protein family' };

// The terms of one record, as { type, id, label }.
function termsOf(a) {
  return [
    ...a.keywords.map(k => ({ type: 'keyword', id: k, label: k })),
    ...[...a.go.process, ...a.go.function, ...a.go.component].map(t => ({ type: 'go', id: t.id, label: t.name })),
    ...a.interpro.map(t => ({ type: 'interpro', id: t.id, label: t.name })),
    ...a.pfam.map(t => ({ type: 'pfam', id: t.id, label: t.name })),
    ...(a.families ? [{ type: 'family', id: a.families.slice(0, 200), label: a.families.slice(0, 200) }] : [])
  ];
}

function functionMatch(entry, a, settings, wanted) {
  const why = [];
  for (const phrase of wanted) {
    const field = settings.fields.find(f => {
      const text = String(fieldText(entry, a, f) || '').toLowerCase();
      return phrase.words.every(w => text.includes(w));
    });
    if (field) why.push(`"${phrase.text}" in ${FIELD_LABELS[field]}`);
  }
  if (a && settings.terms.length) {
    const has = new Set(termsOf(a).map(t => `${t.type} ${t.id}`));
    for (const term of settings.terms) {
      if (has.has(`${term.type} ${term.id}`)) why.push(`${TERM_LABELS[term.type]} ${term.label || term.id}`);
    }
  }
  return why.length ? why.slice(0, 3).join(', ') : null;
}

// The terms found in the proteome, most frequent first, narrowed by `q`.
function suggestTerms(model, q, limit = 40) {
  const wanted = String(q || '').trim().toLowerCase();
  const found = new Map();
  for (const entry of model.entries) {
    const a = model.annotation.get(entry.accession);
    if (!a) continue;
    const seen = new Set();
    for (const term of termsOf(a)) {
      const key = `${term.type} ${term.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!found.has(key)) found.set(key, { ...term, count: 0, reviewed: 0 });
      const item = found.get(key);
      item.count += 1;
      if (entry.reviewed) item.reviewed += 1;
    }
  }
  return [...found.values()]
    .filter(t => !wanted || t.label.toLowerCase().includes(wanted) || t.id.toLowerCase().includes(wanted))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

function locationMatch(a, settings) {
  const found = (a ? a.locations : ['unknown']).filter(key => settings.categories.includes(key) && (key !== 'tm' || (a && a.helices >= settings.minTm)));
  if (!found.length) return null;
  return found.map(key => (key === 'tm' ? `${a.helices} transmembrane ${a.helices === 1 ? 'helix' : 'helices'}` : LOCATION_LABELS[key].toLowerCase())).join(', ');
}

function textMatch(model, entry, wanted) {
  const a = model.annotation.get(entry.accession);
  const hay = [...idsOf(model, entry), entry.description, a ? a.allNames : ''].join(' ').toLowerCase();
  const phrase = wanted.find(p => p.words.every(w => hay.includes(w)));
  return phrase ? `"${phrase.text}"` : null;
}

// Proteins found by a few letters, for picking one by hand: an id or gene name
// written in full first, then ids that start with it, then any mention.
function searchProteins(model, q, limit = 25) {
  const wanted = String(q || '').trim().toLowerCase();
  const parts = wanted.split(/\s+/).filter(Boolean);
  if (wanted.length < 2) return [];
  const found = [];
  for (const entry of model.entries) {
    const a = model.annotation.get(entry.accession);
    const genes = genesFor(model, entry.accession);
    const ids = idsOf(model, entry).map(id => id.toLowerCase());
    const name = (a && a.name) || (!a && genes[0] && genes[0].product) || entry.description;
    let score = null;
    if (ids.includes(wanted)) score = 0;
    else if (ids.some(id => id.startsWith(wanted))) score = 1;
    else {
      const hay = `${ids.join(' ')} ${String(a ? a.allNames : name).toLowerCase()}`;
      if (parts.every(w => hay.includes(w))) score = 2;
    }
    if (score === null) continue;
    found.push({
      score,
      accession: entry.accession,
      gene: (a && a.gene) || entry.gene || '',
      locusTag: genes[0] ? genes[0].locusTag : (a && a.locusTags[0]) || '',
      name,
      reviewed: entry.reviewed,
      length: entry.length
    });
  }
  return found.sort((x, y) => x.score - y.score).slice(0, limit).map(({ score, ...protein }) => protein);
}

function plural(n, one, many) {
  return n === 1 ? one : many;
}

function relationWords(relation, anchorName) {
  if (relation.genes === 0) return `bait gene ${anchorName}`;
  const n = Math.abs(relation.genes);
  const kb = relation.bp >= 1000 ? `${(relation.bp / 1000).toFixed(1)} kb` : `${relation.bp} bp`;
  return `${n} ${plural(n, 'gene', 'genes')} ${relation.genes > 0 ? 'downstream' : 'upstream'} of ${anchorName} (${kb}, ${relation.sameStrand ? 'same' : 'opposite'} strand)`;
}

// anchors: the accessions of the bait's own protein(s) in this proteome (the
// definition's anchors, when it names some, replace the ones found).
function evaluate(model, definition, baitAccessions = []) {
  const def = normalizeDefinition(definition);
  const byAccession = new Map(model.entries.map(e => [e.accession, e]));
  const anchors = (def.anchors && def.anchors.length ? def.anchors : baitAccessions).filter(a => byAccession.has(a));
  const bait = new Set([...baitAccessions, ...anchors]);
  const anchorRanks = [...new Set(anchors.flatMap(a => model.genesOf.get(a) || []))];
  const rankName = new Map();
  for (const a of anchors) {
    const e = byAccession.get(a);
    for (const rank of model.genesOf.get(a) || []) rankName.set(rank, (model.annotation.get(a) || {}).gene || e.gene || (model.genome && model.genome.genes[rank].locusTag) || a);
  }
  const hasGenome = !!model.genome;
  const hasAnnotation = model.annotation.size > 0;
  const rel = relations(model, anchorRanks);
  // a protein's closest gene to the bait
  const nearest = accession => (model.genesOf.get(accession) || []).map(rank => ({ rank, r: rel.get(rank) })).filter(x => x.r)
    .sort((x, y) => Math.abs(x.r.genes) - Math.abs(y.r.genes) || x.r.bp - y.r.bp)[0] || null;

  const warnings = [];
  const steps = [];
  const why = new Map();
  const note = (accession, text) => {
    if (!why.has(accession)) why.set(accession, []);
    why.get(accession).push(text);
  };

  let current = new Set(byAccession.keys());
  steps.push({ key: 'start', label: 'Starting proteome', ...counts(current, byAccession) });
  if (!def.includeBait && bait.size) {
    current = new Set([...current].filter(a => !bait.has(a)));
    steps.push({ key: 'bait', label: "Bait's own proteins left out", ...counts(current, byAccession) });
  }

  let narrowing = 0;
  const narrow = (key, label, test, extra) => {
    const next = new Set();
    for (const accession of current) {
      const reason = test(byAccession.get(accession));
      if (reason === null || reason === undefined || reason === false) continue;
      next.add(accession);
      if (reason !== true) note(accession, reason);
    }
    current = next;
    narrowing += 1;
    const counted = counts(current, byAccession);
    steps.push({ key, label, ...counted, ...(extra ? extra(counted) : {}) });
  };
  const evidence = c => ({ evidence: { curated: c.reviewed, automatic: c.unreviewed } });
  const cannot = (label, reason) => warnings.push(`${label} was not applied: ${reason}`);
  const noGenome = 'the genome annotation is not available.';
  const noAnchor = "none of the bait's proteins is placed on this genome; choose the bait gene.";
  const noAnnotation = 'this proteome has no UniProt annotation.';

  if (def.neighbourhood.on) {
    const n = def.neighbourhood;
    if (!hasGenome) cannot('Gene neighbourhood', noGenome);
    else if (!anchorRanks.length) cannot('Gene neighbourhood', noAnchor);
    else {
      const label = `Within ${n.mode === 'kb' ? `${n.kb} kb` : `${n.genes} ${plural(n.genes, 'gene', 'genes')}`} of the bait${n.sameStrandOnly ? ', same strand' : ''}`;
      narrow('neighbourhood', label, entry => {
        const near = (model.genesOf.get(entry.accession) || []).map(rank => rel.get(rank)).find(r => r
          && (n.mode === 'kb' ? r.bp <= n.kb * 1000 : Math.abs(r.genes) <= n.genes)
          && (!n.sameStrandOnly || r.sameStrand));
        return near ? `neighbour: ${relationWords(near, geneLabel(model, near.anchorRank, rankName))}` : null;
      });
    }
  }
  if (def.operon.on) {
    if (!hasGenome) cannot('Same operon', noGenome);
    else if (!anchorRanks.length) cannot('Same operon', noAnchor);
    else {
      const members = operonRanks(model, anchorRanks, def.operon.maxGap);
      narrow('operon', `Same operon (predicted: same strand, gaps up to ${def.operon.maxGap} bp)`, entry => {
        const rank = (model.genesOf.get(entry.accession) || []).find(r => members.has(r));
        return rank === undefined ? null : `predicted operon of ${geneLabel(model, members.get(rank), rankName)}`;
      });
    }
  }
  if (def.function.on) {
    const wanted = phrases(def.function.text);
    if (!hasAnnotation) cannot('Function and keywords', noAnnotation);
    else if (!wanted.length && !def.function.terms.length) cannot('Function and keywords', 'no word or term is given.');
    else {
      narrow('function', 'Function, keywords, GO, families', entry => {
        const found = functionMatch(entry, model.annotation.get(entry.accession), def.function, wanted);
        return found ? `function: ${found}` : null;
      }, evidence);
    }
  }
  if (def.location.on) {
    if (!hasAnnotation) cannot('Location', noAnnotation);
    else if (!def.location.categories.length) cannot('Location', 'no location is ticked.');
    else {
      narrow('location', 'Subcellular location', entry => {
        const found = locationMatch(model.annotation.get(entry.accession), def.location);
        return found ? `location: ${found}` : null;
      }, evidence);
    }
  }
  if (def.text.on) {
    const wanted = phrases(def.text.query);
    if (!hasAnnotation) cannot('Name or gene search', noAnnotation);
    else if (!wanted.length) cannot('Name or gene search', 'nothing is typed.');
    else {
      narrow('text', 'Name or gene search', entry => {
        const found = textMatch(model, entry, wanted);
        return found ? `name or gene: ${found}` : null;
      });
    }
  }

  const ids = matchIds(model, def.ids.text);
  if (def.ids.mode === 'keep' && ids.total > 0) {
    narrow('ids', 'Only the listed ids', entry => (ids.matched.has(entry.accession) ? `listed id: ${ids.matched.get(entry.accession)[0]}` : null));
  }
  if (def.reviewedOnly) narrow('reviewed', 'Reviewed entries only', entry => (entry.reviewed ? true : null));

  // The chromosomes (replicons) of the genome with how many of the proteins the
  // other filters leave are on each; the chromosome filter itself comes last, so
  // the counts say what ticking a chromosome would give.
  const repliconIds = accession => [...new Set(genesFor(model, accession).map(g => g.replicon))];
  const chromosomes = hasGenome ? model.genome.replicons.map(r => ({ id: r.id, length: r.length, circular: !!r.circular, genes: r.genes.length, candidates: 0 })) : [];
  let unplaced = 0;
  if (hasGenome) {
    const at = new Map(chromosomes.map(c => [c.id, c]));
    for (const accession of current) {
      const ids = repliconIds(accession);
      if (!ids.length) unplaced += 1;
      ids.forEach(id => { if (at.has(id)) at.get(id).candidates += 1; });
    }
  }
  if (def.chromosome.on) {
    if (!hasGenome) cannot('Chromosome', noGenome);
    else {
      // a remembered chromosome this genome does not have is ignored
      const known = new Set([...chromosomes.map(c => c.id), 'unplaced']);
      const picked = def.chromosome.ids.filter(id => known.has(id));
      if (!picked.length) {
        cannot('Chromosome', 'no chromosome is ticked.');
      } else {
      const wanted = new Set(picked);
      narrow('chromosome', `On ${picked.length === 1 ? picked[0] : `${picked.length} chromosomes or plasmids`}`, entry => {
        const ids = repliconIds(entry.accession);
        const found = ids.find(id => wanted.has(id));
        if (found) return `chromosome: ${found}`;
        return !ids.length && wanted.has('unplaced') ? 'not placed on the genome' : null;
      });
      }
    }
  }

  const filtered = narrowing > 0 ? current : new Set();
  const source = new Map([...filtered].map(a => [a, 'filter']));
  if (narrowing > 0) steps.push({ key: 'filtered', label: 'From the filters', ...counts(filtered, byAccession) });

  const final = new Set(filtered);
  if (def.ids.mode === 'add' && ids.total > 0) {
    let added = 0;
    for (const [accession, tokens] of ids.matched) {
      if (!def.includeBait && bait.has(accession)) continue;
      note(accession, `listed id: ${tokens[0]}`);
      if (!final.has(accession)) {
        final.add(accession);
        source.set(accession, 'ids');
        added += 1;
      }
    }
    steps.push({ key: 'idsAdded', label: `Added by id (${added} new)`, ...counts(final, byAccession) });
  }
  const picked = def.added.filter(a => byAccession.has(a));
  if (picked.length) {
    for (const accession of picked) {
      note(accession, 'added by hand');
      if (!final.has(accession)) {
        final.add(accession);
        source.set(accession, 'hand');
      }
    }
    steps.push({ key: 'added', label: 'Added by hand', ...counts(final, byAccession) });
  }
  const removed = def.removed.filter(a => final.has(a));
  removed.forEach(a => final.delete(a));
  if (removed.length) steps.push({ key: 'removed', label: `Removed by hand (${removed.length})`, ...counts(final, byAccession) });
  steps.push({ key: 'final', label: 'Candidate list', ...counts(final, byAccession) });

  const rows = [...final].map(accession => {
    const entry = byAccession.get(accession);
    const a = model.annotation.get(accession);
    const near = nearest(accession);
    const genes = genesFor(model, accession);
    const gene = near ? model.genome.genes[near.rank] : genes[0];
    return {
      accession,
      entry: entry.entry,
      name: (a && a.name) || (gene && gene.product && !a ? gene.product : entry.description),
      gene: (a && a.gene) || entry.gene || (gene && gene.name !== gene.locusTag ? gene.name : '') || '',
      locusTag: (gene && gene.locusTag) || (a && a.locusTags[0]) || '',
      reviewed: entry.reviewed,
      length: entry.length,
      position: gene ? { replicon: gene.replicon, start: gene.start, end: gene.end, strand: gene.strand, order: gene.rank, copies: genes.length } : null,
      relation: near ? { genes: near.r.genes, bp: near.r.bp, sameStrand: near.r.sameStrand, of: geneLabel(model, near.r.anchorRank, rankName) } : null,
      location: a ? a.location || a.locations.filter(k => k !== 'unknown').map(k => LOCATION_LABELS[k]).join('; ') : '',
      helices: a ? a.helices : null,
      signal: a ? a.signal : null,
      function: a ? a.functionText.slice(0, 300) : '',
      why: why.get(accession) || [],
      source: source.get(accession),
      isBait: bait.has(accession)
    };
  }).sort((x, y) => (x.position ? x.position.order : Infinity) - (y.position ? y.position.order : Infinity) || x.accession.localeCompare(y.accession));

  return {
    definition: def,
    steps,
    rows,
    removed: removed.map(a => ({ accession: a, gene: byAccession.get(a).gene })),
    chromosomes: { list: chromosomes, unplaced },
    ids: { total: ids.total, matched: ids.total - ids.unmatched.length, unmatched: ids.unmatched },
    warnings,
    anchors
  };
}

module.exports = {
  FUNCTION_FIELDS, TERM_TYPES, MAX_ROWS,
  normalizeDefinition, evaluate, matchIds, parseIdText, suggestTerms, searchProteins, operonRanks, relations, distance, relationWords
};

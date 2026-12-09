// What the Candidates tab starts with and how it writes a gene's place.
import { count } from './libraryFormat';

export const FUNCTION_FIELDS = [
  ['name', 'protein name'], ['function', 'function text'], ['keywords', 'keywords'],
  ['go', 'GO terms'], ['domains', 'InterPro and Pfam'], ['families', 'protein family']
];

export const EMPTY_DEFINITION = {
  includeBait: false,
  anchors: null,
  neighbourhood: { on: false, mode: 'genes', genes: 10, kb: 10, sameStrandOnly: false },
  operon: { on: false, maxGap: 100 },
  function: { on: false, text: '', fields: FUNCTION_FIELDS.map(([key]) => key), terms: [] },
  location: { on: false, categories: [], minTm: 1 },
  text: { on: false, query: '' },
  chromosome: { on: false, ids: [] },
  reviewedOnly: false,
  ids: { text: '', mode: 'add' },
  added: [],
  removed: [],
  outside: []
};

// A kept or saved definition, with anything it lacks filled in.
export function completeDefinition(kept) {
  const d = kept && typeof kept === 'object' ? kept : {};
  const out = { ...EMPTY_DEFINITION };
  for (const key of Object.keys(EMPTY_DEFINITION)) {
    const base = EMPTY_DEFINITION[key];
    if (d[key] === undefined) continue;
    if (base && typeof base === 'object' && !Array.isArray(base)) out[key] = { ...base, ...(d[key] || {}) };
    else out[key] = d[key];
  }
  return out;
}

export function strandWord(strand) {
  return strand === '-' ? '−' : '+';
}

export function positionText(position) {
  if (!position) return '';
  return `${position.replicon} ${count(position.start)}–${count(position.end)} (${strandWord(position.strand)})`;
}

export function relationText(relation) {
  if (!relation) return '';
  if (relation.genes === 0) return 'bait gene';
  const n = Math.abs(relation.genes);
  const kb = relation.bp >= 1000 ? `${(relation.bp / 1000).toFixed(1)} kb` : `${relation.bp} bp`;
  return `${n} gene${n === 1 ? '' : 's'} ${relation.genes > 0 ? 'downstream' : 'upstream'}, ${kb}, ${relation.sameStrand ? 'same' : 'opposite'} strand`;
}

// Hands the browser a file made on the server.
export function saveFile({ fileName, type, content }) {
  const url = window.URL.createObjectURL(new window.Blob([content], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => window.URL.revokeObjectURL(url), 10000);
}

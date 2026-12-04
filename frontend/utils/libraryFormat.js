// How the Library tab writes sizes and counts (dates go through ./dates).
export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024 * 1024) return `${Math.max(0, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function count(n) {
  return n === null || n === undefined ? '' : Number(n).toLocaleString('en-GB');
}

export function percentText(part, whole) {
  return whole > 0 && part !== null && part !== undefined ? `${((100 * part) / whole).toFixed(1)}%` : '';
}

// "Reviewed 4,403 (100.0%)" in a table cell; '' when UniProt gives no count.
export function reviewedText(p) {
  if (p.reviewedCount === null || p.reviewedCount === undefined) return '';
  return `${count(p.reviewedCount)} (${percentText(p.reviewedCount, p.proteinCount)})`;
}

// A release label as people read it: 2026_04, or 2026_04 with isoforms.
export function releaseText(release) {
  return String(release).endsWith('i') ? `${String(release).slice(0, -1)} (with isoforms)` : String(release);
}

// Only web links from UniProt are followed.
export function safeUrl(url) {
  return /^https?:\/\//i.test(url || '') ? url : '';
}

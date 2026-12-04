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

// "340 reviewed, 3,519 unreviewed" - how every set of proteins is described;
// '' when that was never recorded.
export function splitText(reviewed, unreviewed) {
  if (reviewed === null || reviewed === undefined || unreviewed === null || unreviewed === undefined) return '';
  return `${count(reviewed)} reviewed, ${count(unreviewed)} unreviewed`;
}

// One protein's status.
export function statusText(reviewed) {
  if (reviewed === true) return 'reviewed (Swiss-Prot)';
  if (reviewed === false) return 'unreviewed (TrEMBL)';
  return '';
}

// A release label as people read it: 2026_04, or 2026_04 with isoforms.
export function releaseText(release) {
  return String(release).endsWith('i') ? `${String(release).slice(0, -1)} (with isoforms)` : String(release);
}

// Only web links from UniProt are followed.
export function safeUrl(url) {
  return /^https?:\/\//i.test(url || '') ? url : '';
}

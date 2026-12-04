// What the download button of a proteome says, from what the library holds of
// it and UniProt's current release. A pure function with no imports (it is
// unit-tested from the backend's test run).
//
// From this many proteins a download asks first (the same size from which the
// backend warns "very large").
export const VERY_LARGE_PROTEINS = 20000;

// releases: the release labels held in full (all entries), e.g. '2026_04', or
// '2026_04i' for one taken with isoforms. current: UniProt's release now, ''
// when it could not be asked. isoforms: what a download would take now.
export function downloadChoice(releases, current, isoforms) {
  const held = releases || [];
  if (held.length === 0) return { label: 'Download', disabled: false };
  const same = held.filter(r => r.endsWith('i') === !!isoforms).map(r => r.replace(/i$/, '')).sort();
  const withIsoforms = isoforms ? ', with isoforms' : '';
  if (same.length === 0) {
    return { label: `Download ${isoforms ? 'with' : 'without'} isoforms${current ? ` (${current})` : ''}`, disabled: false };
  }
  const newest = same[same.length - 1];
  if (!current) return { label: `Download current release (have ${newest}${withIsoforms})`, disabled: false };
  if (newest >= current) return { label: `Up to date (${newest}${withIsoforms})`, disabled: true };
  return { label: `Download new release ${current} (have ${newest}${withIsoforms})`, disabled: false };
}

// The labels of one proteome's releases that are held in full. `proteomes` is
// the library listing.
export function heldReleases(proteomes, upid) {
  return (proteomes || [])
    .filter(p => p.upid === upid && p.files.some(f => f.subset === 'all'))
    .map(p => p.release);
}

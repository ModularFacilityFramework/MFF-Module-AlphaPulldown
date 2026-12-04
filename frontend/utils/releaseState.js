// What the download button of a proteome says, from what the library holds of
// it, UniProt's current release and the downloads. Pure functions with no
// imports (they are unit-tested from the backend's test run).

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

// The download that speaks for one proteome and variant: the running one,
// otherwise the newest.
export function latestDownload(downloads, upid, isoforms) {
  const mine = (downloads || []).filter(d => d.upid === upid && d.isoforms === !!isoforms);
  return mine.find(d => d.state === 'downloading') || mine.sort((a, b) => b.id - a.id)[0] || null;
}

// Running, or asked for with a click the download list does not show yet.
// start: what utils/downloadStarts knows of that click ({ id, error }).
export function isDownloading(download, start) {
  if (download && download.state === 'downloading') return true;
  if (!start || start.error) return false;
  return !(start.id && download && download.id >= start.id);
}

// The button: "Downloading…" until the download ends, then what downloadChoice
// says, with why the last attempt failed if it did.
export function buttonState({ releases, current, isoforms, download, start }) {
  if (isDownloading(download, start)) return { label: 'Downloading…', disabled: true, error: '' };
  const choice = downloadChoice(releases, current, isoforms);
  let error = (start && start.error) || '';
  if (!error && download && (download.state === 'error' || download.state === 'interrupted')) {
    error = download.message || 'The download did not finish.';
  }
  return { ...choice, error: choice.disabled ? '' : error };
}

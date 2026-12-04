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

// What the library has of one proteome, for the table's status column.
// proteomes: the library listing; tone picks the colour of the mark.
export function libraryStatus({ proteomes, upid, current, isoforms, downloading }) {
  if (downloading) return { text: 'Downloading…', tone: 'busy' };
  const releases = heldReleases(proteomes, upid);
  const named = (list) => list.map(r => r.replace(/i$/, '')).sort().pop();
  if (releases.length === 0) {
    const partial = (proteomes || []).filter(p => p.upid === upid).map(p => p.release);
    if (partial.length === 0) return { text: 'Not downloaded', tone: '' };
    return { text: `Reviewed entries only (${named(partial)})`, tone: 'warn' };
  }
  const same = releases.filter(r => r.endsWith('i') === !!isoforms);
  if (same.length === 0) return { text: `Downloaded ${isoforms ? 'without' : 'with'} isoforms (${named(releases)})`, tone: 'warn' };
  const newest = named(same);
  const have = `${newest}${isoforms ? ', with isoforms' : ''}`;
  if (!current) return { text: `Downloaded (${have})`, tone: 'ok' };
  if (newest >= current) return { text: `Up to date (${have})`, tone: 'ok' };
  return { text: `New release available (have ${have})`, tone: 'warn' };
}

// The bytes on disk of the release the status speaks of; null when nothing of
// the proteome is held.
export function sizeOnDisk(proteomes, upid, isoforms) {
  const mine = (proteomes || []).filter(p => p.upid === upid);
  const full = mine.filter(p => p.files.some(f => f.subset === 'all'));
  const same = full.filter(p => p.release.endsWith('i') === !!isoforms);
  const from = same.length ? same : full.length ? full : mine;
  const newest = [...from].sort((a, b) => a.release.localeCompare(b.release)).pop();
  return (newest && newest.bytesOnDisk) || null;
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

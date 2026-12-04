// Clicks on a download button the download list does not show yet. Kept outside
// the components, so the button stays "Downloading…" even when the page is left
// and opened again before the server has answered. Once the list shows the
// download, the list alone speaks for it.
import { useEffect, useState } from 'react';

const starts = new Map(); // `${upid}:${variant}` -> { id, refused, error }
const listeners = new Set();
let version = 0;

const keyOf = (upid, isoforms) => `${upid}:${isoforms ? 'isoforms' : 'canonical'}`;

function tell() {
  version += 1;
  listeners.forEach(listener => listener(version));
}

export function startOf(upid, isoforms) {
  return starts.get(keyOf(upid, isoforms)) || null;
}

export function startedIds() {
  return [...starts.values()].map(s => s.id).filter(Boolean);
}

export function hasUnsettledStarts() {
  return [...starts.values()].some(s => !s.error);
}

// Forgets the clicks a fresh download list accounts for.
export function settleStarts(downloads) {
  starts.forEach((s, key) => {
    if (s.refused || (s.id && downloads.some(d => d.id === s.id))) starts.delete(key);
  });
}

// Asks the backend to download. A second click while one is on its way does
// nothing. Never rejects: a failure is kept and shown by the button.
export function startDownload(api, upid, isoforms) {
  const key = keyOf(upid, isoforms);
  const now = starts.get(key);
  if (now && !now.error) return Promise.resolve();
  const entry = { id: null, refused: false, error: '' };
  starts.set(key, entry);
  tell();
  return api.post('/alphapulldown/library/downloads', { upid, isoforms: !!isoforms })
    .then(res => { starts.set(key, { ...entry, id: res.data.id }); })
    .catch(err => {
      // 409: someone else's click got there first - it is downloading
      const refused = !!err.response && err.response.status === 409;
      starts.set(key, { ...entry, refused, error: refused ? '' : (err.response?.data?.error || err.message) });
    })
    .then(tell);
}

// Re-renders the caller when a click is made or answered; the number changes
// each time, for effects that then reload the download list.
export function useDownloadStarts() {
  const [seen, setSeen] = useState(version);
  useEffect(() => {
    listeners.add(setSeen);
    setSeen(version);
    return () => { listeners.delete(setSeen); };
  }, []);
  return seen;
}

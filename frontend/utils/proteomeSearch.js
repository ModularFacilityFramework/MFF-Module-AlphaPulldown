// One way to search UniProt for proteomes, used by the Library tab and the
// Bait tab's genome search: every match, the reference proteomes first, a
// total, the rest on request. The words searched for are kept per user; the
// results are too many to keep, so they are asked for again (the server
// remembers the answer) when the page comes back.
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePageState } from './pageState';

const isTextOrNull = v => v === null || typeof v === 'string';
const message = err => err.response?.data?.error || err.message;

// stateKey: the page-state key that keeps the words searched for.
export function useProteomeSearch(api, stateKey) {
  const [searchedFor, setSearchedFor] = usePageState(stateKey, null, isTextOrNull);
  const [found, setFound] = useState(null); // { q, results, total, referenceTotal, next }
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState('');
  const foundRef = useRef(null);
  const restored = useRef(false);
  foundRef.current = found;

  const search = useCallback(q => {
    setFinding(true);
    setError('');
    return api.get('/alphapulldown/library/search', { params: { q } })
      .then(res => {
        setSearchedFor(q);
        setFound({ q, results: res.data.results, total: res.data.total, referenceTotal: res.data.referenceTotal, next: res.data.next || '' });
      })
      .catch(err => setError(message(err)))
      .finally(() => setFinding(false));
  }, [api, setSearchedFor]);

  useEffect(() => {
    if (searchedFor && !restored.current) { restored.current = true; search(searchedFor); }
  }, [searchedFor, search]);

  // The next page of what the last search found.
  const more = useCallback(() => {
    const now = foundRef.current;
    if (!now || !now.next) return Promise.resolve();
    setFinding(true);
    setError('');
    return api.get('/alphapulldown/library/search', { params: { q: now.q, more: now.next } })
      .then(res => setFound(prev => (prev && prev.q === now.q ? { ...prev, results: [...prev.results, ...res.data.results], next: res.data.next || '' } : prev)))
      .catch(err => setError(message(err)))
      .finally(() => setFinding(false));
  }, [api]);

  const clear = useCallback(() => { restored.current = true; setFound(null); setSearchedFor(null); setError(''); }, [setSearchedFor]);

  return { found, finding, error, search, more, clear };
}

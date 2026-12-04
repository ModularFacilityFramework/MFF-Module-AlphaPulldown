// The Bait tab's automatic genome: the first chain started from a UniProt ID
// sets it, from the entry's proteome cross-reference, unless the user chose
// the genome by hand; and the chains of an unsaved bait are checked against
// the genome as they stand, so the result is seen at once.
import { useEffect, useState } from 'react';

const CHECK_AFTER_MS = 500;

// The accession of a chain whose UniProt entry has been fetched, else ''.
function fetchedAccession(chain) {
  if (chain.origin !== 'uniprot') return '';
  const accession = chain.accession.trim().toUpperCase();
  return chain.info && chain.info.accession === accession ? accession : '';
}

// The genome a draft takes from the answer about its first chain's entry.
export function genomeFromPick(pick) {
  return { ...pick.genome, via: 'chain', fromAccession: pick.accession, input: '' };
}

export default function useGenomeFromChains({ api, draft, setDraft, enabled, check, landed }) {
  const [pick, setPick] = useState(null); // { accession, genome, reason }
  const [preview, setPreview] = useState(null); // { key, chains, chimera }
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const chains = draft ? draft.chains : [];
  const first = chains.map(fetchedAccession).find(Boolean) || '';
  const genome = draft ? draft.genome : null;

  useEffect(() => {
    if (!enabled || !first) {
      setPick(null);
      return undefined;
    }
    let alive = true;
    setError('');
    setBusy(`Finding the proteome of ${first}...`);
    api.get('/alphapulldown/target/chain-genome', { params: { accession: first } })
      .then(res => { if (alive) setPick(res.data); })
      .catch(err => { if (alive) { setPick(null); setError(err.response?.data?.error || err.message); } })
      .finally(() => { if (alive) setBusy(''); });
    return () => { alive = false; };
  }, [api, enabled, first]);

  // The app's own choice follows the first chain; a choice by hand is never overridden.
  useEffect(() => {
    if (!enabled || !draft) return;
    const mine = !draft.genome || draft.genome.via === 'chain';
    if (!mine) return;
    if (pick && pick.accession === first) {
      const from = draft.genome && draft.genome.fromAccession;
      if (pick.genome && from !== pick.accession) setDraft(prev => ({ ...prev, genome: genomeFromPick(pick) }));
      else if (!pick.genome && draft.genome) setDraft(prev => ({ ...prev, genome: null }));
    } else if (draft.genome && !draft.chains.some(c => c.origin === 'uniprot' && c.accession.trim().toUpperCase() === draft.genome.fromAccession)) {
      // the entry it came from is no longer in the bait
      setDraft(prev => ({ ...prev, genome: null }));
    }
  }, [enabled, draft, pick, first, setDraft]);

  const body = enabled && check && genome
    ? JSON.stringify({
      genomeUpid: genome.upid,
      chains: chains.map(c => ({ origin: c.origin, accession: c.origin === 'uniprot' ? c.accession.trim().toUpperCase() : undefined, sequence: fetchedAccession(c) || c.origin !== 'uniprot' ? c.sequence : '', label: c.label }))
    })
    : '';
  const key = body ? `${landed}:${body}` : '';

  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      api.post('/alphapulldown/target/check', JSON.parse(key.slice(key.indexOf(':') + 1)))
        .then(res => { if (alive) setPreview({ key, ...res.data }); })
        .catch(err => { if (alive) setError(err.response?.data?.error || err.message); });
    }, CHECK_AFTER_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [api, key]);

  return {
    pick: pick && pick.accession === first ? pick : null,
    // only the answer for the chains as they are now
    preview: preview && preview.key === key ? preview : null,
    busy,
    error,
    takePick: () => { if (pick && pick.genome) setDraft(prev => ({ ...prev, genome: genomeFromPick(pick) })); }
  };
}

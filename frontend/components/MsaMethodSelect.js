// "MSA method": how the alignments of a run are made, jackhmmer (what every
// existing feature was made with) or MMseqs2. One choice for every run that
// uses alignments, remembered per user. A method that is not there yet is
// shown but cannot be chosen. A set is never switched silently: the run uses
// the method chosen here, and builds that method's set when it is missing.
import React, { useEffect, useState } from 'react';
import { usePageState } from '../utils/pageState';
import { HelpIcon } from '../utils/help';
import { formatDate } from '../utils/dates';

const KNOWN = ['jackhmmer', 'mmseqs2'];
const FALLBACK = [{ id: 'jackhmmer', label: 'jackhmmer', available: true, reason: '' }, { id: 'mmseqs2', label: 'MMseqs2', available: false, reason: 'not installed yet' }];

// { method, methods, setMethod }: the method to use now (the remembered one when it can be used, else jackhmmer).
export function useMsaMethod(api) {
  const [chosen, setChosen] = usePageState('msa-method', 'jackhmmer', value => KNOWN.includes(value));
  const [methods, setMethods] = useState(FALLBACK);
  useEffect(() => {
    let alive = true;
    api.get('/alphapulldown/msa-methods').then(data => { if (alive && data && Array.isArray(data.methods)) setMethods(data.methods); }).catch(() => {});
    return () => { alive = false; };
  }, [api]);
  const usable = methods.find(m => m.id === chosen && m.available);
  return { method: usable ? usable.id : 'jackhmmer', methods, setMethod: setChosen };
}

function MsaMethodSelect({ state, disabled = false }) {
  return (
    <label>
      MSA method{' '}
      <select className="mff-input" aria-label="MSA method" value={state.method} disabled={disabled} onChange={e => state.setMethod(e.target.value)}>
        {state.methods.map(m => <option key={m.id} value={m.id} disabled={!m.available}>{m.available ? m.label : `${m.label} (${m.reason || 'not installed yet'})`}</option>)}
      </select>
      {' '}<HelpIcon page="alphapulldown" anchor="msa-method" label="Help on the MSA method" />
    </label>
  );
}

// The method a run used, as one line for its card.
export function MsaMethodLine({ msa }) {
  if (!msa) return null;
  return <span className="mff-muted">{`MSA method: ${msa.label || msa.method}${msa.store ? ` (set ${msa.store})` : ''}`}</span>;
}

// What a protein list shows in its "MSA sets" column: the sets the shared store holds for the protein, with the
// date each was made, e.g. "jackhmmer 21/12/2026, MMseqs2 -". sets: { jackhmmer: 'when'|null, mmseqs2: 'when'|null }.
export function setsText(sets) {
  const one = (label, when) => `${label} ${when === null || when === undefined ? '-' : (when ? formatDate(when) : 'yes')}`;
  const s = sets || {};
  return `${one('jackhmmer', s.jackhmmer)}, ${one('MMseqs2', s.mmseqs2)}`;
}

export default MsaMethodSelect;

// Sending finished folds of a screen to ABCFold: the ones ticked by hand (any
// number), and the best of the screen (interface ipTM of at least 0.6, the ten
// best), which also go by themselves when the screen ends. The page says which
// folds went and why. No question is asked before anything is sent.
import React, { useCallback, useEffect, useState } from 'react';
import { usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';
import { formatDateTime } from '../../utils/dates';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { SearchBox, useSearchedRows } from '../../utils/searchBox';
import { formatScore } from '../../utils/screenPatterns';

const message = err => err.response?.data?.error || err.message;
// what is sent: AlphaFold 3, one seed, templates on, as the best of a screen is
const SEND = { engines: ['alphafold3'], seeds: 1, templates: true };

// The folds ticked in a screen's results or summary, kept per user.
export function useTicked(screenId) {
  const [ticked, setTicked] = usePageState(`screen:ticked:${screenId}`, [], v => Array.isArray(v) && v.every(Number.isInteger));
  const toggle = ord => setTicked(ticked.includes(ord) ? ticked.filter(o => o !== ord) : [...ticked, ord]);
  return { ticked, toggle, clear: () => setTicked([]) };
}

// The one button for what is ticked.
export function SendTicked({ api, screen, ticked, onSent, canSend }) {
  const [state, setState] = useState({ busy: false, text: '', error: '' });
  const send = () => {
    setState({ busy: true, text: '', error: '' });
    api.post(`/alphapulldown/screens/${screen.id}/models`, { ...SEND, folds: ticked })
      .then(() => {
        setState({ busy: false, text: `${ticked.length} fold${ticked.length === 1 ? '' : 's'} sent to ABCFold. The modelling run is in the Modelling tab.`, error: '' });
        if (onSent) onSent();
      })
      .catch(err => setState({ busy: false, text: '', error: message(err) }));
  };
  return (
    <span data-send-ticked>
      <button type="button" className="mff-btn mff-btn-primary" disabled={!canSend || state.busy || ticked.length === 0} onClick={send}>
        {state.busy ? 'Sending…' : `Send to ABCFold${ticked.length > 0 ? ` (${ticked.length} ticked)` : ''}`}
      </button>
      {state.text && <span className="mff-hint">{` ${state.text}`}</span>}
      {state.error && <span className="mff-danger-text" role="alert">{` ${state.error}`}</span>}
    </span>
  );
}

const SOURCE_TEXT = { best: 'sent by hand with "Send the best to ABCFold"', 'auto-best': 'sent automatically when the screen ended' };

// What the best folds are, why, and what has been sent.
export function BestPanel({ api, screen, canSend, refreshKey }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = usePageState(`screen:best-open:${screen.id}`, true, v => typeof v === 'boolean');
  const load = useCallback(() => api.get(`/alphapulldown/screens/${screen.id}/best`)
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(message(err))), [api, screen.id]);
  useEffect(() => { load(); }, [load, refreshKey, screen.counts.done]);
  const picks = data ? data.picks : [];
  const search = useSearchedRows(picks, { rememberAs: 'alphapulldown.screen.best' });
  const table = useSortedRows(search.rows, {
    rank: { value: p => p.rank, type: 'number' },
    candidate: { value: p => p.candidate || '', type: 'text' },
    pattern: { value: p => p.pattern, type: 'text' },
    score: { value: p => p.score, type: 'number' }
  }, { rememberAs: 'alphapulldown.screen.best', defaultSort: { column: 'rank', direction: 'asc' } });
  const send = () => {
    setBusy(true);
    setError('');
    api.post(`/alphapulldown/screens/${screen.id}/best`)
      .then(load)
      .catch(err => setError(message(err)))
      .finally(() => setBusy(false));
  };
  if (!data) return error ? <p className="mff-danger-text">{error}</p> : null;
  return (
    <div data-best>
      <div className="mff-box-head"><h4 className="mff-box-title">
        <button type="button" className="mff-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
        {' '}The best folds for ABCFold <HelpIcon page="alphapulldown" anchor="best" label="Help on the best folds" />
      </h4></div>
      <p className="mff-hint">
        {`The best folds go to ABCFold (AlphaFold 3) by themselves when the screen ends: ${data.rule.text}. ${picks.length === 0 ? 'No finished fold passes yet.' : `${picks.length} fold${picks.length === 1 ? ' passes' : 's pass'} now.`}`}
      </p>
      {data.runs.map(r => (
        <p key={r.id} className="mff-hint">{`${r.name}: ${SOURCE_TEXT[r.source] || r.source}, ${formatDateTime(r.createdAt)}.`}</p>
      ))}
      {error && <p className="mff-danger-text" role="alert">{error}</p>}
      <button type="button" className="mff-btn mff-btn-primary" disabled={!canSend || busy || picks.length === 0} onClick={send}>{busy ? 'Sending…' : 'Send the best to ABCFold'}</button>
      {open && picks.length > 0 && (
        <>
        <SearchBox search={search} placeholder="Search the folds" />
        <div className="mff-table-wrap">
          <table className="mff-table">
            <thead>
              <tr>
                <SortHeader table={table} column="rank" className="mff-num">Place</SortHeader>
                <SortHeader table={table} column="candidate">Candidate</SortHeader>
                <SortHeader table={table} column="pattern">Fold</SortHeader>
                <SortHeader table={table} column="score" className="mff-num">Interface ipTM</SortHeader>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(p => (
                <tr key={p.ord}>
                  <td className="mff-num">{p.rank}</td>
                  <td className="mff-mono">{p.candidate}</td>
                  <td>{p.pattern}</td>
                  <td className="mff-num">{formatScore(p.score)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}

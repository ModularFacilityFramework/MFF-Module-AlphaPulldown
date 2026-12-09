// The screens of one bait: how far each is, and the results table of the one
// that is open (candidates with their scores, sortable, filtered, exported).
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import styles from '../../styles/SequencesTab.module.css';
import { usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';
import { formatDateTime } from '../../utils/dates';
import { count } from '../../utils/libraryFormat';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import CollapsibleList, { candidatesText } from '../CollapsibleList';
import { STATE_TEXT, estimateText, foldsToCsv, formatScore, judgeValue } from '../../utils/screenPatterns';

const message = err => err.response?.data?.error || err.message;
const POLL_MS = 10000;

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Results({ coreApi, screen }) {
  const { api } = coreApi;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [stateFilter, setStateFilter] = usePageState(`screen:filter-state:${screen.targetId}`, 'all', v => typeof v === 'string');
  const [search, setSearch] = usePageState(`screen:filter-text:${screen.targetId}`, '', v => typeof v === 'string');
  const [hideControls, setHideControls] = usePageState(`screen:hide-controls:${screen.targetId}`, false, v => typeof v === 'boolean');

  useEffect(() => {
    let alive = true;
    const load = () => api.get(`/alphapulldown/screens/${screen.id}/folds`)
      .then(res => { if (alive) { setData(res.data); setError(''); } })
      .catch(err => { if (alive) setError(message(err)); });
    load();
    const timer = screen.active ? setInterval(load, POLL_MS) : null;
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [api, screen.id, screen.active]);

  const rows = useMemo(() => {
    const folds = data ? data.folds : [];
    const needle = search.trim().toLowerCase();
    return folds.filter(f => (stateFilter === 'all' || f.state === stateFilter)
      && !(hideControls && f.control)
      && (!needle || `${f.candidate || ''} ${f.candidateDescription} ${f.spec}`.toLowerCase().includes(needle)));
  }, [data, stateFilter, search, hideControls]);

  const num = pick => f => (f.scores ? pick(f.scores) : null);
  const table = useSortedRows(rows, {
    candidate: { value: f => f.candidate || '', type: 'text' },
    description: { value: f => f.candidateDescription, type: 'text' },
    pattern: { value: f => f.pattern, type: 'text' },
    residues: { value: f => f.residues, type: 'number' },
    state: { value: f => STATE_TEXT[f.state] || f.state, type: 'text' },
    iptm: { value: num(s => s.iptm), type: 'number' },
    ptm: { value: num(s => s.ptm), type: 'number' },
    interface: { value: num(s => s.interfaceIptmBest), type: 'number' },
    pae: { value: num(s => s.interfacePaeMinBest), type: 'number' },
    ipsae: { value: num(s => judgeValue(s.judge, ['ipsae'])), type: 'number' },
    pdockq2: { value: num(s => judgeValue(s.judge, ['pdockq2'])), type: 'number' }
  }, { rememberAs: 'alphapulldown.screen.results' });

  if (error && !data) return <p className={styles.errorText}>{error}</p>;
  if (!data) return <p className={styles.muted}>Reading the results…</p>;
  const candidateCount = new Set(data.folds.filter(f => f.candidate && !f.control).map(f => f.candidate)).size;
  return (
    <CollapsibleList stateKey={`screen-results:${screen.targetId}`} summary={candidatesText(candidateCount, `, ${count(data.folds.length)} folds`)}>
    <div>
      <div className={styles.controls}>
        <label>State <select className={styles.select} value={stateFilter} onChange={e => setStateFilter(e.target.value)}>
          <option value="all">All</option>
          {Object.entries(STATE_TEXT).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select></label>
        <label>Search <input className={styles.input} type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Accession or name" /></label>
        <label className={styles.checkboxField}><input type="checkbox" checked={hideControls} onChange={e => setHideControls(e.target.checked)} /><span>Hide the controls</span></label>
        <button type="button" className={styles.btnGray} onClick={() => download(`${screen.name.replace(/[^A-Za-z0-9_.-]+/g, '_')}.csv`, foldsToCsv(table.rows))}>Download as CSV</button>
      </div>
      {data.truncated && <p className={styles.warningBanner}>Only the first folds are listed.</p>}
      <p className={styles.hint}>
        Interface ipTM is the best of the bait-candidate chain pairs and can be compared between folds of different sizes; the whole-complex ipTM cannot.
        ipSAE and pDockQ2 come from AlphaJudge. {count(table.rows.length)} of {count(data.folds.length)} folds shown.
      </p>
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead>
            <tr>
              <SortHeader table={table} column="candidate">Candidate</SortHeader>
              <SortHeader table={table} column="description">Protein</SortHeader>
              <SortHeader table={table} column="pattern">Fold</SortHeader>
              <SortHeader table={table} column="residues" className={styles.numeric}>Residues</SortHeader>
              <SortHeader table={table} column="state">State</SortHeader>
              <SortHeader table={table} column="interface" className={styles.numeric}>Interface ipTM</SortHeader>
              <SortHeader table={table} column="ipsae" className={styles.numeric}>ipSAE</SortHeader>
              <SortHeader table={table} column="pdockq2" className={styles.numeric}>pDockQ2</SortHeader>
              <SortHeader table={table} column="pae" className={styles.numeric}>Interface PAE min</SortHeader>
              <SortHeader table={table} column="iptm" className={styles.numeric}>ipTM</SortHeader>
              <SortHeader table={table} column="ptm" className={styles.numeric}>pTM</SortHeader>
            </tr>
          </thead>
          <tbody>
            {table.rows.map(f => {
              const s = f.scores;
              return (
                <tr key={f.ord}>
                  <td className={styles.mono}>{f.control ? `${f.control} only` : f.candidate}</td>
                  <td>{f.candidateDescription}</td>
                  <td title={f.spec}>{f.pattern}</td>
                  <td className={styles.numeric}>{count(f.residues)}</td>
                  <td>{STATE_TEXT[f.state] || f.state}</td>
                  <td className={styles.numeric}>{s ? formatScore(s.interfaceIptmBest) : ''}</td>
                  <td className={styles.numeric}>{s ? formatScore(judgeValue(s.judge, ['ipsae'])) : ''}</td>
                  <td className={styles.numeric}>{s ? formatScore(judgeValue(s.judge, ['pdockq2'])) : ''}</td>
                  <td className={styles.numeric}>{s ? formatScore(s.interfacePaeMinBest, 1) : ''}</td>
                  <td className={styles.numeric}>{s ? formatScore(s.iptm) : ''}</td>
                  <td className={styles.numeric}>{s ? formatScore(s.ptm) : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
    </CollapsibleList>
  );
}

function ScreenRuns({ coreApi, target, newestId, canEdit }) {
  const { api } = coreApi;
  const targetId = target.id;
  const [screens, setScreens] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = usePageState(`screen:open:${targetId}`, null, v => v === null || Number.isInteger(v));

  const load = useCallback(() => api.get(`/alphapulldown/targets/${targetId}/screens`)
    .then(res => { setScreens(res.data.screens); setError(''); })
    .catch(err => setError(message(err))), [api, targetId]);

  useEffect(() => { load(); }, [load, newestId]);
  const anyActive = !!screens && screens.some(s => s.active);
  useEffect(() => {
    if (!anyActive) return undefined;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [anyActive, load]);
  useEffect(() => { if (newestId) setOpenId(newestId); }, [newestId, setOpenId]);

  const act = (promise) => promise.then(load).catch(err => setError(message(err)));
  if (screens === null) return error ? <p className={styles.errorText}>{error}</p> : null;
  if (screens.length === 0) return null;
  const open = screens.find(s => s.id === openId) || null;
  return (
    <div>
      <h4 className={styles.sectionTitle}>Screens of this bait <HelpIcon page="alphapulldown" anchor="results" label="Help on the results" /></h4>
      {error && <p className={styles.errorText} role="alert">{error}</p>}
      <ul>
        {screens.map(s => {
          const c = s.counts;
          const finished = c.done + c.failed + c.oom + c.stopped;
          return (
            <li key={s.id}>
              <strong>{s.name}</strong>{` · ${formatDateTime(s.createdAt)}${s.predictor === 'multimer' ? ' · AlphaFold-Multimer' : ''} · ${count(c.done)} of ${count(s.total - c.too_big)} folds done${s.ownerName ? ` · made by ${s.ownerName}` : ''}`}
              {c.running > 0 ? `, ${count(c.running)} running` : ''}{c.failed + c.oom > 0 ? `, ${count(c.failed + c.oom)} failed` : ''}{c.stopped > 0 ? `, ${count(c.stopped)} stopped` : ''}
              {s.active ? (s.remaining && s.remaining.available ? ` · ${estimateText(s.remaining, true)}` : '') : finished > 0 ? ' · finished' : ''}
              {s.statusError ? ` · ${s.statusError}` : ''}{' '}
              <button type="button" className={styles.btnGray} onClick={() => setOpenId(open && open.id === s.id ? null : s.id)}>{open && open.id === s.id ? 'Hide results' : 'Show results'}</button>{' '}
              {canEdit !== false && s.mine !== false && s.active && <button type="button" className={styles.btnGray} onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/cancel`))}>Stop</button>}{' '}
              {canEdit !== false && s.mine !== false && !s.active && c.stopped > 0 && <button type="button" className={styles.btnBlue} onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/resume`))}>{`Continue the ${count(c.stopped)} stopped fold${c.stopped === 1 ? '' : 's'}`}</button>}{' '}
              {canEdit !== false && s.mine !== false && !s.active && <button type="button" className={styles.btnRed} onClick={() => { if (window.confirm('Delete this screen and its folder? Its results are lost.')) act(api.delete(`/alphapulldown/screens/${s.id}`)); }}>Delete</button>}
              {(s.problems || []).map(p => (
                <div key={p.batch} className={styles.errorText} data-problem>
                  {`Batch ${p.batch}${p.jobId ? ` (Slurm job ${p.jobId})` : ''}, ${count(p.folds)} fold${p.folds === 1 ? '' : 's'} not finished: ${p.reason}`}
                </div>
              ))}
            </li>
          );
        })}
      </ul>
      {open && <Results coreApi={coreApi} screen={open} />}
    </div>
  );
}

export default ScreenRuns;

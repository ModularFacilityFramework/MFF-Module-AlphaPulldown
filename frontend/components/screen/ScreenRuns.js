// The screens of one bait: how far each is, and the results table of the one
// that is open (candidates with their scores, sortable, filtered, exported).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styles from '../../styles/SequencesTab.module.css';
import { usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';
import { formatDateTime } from '../../utils/dates';
import { count } from '../../utils/libraryFormat';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import ResultsPlot, { PLOT_SCORES, pairName } from './ResultsPlot';
import { BestPanel, SendTicked, useTicked } from './SendToAbcfold';
import OpenInMoorhen from '../OpenInMoorhen';
import { fetchFoldModels } from '../../utils/foldModels';
import { STATE_TEXT, estimateText, foldsToCsv, formatScore, judgeValue } from '../../utils/screenPatterns';

const message = err => err.response?.data?.error || err.message;
const POLL_MS = 10000;
// AlphaJudge's columns by their whole names ('ipsae' alone would also match its cut-off setting)
const IPSAE = ['interface_ipsae', 'ipsae'];
const PDOCKQ2 = ['interface_pdockq2', 'pdockq2'];
// interface ipTM is comparable between folds of different sizes
const BEST_FIRST = { column: 'interface', direction: 'desc' };

function download(name, content) {
  const url = URL.createObjectURL(typeof content === 'string' ? new Blob([content], { type: 'text/csv' }) : content);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

// One result, opened from the graph or the table: every score it has, and its
// model to take away.
function ResultDetail({ coreApi, screen, fold, onClose }) {
  const [error, setError] = useState('');
  const box = useRef(null);
  useEffect(() => { if (box.current && box.current.scrollIntoView) box.current.scrollIntoView({ block: 'nearest' }); }, [fold.ord]);
  const s = fold.scores;
  const named = PLOT_SCORES.map(score => [score.label, s ? formatScore(score.pick(s), score.digits) : '']).filter(([, value]) => value !== '');
  const judged = Object.entries((s && s.judge) || {}).filter(([, value]) => typeof value === 'number');
  const save = () => {
    setError('');
    coreApi.api.get(`/alphapulldown/screens/${screen.id}/folds/${fold.ord}/model`, { responseType: 'blob' })
      .then(res => download(`${screen.name}_${pairName(fold)}_${fold.ord}.${s.model.endsWith('.pdb') ? 'pdb' : 'cif'}`.replace(/[^A-Za-z0-9_.-]+/g, '_'), res.data))
      .catch(() => setError('The model file could not be read.'));
  };
  return (
    <div ref={box} className={styles.panel} data-result>
      <p>
        <strong>{pairName(fold)}</strong>{fold.candidateDescription ? ` · ${fold.candidateDescription}` : ''}{' '}
        <button type="button" className={styles.btnGray} onClick={onClose}>Close</button>
      </p>
      <p className={styles.hint}>{`${fold.pattern}, ${count(fold.residues)} residues, ${STATE_TEXT[fold.state] || fold.state}. Proteins: ${fold.spec}`}</p>
      {named.length > 0 && <p>{named.map(([label, value]) => `${label} ${value}`).join(' · ')}{s.hasClash ? ' · clash' : ''}</p>}
      {judged.length > 0 && (
        <details>
          <summary>All AlphaJudge values</summary>
          <p className={styles.hint}>{judged.map(([key, value]) => `${key} ${Number(value.toFixed(3))}`).join(' · ')}</p>
        </details>
      )}
      {s && s.model && <button type="button" className={styles.btnBlue} onClick={save}>Download the model</button>}
      {error && <p className={styles.errorText} role="alert">{error}</p>}
    </div>
  );
}

function Results({ coreApi, screen, canSend }) {
  const { api } = coreApi;
  const { ticked, toggle, clear } = useTicked(screen.id);
  const [sentCount, setSentCount] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [stateFilter, setStateFilter] = usePageState(`screen:filter-state:${screen.targetId}`, 'all', v => typeof v === 'string');
  const [search, setSearch] = usePageState(`screen:filter-text:${screen.targetId}`, '', v => typeof v === 'string');
  const [hideControls, setHideControls] = usePageState(`screen:hide-controls:${screen.targetId}`, false, v => typeof v === 'boolean');
  const [openOrd, setOpenOrd] = usePageState(`screen:open-fold:${screen.id}`, null, v => v === null || Number.isInteger(v));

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
    ipsae: { value: num(s => judgeValue(s.judge, IPSAE)), type: 'number' },
    pdockq2: { value: num(s => judgeValue(s.judge, PDOCKQ2)), type: 'number' }
  }, { rememberAs: 'alphapulldown.screen.results', defaultSort: BEST_FIRST });

  if (error && !data) return <p className={styles.errorText}>{error}</p>;
  if (!data) return <p className={styles.muted}>Reading the results…</p>;
  const tickedDone = ticked.filter(ord => data.folds.some(f => f.ord === ord && f.state === 'done'));
  const opened = openOrd === null ? null : data.folds.find(f => f.ord === openOrd) || null;
  return (
    <div>
      <div className={styles.controls}>
        <label>State <select className={styles.select} value={stateFilter} onChange={e => setStateFilter(e.target.value)}>
          <option value="all">All</option>
          {Object.entries(STATE_TEXT).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select></label>
        <label>Search <input className={styles.input} type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Accession or name" /></label>
        <label className={styles.checkboxField}><input type="checkbox" checked={hideControls} onChange={e => setHideControls(e.target.checked)} /><span>Hide the controls</span></label>
        <button type="button" className={styles.btnGray} onClick={() => download(`${screen.name.replace(/[^A-Za-z0-9_.-]+/g, '_')}.csv`, foldsToCsv(table.rows))}>Download as CSV</button>
        <SendTicked api={api} screen={screen} ticked={tickedDone} canSend={canSend} onSent={() => { clear(); setSentCount(n => n + 1); }} />
        <OpenInMoorhen coreApi={coreApi} projectId={screen.scienceProjectId} disabled={tickedDone.length === 0} label="Open the ticked in Moorhen" getFiles={() => fetchFoldModels(api, screen, data.folds.filter(f => tickedDone.includes(f.ord)))} />
      </div>
      <BestPanel api={api} screen={{ ...screen, counts: data.screen ? data.screen.counts : screen.counts }} canSend={canSend} refreshKey={sentCount} />
      {data.truncated && <p className={styles.warningBanner}>Only the first folds are listed.</p>}
      <ResultsPlot folds={table.rows} openOrd={openOrd} onOpen={setOpenOrd} />
      {opened && <ResultDetail coreApi={coreApi} screen={screen} fold={opened} onClose={() => setOpenOrd(null)} />}
      <p className={styles.hint}>
        Interface ipTM is the best of the bait-candidate chain pairs and can be compared between folds of different sizes; the whole-complex ipTM cannot.
        ipSAE and pDockQ2 come from AlphaJudge. {count(table.rows.length)} of {count(data.folds.length)} folds shown.
      </p>
      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Send</th>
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
                  <td>{f.state === 'done' && <input type="checkbox" checked={ticked.includes(f.ord)} onChange={() => toggle(f.ord)} aria-label={`Send ${pairName(f)} to ABCFold`} />}</td>
                  <td className={styles.mono}>
                    <button type="button" className={styles.btnGray} aria-pressed={openOrd === f.ord} onClick={() => setOpenOrd(f.ord)}>{pairName(f)}</button>
                  </td>
                  <td>{f.candidateDescription}</td>
                  <td title={f.spec}>{f.pattern}</td>
                  <td className={styles.numeric}>{count(f.residues)}</td>
                  <td>{STATE_TEXT[f.state] || f.state}</td>
                  <td className={styles.numeric}>{s ? formatScore(s.interfaceIptmBest) : ''}</td>
                  <td className={styles.numeric}>{s ? formatScore(judgeValue(s.judge, IPSAE)) : ''}</td>
                  <td className={styles.numeric}>{s ? formatScore(judgeValue(s.judge, PDOCKQ2)) : ''}</td>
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
  );
}

function ScreenRuns({ coreApi, target, newestId, canEdit }) {
  const { api } = coreApi;
  const targetId = target.id;
  const [screens, setScreens] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = usePageState(`screen:open:${targetId}`, null, v => v === null || Number.isInteger(v));

  // an answer for a bait the page has left is dropped: it must not replace the screens of the bait now shown
  const current = useRef(targetId);
  current.current = targetId;
  const load = useCallback(() => api.get(`/alphapulldown/targets/${targetId}/screens`)
    .then(res => { if (current.current === targetId) { setScreens(res.data.screens); setError(''); } })
    .catch(err => { if (current.current === targetId) setError(message(err)); }), [api, targetId]);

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
  // the results are there without a click: the chosen screen, else the newest
  // one with a finished fold
  const open = screens.find(s => s.id === openId) || screens.find(s => s.counts.done > 0) || screens[0];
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
              {screens.length > 1 && (open.id === s.id
                ? <span className={styles.muted}>Results below</span>
                : <button type="button" className={styles.btnGray} onClick={() => setOpenId(s.id)}>Show results</button>)}{' '}
              {canEdit !== false && s.canChange !== false && s.active && <button type="button" className={styles.btnGray} onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/cancel`))}>Stop</button>}{' '}
              {canEdit !== false && s.canChange !== false && !s.active && c.stopped > 0 && <button type="button" className={styles.btnBlue} onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/resume`))}>{`Continue the ${count(c.stopped)} stopped fold${c.stopped === 1 ? '' : 's'}`}</button>}{' '}
              {canEdit !== false && s.canChange !== false && !s.active && c.failed > 0 && <button type="button" className={styles.btnBlue} onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/resume`, { failed: true }))}>{`Run the ${count(c.failed)} failed fold${c.failed === 1 ? '' : 's'} again`}</button>}{' '}
              {canEdit !== false && s.canChange !== false && !s.active && <button type="button" className={styles.btnRed} onClick={() => { if (window.confirm('Delete this screen and its folder? Its results are lost.')) act(api.delete(`/alphapulldown/screens/${s.id}`)); }}>Delete</button>}
              {(s.problems || []).map(p => (
                <div key={p.batch} className={styles.errorText} data-problem>
                  {`Batch ${p.batch}${p.jobId ? ` (Slurm job ${p.jobId})` : ''}, ${count(p.folds)} fold${p.folds === 1 ? '' : 's'} not finished: ${p.reason}`}
                </div>
              ))}
            </li>
          );
        })}
      </ul>
      <Results key={open.id} coreApi={coreApi} screen={open} canSend={canEdit !== false && open.canChange !== false} />
    </div>
  );
}

export default ScreenRuns;

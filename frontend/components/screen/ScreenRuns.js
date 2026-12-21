// The screens of one bait: how far each is, and the results table of the one
// that is open (candidates with their scores, sortable, filtered, exported).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';
import { formatDateTime } from '../../utils/dates';
import { count } from '../../utils/libraryFormat';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { SearchBox } from '../../utils/searchBox';
import ResultsPlot, { PLOT_SCORES, pairName } from './ResultsPlot';
import { BestPanel, SendTicked, useTicked } from './SendToAbcfold';
import OpenInMoorhen from '../OpenInMoorhen';
import { fetchFoldModels } from '../../utils/foldModels';
import { slurmWord } from '../../utils/featureRuns';
import ModelJob from '../modelling/ModelJob';
import { jobStateText } from '../../utils/modelling';
import { endedBadly } from '../../utils/failure';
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
function ResultDetail({ coreApi, screen, fold, abc, onClose }) {
  const [error, setError] = useState('');
  const [abcOpen, setAbcOpen] = useState(true);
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
    <div ref={box} className="mff-box" data-result>
      <p>
        <strong>{pairName(fold)}</strong>{fold.candidateDescription ? ` · ${fold.candidateDescription}` : ''}{' '}
        <button type="button" className="mff-btn" onClick={onClose}>Close</button>
      </p>
      <p className="mff-hint">{`${fold.pattern}, ${count(fold.residues)} residues, ${STATE_TEXT[fold.state] || fold.state}. Proteins: ${fold.spec}`}</p>
      {fold.reason && <p className="mff-error" role="alert">{`Why it failed: ${fold.reason}`}</p>}
      {named.length > 0 && <p>{named.map(([label, value]) => `${label} ${value}`).join(' · ')}{s.hasClash ? ' · clash' : ''}</p>}
      {judged.length > 0 && (
        <details>
          <summary>All AlphaJudge values</summary>
          <p className="mff-hint">{judged.map(([key, value]) => `${key} ${Number(value.toFixed(3))}`).join(' · ')}</p>
        </details>
      )}
      {s && s.model && <button type="button" className="mff-btn mff-btn-primary" onClick={save}>Download the model</button>}
      {error && <p className="mff-danger-text" role="alert">{error}</p>}
      {abc && (abcOpen
        ? (
          <div data-abcfold-result>
            <div className="mff-box-head"><h4 className="mff-box-title">Result from ABCFold</h4></div>
            <ModelJob coreApi={coreApi} run={{ id: abc.runId, name: abc.runName }} foldOrd={fold.ord} projectId={screen.scienceProjectId} onClose={() => setAbcOpen(false)} />
          </div>
        )
        : <button type="button" className="mff-btn" onClick={() => setAbcOpen(true)}>Show the ABCFold result</button>)}
    </div>
  );
}

// The best of a job's models, by ABCFold's own ranking score.
function bestModelOf(job) {
  const all = (job.engines || []).filter(e => !!e && (Number.isFinite(Number(e.rankingScore)) || Number.isFinite(Number(e.iptm))));
  return all.sort((a, b) => (Number(b.rankingScore) || 0) - (Number(a.rankingScore) || 0))[0] || null;
}

// What the ABCFold column says of a fold: its state, and the numbers once it is done.
function abcText(job) {
  const best = job.state === 'COMPLETED' ? bestModelOf(job) : null;
  return best ? `${jobStateText(job)}: ipTM ${formatScore(best.iptm)}, pTM ${formatScore(best.ptm)}` : jobStateText(job);
}

// Sorts the column by the best model's ranking score; folds not sent come last.
const abcSort = job => {
  if (!job) return null;
  const best = bestModelOf(job);
  return best && Number.isFinite(Number(best.rankingScore)) ? Number(best.rankingScore) : null;
};

function Results({ coreApi, screen, canSend }) {
  const { api } = coreApi;
  const { ticked, toggle, clear } = useTicked(screen.id);
  const [sentCount, setSentCount] = useState(0);
  const [data, setData] = useState(null);
  // the ABCFold job of each fold sent there, by fold number
  const [abcJobs, setAbcJobs] = useState({ jobs: [], active: false });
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

  // What ABCFold made of the folds sent from here: read again after a send, and while a job is not finished
  useEffect(() => {
    let alive = true;
    let timer = null;
    const load = () => api.get(`/alphapulldown/screens/${screen.id}/model-results`)
      .then(res => {
        if (!alive) return;
        setAbcJobs(res.data);
        if (res.data.active) timer = setTimeout(load, POLL_MS);
      })
      .catch(() => { if (alive) timer = setTimeout(load, POLL_MS * 3); });
    load();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [api, screen.id, sentCount]);
  const abcOf = useMemo(() => new Map(abcJobs.jobs.map(j => [j.foldOrd, j])), [abcJobs]);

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
    pdockq2: { value: num(s => judgeValue(s.judge, PDOCKQ2)), type: 'number' },
    abcfold: { value: f => abcSort(abcOf.get(f.ord)), type: 'number' }
  }, { rememberAs: 'alphapulldown.screen.results', defaultSort: BEST_FIRST });

  if (error && !data) return <p className="mff-danger-text">{error}</p>;
  if (!data) return <p className="mff-muted">Reading the results…</p>;
  const tickedDone = ticked.filter(ord => data.folds.some(f => f.ord === ord && f.state === 'done'));
  const opened = openOrd === null ? null : data.folds.find(f => f.ord === openOrd) || null;
  return (
    <div>
      <div className="mff-toolbar">
        <label>State <select className="mff-input" value={stateFilter} onChange={e => setStateFilter(e.target.value)}>
          <option value="all">All</option>
          {Object.entries(STATE_TEXT).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select></label>
        <SearchBox value={search} onChange={setSearch} count={rows.length} total={data.folds.length} placeholder="Search the folds" />
        <label className="mff-check"><input type="checkbox" checked={hideControls} onChange={e => setHideControls(e.target.checked)} /><span>Hide the controls</span></label>
        <button type="button" className="mff-btn" onClick={() => download(`${screen.name.replace(/[^A-Za-z0-9_.-]+/g, '_')}.csv`, foldsToCsv(table.rows))}>Download as CSV</button>
        <SendTicked api={api} screen={screen} ticked={tickedDone} canSend={canSend} onSent={() => { clear(); setSentCount(n => n + 1); }} />
        <OpenInMoorhen coreApi={coreApi} projectId={screen.scienceProjectId} disabled={tickedDone.length === 0} label="Open the ticked in Moorhen" getFiles={() => fetchFoldModels(api, screen, data.folds.filter(f => tickedDone.includes(f.ord)))} />
      </div>
      <BestPanel api={api} screen={{ ...screen, counts: data.screen ? data.screen.counts : screen.counts }} canSend={canSend} refreshKey={sentCount} />
      {data.truncated && <p className="mff-warning">Only the first folds are listed.</p>}
      <ResultsPlot folds={table.rows} openOrd={openOrd} onOpen={setOpenOrd} />
      {opened && <ResultDetail key={opened.ord} coreApi={coreApi} screen={screen} fold={opened} abc={abcOf.get(opened.ord) || null} onClose={() => setOpenOrd(null)} />}
      <p className="mff-hint">
        Interface ipTM is the best of the bait-candidate chain pairs and can be compared between folds of different sizes; the whole-complex ipTM cannot.
        ipSAE and pDockQ2 come from AlphaJudge. {count(table.rows.length)} of {count(data.folds.length)} folds shown.
      </p>
      <div className="mff-table-wrap">
        <table className="mff-table">
          <thead>
            <tr>
              <th>Send</th>
              <SortHeader table={table} column="candidate">Candidate</SortHeader>
              <SortHeader table={table} column="description">Protein</SortHeader>
              <SortHeader table={table} column="pattern">Fold</SortHeader>
              <SortHeader table={table} column="residues" className="mff-num">Residues</SortHeader>
              <SortHeader table={table} column="state">State</SortHeader>
              <SortHeader table={table} column="interface" className="mff-num">Interface ipTM</SortHeader>
              <SortHeader table={table} column="ipsae" className="mff-num">ipSAE</SortHeader>
              <SortHeader table={table} column="pdockq2" className="mff-num">pDockQ2</SortHeader>
              <SortHeader table={table} column="pae" className="mff-num">Interface PAE min</SortHeader>
              <SortHeader table={table} column="iptm" className="mff-num">ipTM</SortHeader>
              <SortHeader table={table} column="ptm" className="mff-num">pTM</SortHeader>
              <SortHeader table={table} column="abcfold">ABCFold</SortHeader>
            </tr>
          </thead>
          <tbody>
            {table.rows.map(f => {
              const s = f.scores;
              return (
                <tr key={f.ord}>
                  <td>{f.state === 'done' && <input type="checkbox" checked={ticked.includes(f.ord)} onChange={() => toggle(f.ord)} aria-label={`Send ${pairName(f)} to ABCFold`} />}</td>
                  <td className="mff-mono">
                    <button type="button" className="mff-btn mff-btn-small" aria-pressed={openOrd === f.ord} onClick={() => setOpenOrd(f.ord)}>{pairName(f)}</button>
                  </td>
                  <td>{f.candidateDescription}</td>
                  <td title={f.spec}>{f.pattern}</td>
                  <td className="mff-num">{count(f.residues)}</td>
                  <td>{STATE_TEXT[f.state] || f.state}{f.reason ? <div className="mff-danger-text" data-fold-reason>{f.reason}</div> : null}</td>
                  <td className="mff-num">{s ? formatScore(s.interfaceIptmBest) : ''}</td>
                  <td className="mff-num">{s ? formatScore(judgeValue(s.judge, IPSAE)) : ''}</td>
                  <td className="mff-num">{s ? formatScore(judgeValue(s.judge, PDOCKQ2)) : ''}</td>
                  <td className="mff-num">{s ? formatScore(s.interfacePaeMinBest, 1) : ''}</td>
                  <td className="mff-num">{s ? formatScore(s.iptm) : ''}</td>
                  <td className="mff-num">{s ? formatScore(s.ptm) : ''}</td>
                  <td data-abcfold-cell>
                    {abcOf.get(f.ord) && (
                      <>
                        <button type="button" className="mff-btn mff-btn-small" onClick={() => setOpenOrd(f.ord)}>{abcText(abcOf.get(f.ord))}</button>
                        {endedBadly(abcOf.get(f.ord).state) && abcOf.get(f.ord).error ? <div className="mff-danger-text">{abcOf.get(f.ord).error.slice(0, 120)}</div> : null}
                      </>
                    )}
                  </td>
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
  if (screens === null) return error ? <p className="mff-danger-text">{error}</p> : null;
  if (screens.length === 0) return null;
  // the results are there without a click: the chosen screen, else the newest
  // one with a finished fold
  const open = screens.find(s => s.id === openId) || screens.find(s => s.counts.done > 0) || screens[0];
  return (
    <div>
      <div className="mff-box-head"><h4 className="mff-box-title">Screens of this bait <HelpIcon page="alphapulldown" anchor="results" label="Help on the results" /></h4></div>
      {error && <p className="mff-danger-text" role="alert">{error}</p>}
      <ul>
        {screens.map(s => {
          const c = s.counts;
          const finished = c.done + c.failed + c.oom + c.stopped;
          return (
            <li key={s.id}>
              <strong>{s.name}</strong>{` · ${formatDateTime(s.createdAt)}${s.predictor === 'multimer' ? ' · AlphaFold-Multimer' : ''} · ${count(c.done)} of ${count(s.total - c.too_big)} folds done${s.ownerName ? ` · made by ${s.ownerName}` : ''}${s.msa ? ` · MSA method: ${s.msa.label}` : ''}`}
              {c.running > 0 ? `, ${count(c.running)} running` : ''}{c.failed + c.oom > 0 ? `, ${count(c.failed + c.oom)} failed` : ''}{c.stopped > 0 ? `, ${count(c.stopped)} stopped` : ''}
              {s.active ? (s.remaining && s.remaining.available ? ` · ${estimateText(s.remaining, true)}` : '') : finished > 0 ? ' · finished' : ''}
              {s.statusError ? ` · ${s.statusError}` : ''}{' '}
              {screens.length > 1 && (open.id === s.id
                ? <span className="mff-muted">Results below</span>
                : <button type="button" className="mff-btn" onClick={() => setOpenId(s.id)}>Show results</button>)}{' '}
              {canEdit !== false && s.canChange !== false && s.active && <button type="button" className="mff-btn" title="Cancels what has not started; the jobs that are running finish." onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/cancel`))}>Cancel not running</button>}{' '}
              {canEdit !== false && s.canChange !== false && s.active && <button type="button" className="mff-btn mff-btn-danger" title="Cancels every job of the screen, the running ones too." onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/cancel`, { all: true }))}>Cancel all</button>}{' '}
              {canEdit !== false && s.canChange !== false && !s.active && c.stopped > 0 && <button type="button" className="mff-btn mff-btn-primary" onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/resume`))}>{`Continue the ${count(c.stopped)} stopped fold${c.stopped === 1 ? '' : 's'}`}</button>}{' '}
              {canEdit !== false && s.canChange !== false && !s.active && c.failed > 0 && <button type="button" className="mff-btn mff-btn-primary" onClick={() => act(api.post(`/alphapulldown/screens/${s.id}/resume`, { failed: true }))}>{`Run the ${count(c.failed)} failed fold${c.failed === 1 ? '' : 's'} again`}</button>}{' '}
              {canEdit !== false && s.canChange !== false && !s.active && <button type="button" className="mff-btn mff-btn-danger" onClick={() => { if (window.confirm('Delete this screen and its folder? Its results are lost.')) act(api.delete(`/alphapulldown/screens/${s.id}`)); }}>Delete</button>}
              {(s.problems || []).map(p => (
                <div key={p.batch} className="mff-danger-text" data-problem>
                  {`Batch ${p.batch}${p.jobId ? ` (Slurm job ${p.jobId}, ${slurmWord(p.state)}${p.endedAt ? `, ended ${formatDateTime(p.endedAt)}` : ''})` : ` (${slurmWord(p.state)})`}, ${count(p.folds)} fold${p.folds === 1 ? '' : 's'} not finished: ${p.reason}`}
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

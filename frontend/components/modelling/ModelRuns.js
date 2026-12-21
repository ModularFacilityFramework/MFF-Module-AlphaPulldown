// Modelling the shortlisted folds with ABCFold: the engines to run, the runs
// started and their scores. The ABCFold module keeps its own queue and runs a
// few of a person's jobs at a time, so a large run finishes over hours without
// the page open; every time this page is opened it catches up.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { usePageState } from '../../utils/pageState';
import { HelpIcon, HelpTip } from '../../utils/help';
import { formatDateTime } from '../../utils/dates';
import { count } from '../../utils/libraryFormat';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { SearchBox, useSearchedRows } from '../../utils/searchBox';
import { formatScore } from '../../utils/screenPatterns';
import { ENGINES, engineLabel, engineOf, jobStateText } from '../../utils/modelling';
import { endedBadly } from '../../utils/failure';
import ModelJob from './ModelJob';
import MsaMethodSelect, { useMsaMethod } from '../MsaMethodSelect';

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

function csvOf(run, rows) {
  const cell = v => {
    const text = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const head = ['fold', 'candidate', 'pattern', 'state', 'screen_interface_ipTM'];
  run.engines.forEach(e => head.push(`${e}_ipTM`, `${e}_interface_ipTM`, `${e}_ranking_score`));
  const lines = rows.map(j => {
    const cells = [j.foldOrd, j.candidate, j.pattern, jobStateText(j), j.screenScores ? j.screenScores.interfaceIptmBest : ''];
    run.engines.forEach(e => {
      const s = engineOf(j, e);
      cells.push(s ? s.iptm : '', s ? s.interfaceIptm : '', s ? s.rankingScore : '');
    });
    return cells.map(cell).join(',');
  });
  return `${[head.join(','), ...lines].join('\n')}\n`;
}

const SOURCE_TEXT = {
  shortlist: 'the shortlist',
  hand: 'folds ticked by hand',
  best: 'the best folds (interface ipTM of at least 0.6, the 10 best), sent by hand',
  'auto-best': 'the best folds (interface ipTM of at least 0.6, the 10 best), sent automatically when the screen ended'
};

function Results({ coreApi, run, projectId }) {
  const { api } = coreApi;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [jobOrd, setJobOrd] = usePageState(`modelling:job:${run.id}`, null, v => v === null || Number.isInteger(v));

  useEffect(() => {
    let alive = true;
    const load = () => api.get(`/alphapulldown/models/${run.id}`)
      .then(res => { if (alive) { setData(res.data); setError(''); } })
      .catch(err => { if (alive) setError(message(err)); });
    load();
    const timer = run.active ? setInterval(load, POLL_MS) : null;
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [api, run.id, run.active]);

  const rows = data ? data.jobs : [];
  const columns = useMemo(() => {
    const out = {
      candidate: { value: j => j.candidate || '', type: 'text' },
      pattern: { value: j => j.pattern, type: 'text' },
      state: { value: j => jobStateText(j), type: 'text' },
      screen: { value: j => (j.screenScores ? j.screenScores.interfaceIptmBest : null), type: 'number' },
      place: { value: j => j.screenRank, type: 'number' }
    };
    run.engines.forEach(e => {
      out[`${e}:interface`] = { value: j => { const s = engineOf(j, e); return s ? s.interfaceIptm : null; }, type: 'number' };
      out[`${e}:iptm`] = { value: j => { const s = engineOf(j, e); return s ? s.iptm : null; }, type: 'number' };
      out[`${e}:rank`] = { value: j => { const s = engineOf(j, e); return s ? s.rankingScore : null; }, type: 'number' };
    });
    return out;
  }, [run.engines]);
  const search = useSearchedRows(rows, { rememberAs: 'alphapulldown.modelling.results' });
  const table = useSortedRows(search.rows, columns, { rememberAs: 'alphapulldown.modelling.results' });

  if (error && !data) return <p className="mff-danger-text">{error}</p>;
  if (!data) return <p className="mff-muted">Reading the results…</p>;
  const anyUnchecked = rows.some(j => (j.engines || []).some(e => e.interfaceIptm !== null && !e.interfaceChecked));
  return (
    <div>
      {data.statusError && <p className="mff-warning">{`The ABCFold module could not be asked just now: ${data.statusError}`}</p>}
      {data.submitError && <p className="mff-warning">{data.submitError}</p>}
      <div className="mff-toolbar">
        <button type="button" className="mff-btn" onClick={() => download(`${run.name.replace(/[^A-Za-z0-9_.-]+/g, '_')}.csv`, csvOf(run, table.rows))}>Download as CSV</button>
      </div>
      {anyUnchecked && <p className="mff-hint">The interface ipTM of a model with several chains has not yet been compared with a model checked by hand; read it as a guide.</p>}
      <SearchBox search={search} placeholder="Search the results" />
      <div className="mff-table-wrap">
        <table className="mff-table">
          <thead>
            <tr>
              <SortHeader table={table} column="candidate">Candidate</SortHeader>
              <SortHeader table={table} column="pattern">Fold</SortHeader>
              <SortHeader table={table} column="state">State</SortHeader>
              <SortHeader table={table} column="screen" className="mff-num">Screen interface ipTM</SortHeader>
              <SortHeader table={table} column="place" className="mff-num">Place on the screen</SortHeader>
              {run.engines.map(e => (
                <React.Fragment key={e}>
                  <SortHeader table={table} column={`${e}:interface`} className="mff-num">{`${engineLabel(e)} interface ipTM`}</SortHeader>
                  <SortHeader table={table} column={`${e}:iptm`} className="mff-num">{`${engineLabel(e)} ipTM`}</SortHeader>
                  <SortHeader table={table} column={`${e}:rank`} className="mff-num">{`${engineLabel(e)} ranking score`}</SortHeader>
                </React.Fragment>
              ))}
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map(j => (
              <tr key={j.foldOrd}>
                <td className="mff-mono">{j.candidate}</td>
                <td title={j.spec}>{j.pattern}</td>
                <td title={j.error || undefined}>{jobStateText(j)}{endedBadly(j.state) && j.error ? <div className="mff-danger-text" data-job-reason>{j.error.slice(0, 200)}</div> : null}</td>
                <td className="mff-num">{j.screenScores ? formatScore(j.screenScores.interfaceIptmBest) : ''}</td>
                <td className="mff-num" title={data.rankedFolds ? `of ${data.rankedFolds} finished folds with an interface ipTM` : undefined}>{j.screenRank || ''}</td>
                {run.engines.map(e => {
                  const s = engineOf(j, e);
                  return (
                    <React.Fragment key={e}>
                      <td className="mff-num">{s ? formatScore(s.interfaceIptm) : ''}</td>
                      <td className="mff-num">{s ? formatScore(s.iptm) : ''}</td>
                      <td className="mff-num">{s ? formatScore(s.rankingScore) : ''}</td>
                    </React.Fragment>
                  );
                })}
                <td>
                  <button type="button" className="mff-btn mff-btn-small" onClick={() => setJobOrd(jobOrd === j.foldOrd ? null : j.foldOrd)}>{jobOrd === j.foldOrd ? 'Close' : 'Open'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {jobOrd !== null && rows.some(j => j.foldOrd === jobOrd) && <ModelJob key={`${run.id}:${jobOrd}`} coreApi={coreApi} run={run} foldOrd={jobOrd} projectId={projectId} onClose={() => setJobOrd(null)} />}
    </div>
  );
}

function ModelRuns({ coreApi, screen, others = [], canEdit, shortlistVersion }) {
  const locked = canEdit === false || (screen && screen.canChange === false);
  const { api } = coreApi;
  const { Dialog } = coreApi.ui;
  const sid = screen.id;
  const [engines, setEngines] = usePageState(`modelling:engines:${sid}`, ['alphafold3'], v => Array.isArray(v));
  const [seeds, setSeeds] = usePageState(`modelling:seeds:${sid}`, 1, v => Number.isInteger(v));
  const [templates, setTemplates] = usePageState(`modelling:templates:${sid}`, true, v => typeof v === 'boolean');
  const [openId, setOpenId] = usePageState(`modelling:open:${sid}`, null, v => v === null || Number.isInteger(v));
  const [also, setAlso] = usePageState(`modelling:also:${sid}`, [], v => Array.isArray(v) && v.every(Number.isInteger));
  const [formOpen, setFormOpen] = usePageState(`modelling:form-open:${sid}`, false, v => typeof v === 'boolean');
  const [plan, setPlan] = useState(null);
  const [runs, setRuns] = useState(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const msaMethod = useMsaMethod(api);

  const load = useCallback(() => api.get(`/alphapulldown/screens/${sid}/models`)
    .then(res => { setRuns(res.data.runs); setError(''); })
    .catch(err => setError(message(err))), [api, sid]);
  useEffect(() => { load(); }, [load]);
  const anyActive = !!runs && runs.some(r => r.active);
  useEffect(() => {
    if (!anyActive) return undefined;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [anyActive, load]);

  const request = JSON.stringify({ engines, seeds, templates });
  // this screen, and the other screens of the bait ticked below (only those that still exist)
  const chosen = others.filter(s => also.includes(s.id));
  const targets = [screen, ...chosen];
  const targetIds = targets.map(s => s.id).join(',');
  useEffect(() => {
    if (!formOpen) return undefined;
    let alive = true;
    setPlan(null);
    const timer = setTimeout(() => {
      Promise.all(targetIds.split(',').map(id => api.post(`/alphapulldown/screens/${id}/models/preview`, JSON.parse(request)).then(res => ({ id: Number(id), ...res.data }))))
        .then(all => { if (alive) setPlan(all); })
        .catch(err => { if (alive) setError(message(err)); });
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [api, targetIds, request, shortlistVersion, formOpen]);

  const toggle = key => setEngines(engines.includes(key) ? engines.filter(e => e !== key) : [...engines, key]);
  const toggleAlso = id => setAlso(also.includes(id) ? also.filter(i => i !== id) : [...also, id]);
  // the screens with something to model; one run for each, all with the ticked engines
  const ready = plan ? plan.filter(p => p.problems.length === 0) : [];
  const problems = plan ? plan.filter(p => p.problems.length > 0) : [];
  const start = () => {
    setStarting(true);
    setError('');
    // one after the other: each run is sent to ABCFold before the next is made
    ready.reduce((chain, p) => chain.then(() => api.post(`/alphapulldown/screens/${p.id}/models`, { ...JSON.parse(request), msaMethod: msaMethod.method }).then(res => { if (p.id === sid || !openId) setOpenId(res.data.id); })), Promise.resolve())
      .then(() => { setFormOpen(false); return load(); })
      .catch(err => { setError(message(err)); load(); })
      .finally(() => setStarting(false));
  };
  const act = promise => promise.then(load).catch(err => setError(message(err)));
  const onlyAf3 = engines.length === 1 && engines[0] === 'alphafold3';
  const open = runs ? runs.find(r => r.id === openId) || null : null;

  return (
    <div>
      <div className="mff-box-head"><h4 className="mff-box-title">Model the shortlist <HelpIcon page="modelling" anchor="engines" label="Help on the engines" /></h4></div>
      <div className="mff-toolbar">
        <button type="button" className="mff-btn mff-btn-primary" disabled={locked} onClick={() => setFormOpen(true)}>Model the shortlist...</button>
      </div>
      {error && !formOpen && <p className="mff-danger-text" role="alert">{error}</p>}
      {formOpen && (
        <Dialog
          title="Model the shortlist"
          onClose={() => setFormOpen(false)}
          width={900}
          actions={(
            <>
              <button type="button" className="mff-btn" onClick={() => setFormOpen(false)}>Cancel</button>
              <button type="button" className="mff-btn mff-btn-primary" disabled={locked || starting || ready.length === 0} onClick={start}>{starting ? 'Starting…' : ready.length > 1 ? `Model the ${count(ready.length)} shortlists` : 'Model the shortlist'}</button>
            </>
          )}
        >
      <div className="mff-toolbar">
        <MsaMethodSelect state={msaMethod} />
        {ENGINES.map(e => (
          <label key={e.key} className="mff-check">
            <input type="checkbox" checked={engines.includes(e.key)} onChange={() => toggle(e.key)} /><span>{e.label}</span>
          </label>
        ))}
        <label><HelpTip tab="modelling" tipKey="seeds">Seeds</HelpTip>{' '}
          <input className="mff-input" style={{ width: '4em' }} type="number" min="1" max="20" value={seeds} onChange={e => setSeeds(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} />
        </label>
        <label className="mff-check" title="Templates are only used when AlphaFold 3 is the only engine.">
          <input type="checkbox" checked={templates} disabled={!onlyAf3} onChange={e => setTemplates(e.target.checked)} /><HelpTip tab="modelling" tipKey="templates"><span>Templates</span></HelpTip>
        </label>
      </div>
      {others.length > 0 && (
        <div className="mff-toolbar" data-also-screens>
          <span>Also model the shortlists of</span>
          {others.map(s => (
            <label key={s.id} className="mff-check">
              <input type="checkbox" checked={also.includes(s.id)} onChange={() => toggleAlso(s.id)} /><span>{`${s.name} · ${formatDateTime(s.createdAt)}`}</span>
            </label>
          ))}
        </div>
      )}
      {problems.map(p => <p key={p.id} className="mff-warning">{targets.length > 1 ? `${(targets.find(s => s.id === p.id) || {}).name || `Screen ${p.id}`}: ${p.problems[0]}` : p.problems[0]}</p>)}
      {ready.length > 0 && (
        <p className="mff-hint">
          {`${count(ready.reduce((n, p) => n + p.folds, 0))} fold${ready.reduce((n, p) => n + p.folds, 0) === 1 ? '' : 's'}${ready.length > 1 ? ` from ${count(ready.length)} screens` : ''}, ${count(ready[0].engines.length)} engine${ready[0].engines.length === 1 ? '' : 's'}, ${count(ready[0].seeds)} seed${ready[0].seeds === 1 ? '' : 's'} each. ${ready[0].note}`}
          {ready.some(p => p.proteinsWithFeatures < p.proteins) ? ` ${count(ready.reduce((n, p) => n + p.proteins - p.proteinsWithFeatures, 0))} proteins have no stored features; ABCFold searches for them itself.` : ''}
        </p>
      )}
      {error && <p className="mff-danger-text" role="alert">{error}</p>}
        </Dialog>
      )}

      {runs && runs.length > 0 && (
        <div>
          <div className="mff-box-head"><h4 className="mff-box-title">Modelling runs <HelpIcon page="modelling" anchor="results" label="Help on the results" /></h4></div>
          <ul>
            {runs.map(r => {
              const c = r.counts;
              return (
                <li key={r.id}>
                  <strong>{r.name}</strong>{` · ${formatDateTime(r.createdAt)} · ${r.engines.map(engineLabel).join(', ')} · ${count(c.done)} of ${count(r.total)} done${r.ownerName ? ` · made by ${r.ownerName}` : ''}`}
                  {c.queued + c.running > 0 ? `, ${count(c.running)} running, ${count(c.queued)} waiting` : ''}{c.failed > 0 ? `, ${count(c.failed)} failed` : ''}{r.cancelled ? ' · cancelled' : ''}
                  {` · ${SOURCE_TEXT[r.source] || SOURCE_TEXT.shortlist}`}
                  {r.msa ? ` · MSA method: ${r.msa.label}` : ''}
                  {r.statusError ? ` · ${r.statusError}` : ''}{' '}
                  <button type="button" className="mff-btn" onClick={() => setOpenId(open && open.id === r.id ? null : r.id)}>{open && open.id === r.id ? 'Hide results' : 'Show results'}</button>{' '}
                  {!locked && c.failed > 0 && !r.cancelled && <button type="button" className="mff-btn mff-btn-primary" onClick={() => act(api.post(`/alphapulldown/models/${r.id}/retry`))}>Send the unsent again</button>}{' '}
                  {!locked && r.active && <button type="button" className="mff-btn" title="Cancels what has not started; the jobs that are running finish." onClick={() => act(api.post(`/alphapulldown/models/${r.id}/cancel`))}>Cancel not running</button>}{' '}
                  {!locked && r.active && <button type="button" className="mff-btn mff-btn-danger" title="Cancels every job of the run, the running ones too." onClick={() => act(api.post(`/alphapulldown/models/${r.id}/cancel`, { all: true }))}>Cancel all</button>}{' '}
                  {!locked && !r.active && <button type="button" className="mff-btn mff-btn-danger" onClick={() => { if (window.confirm('Delete this run from the list? The jobs stay in the ABCFold module.')) act(api.delete(`/alphapulldown/models/${r.id}`)); }}>Delete</button>}
                </li>
              );
            })}
          </ul>
          {open && <Results key={open.id} coreApi={coreApi} run={open} projectId={screen.scienceProjectId} />}
        </div>
      )}
    </div>
  );
}

export default ModelRuns;

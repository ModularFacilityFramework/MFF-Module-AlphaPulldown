// Features (CPU) tab: shows what a run of AlphaPulldown's feature search would be
// for the selected project (how many proteins, what it asks Slurm for),
// starts it, and follows each run - progress, failed proteins, logs. All of
// it goes through this module's own /alphapulldown routes; the backend talks
// to the Slurm module. Only ever touches core through the coreApi prop.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Progress from './Progress';
import MethodsPanel from './MethodsPanel';
import ProvenanceView from './ProvenanceView';
import { formatDuration } from './formatDuration';
import { errorText, badgeClass, formatWhen } from './runUi';
import FailureNote from './FailureNote';
import { shortFailure } from '../utils/failure';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { usePageState, useCoreApi } from '../utils/pageState';
import MsaMethodSelect, { MsaMethodLine, useMsaMethod } from './MsaMethodSelect';
import styles from '../styles/MsaTab.module.css';

const POLL_MS = 10000;
const LOG_POLL_MS = 5000;

function formatGB(memMB) {
  const gb = memMB / 1024;
  return gb < 10 ? `${gb.toFixed(1)} GB` : `${Math.round(gb).toLocaleString()} GB`;
}

function runSeconds(run) {
  if (!run.startedAt) return null;
  const end = run.endedAt ? new Date(run.endedAt) : new Date();
  return Math.max(0, Math.round((end - new Date(run.startedAt)) / 1000));
}

// What the run is, or would be: the proteins, what already has features, what is searched, what it asks Slurm for.
function PlanText({ plan, redo, onRedo, hasRun }) {
  if (!plan) return <p className="mff-muted">Loading...</p>;
  const r = plan.resources;
  return (
    <div>
      {plan.problems.map(text => <p key={text} className="mff-warning">{text}</p>)}
      {plan.proteins > 0 && (
        <>
          <p className={styles.summary}>
            <strong>{plan.proteins.toLocaleString()}</strong>
            {` proteins: ${plan.alreadyDone.toLocaleString()} already have features, `}
            <strong>{plan.toDo.toLocaleString()}</strong>
            {' to search.'}
          </p>
          {plan.toDo > 0 && (
            <p className={styles.summary}>
              {'Each protein is a Slurm job of its own, shortest first, up to '}
              {`${r.atOnce.toLocaleString()} in Slurm at once. A job asks for ${r.cpus.toLocaleString()} CPUs, ${formatGB(r.memMB)} memory (more for long proteins) and up to ${r.time}`}
              {r.partition ? ` on partition ${r.partition}.` : ' on the cluster default partition.'}
              {plan.method === 'mmseqs2' ? ' Searches use the public MMseqs2 server.' : ''}
            </p>
          )}
        </>
      )}
      {plan.msaSets && Object.keys(plan.msaSets).length > 0 && (
        <p className="mff-hint">
          {`In the shared store: ${(plan.msaMethods || []).map(m => `${m.label} ${plan.msaSets[m.id] ? `${plan.msaSets[m.id].proteins.toLocaleString()} proteins` : 'none yet'}`).join(', ')}. Each protein can have a set of each method, kept side by side.`}
        </p>
      )}
      {plan.shared && plan.proteins > 0 && (
        <p className="mff-hint">Features are kept in one shared store, found by sequence, so a protein anybody has searched with these databases is not searched again.</p>
      )}
      {!plan.shared && plan.library && plan.library.proteins > 0 && (
        <p className="mff-hint">
          {`${plan.library.proteins.toLocaleString()} protein${plan.library.proteins === 1 ? '' : 's'} come from library proteomes: their features are built once into the shared library (${plan.library.proteomes.map(p => `${p.organism}, UniProt ${p.release}`).join('; ')}) and linked here, so nobody searches the same protein twice.`}
        </p>
      )}
      {plan.library && plan.library.ownProteins > 0 && plan.library.proteins > 0 && (
        <p className="mff-hint">{plan.shared ? `${plan.library.ownProteins.toLocaleString()} are your own sequences.` : `${plan.library.ownProteins.toLocaleString()} are your own sequences, searched into the project's folder.`}</p>
      )}
      {plan.toDo === 0 && plan.proteins > 0 && plan.problems.length === 0 && (
        <p className="mff-hint">Every protein already has its features - the next tab can start.</p>
      )}
      {!plan.shared && !hasRun && (
        <label className="mff-check">
          <input type="checkbox" checked={redo} onChange={e => onRedo(e.target.checked)} />
          <span>Search again, even for your own proteins that already have features (shared library features are never rebuilt)</span>
        </label>
      )}
      {plan.scripts && (
        <details className={styles.scripts}>
          <summary>Show the scripts that will run</summary>
          {Object.entries(plan.scripts).map(([name, text]) => (
            <div key={name}>
              <div className={styles.scriptName}>{name}</div>
              <pre className="mff-pre">{text}</pre>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

// How far the run is.
function RunProgress({ run }) {
  const done = run.progress.searched + run.progress.skipped;
  const percent = run.total > 0 ? Math.min(100, Math.round((done / run.total) * 100)) : 0;
  const seconds = runSeconds(run);
  return (
    <div>
      <Progress value={percent} max={100} label="Searched" tone="ok" />
      <div className={styles.runMeta}>
        {`${done.toLocaleString()} of ${run.total.toLocaleString()} done`}
        {run.progress.skipped > 0 ? ` (${run.progress.skipped.toLocaleString()} already had features)` : ''}
        {run.progress.failed > 0 && <span className={styles.failedText}>{`, ${run.progress.failed.toLocaleString()} failed`}</span>}
        {run.jobs && (
          <span>
            {` · ${run.jobs.total.toLocaleString()} jobs: ${run.jobs.done.toLocaleString()} done, ${run.jobs.running.toLocaleString()} running, ${run.jobs.queued.toLocaleString()} queued in Slurm, ${run.jobs.waiting.toLocaleString()} not sent yet`}
            {run.jobs.failed > 0 ? `, ${run.jobs.failed.toLocaleString()} failed` : ''}
            {run.jobs.readAt && run.active ? ` (asked Slurm at ${formatWhen(run.jobs.readAt)})` : ''}
          </span>
        )}
        {` · started ${formatWhen(run.startedAt || run.createdAt)}`}
        {seconds !== null ? ` · ${run.active ? 'running for' : 'took'} ${formatDuration(seconds)}` : ''}
      </div>
      {run.failure && <div className="mff-danger-text" data-failure-short>{`Failed: ${shortFailure(run.failure)}`}</div>}
      {run.statusError && <div className="mff-warning">{`Could not refresh the state from Slurm: ${run.statusError}`}</div>}
    </div>
  );
}

function RunDetail({ api, projectId, run }) {
  const { LogViewer } = useCoreApi().ui;
  const [detail, setDetail] = useState(null);
  const [file, setFile] = useState(run.jobs ? 'protein' : 'slurm.out');
  const [protein, setProtein] = useState('');
  const [log, setLog] = useState({ text: '', truncated: false });
  const [error, setError] = useState('');

  useEffect(() => {
    api.get(`/alphapulldown/projects/${projectId}/msa/runs/${run.id}`)
      .then(res => setDetail(res.data))
      .catch(err => setError(errorText(err)));
  }, [api, projectId, run.id, run.state, run.progress.searched, run.progress.failed]);

  const loadLog = useCallback(() => {
    const params = file === 'slurm.out' || file === 'slurm.err' ? { file } : { file, index: protein };
    if (file !== 'slurm.out' && file !== 'slurm.err' && !protein) return Promise.resolve();
    return api.get(`/alphapulldown/projects/${projectId}/msa/runs/${run.id}/log`, { params })
      .then(res => setLog(res.data))
      .catch(err => setError(errorText(err)));
  }, [api, projectId, run.id, file, protein]);

  useEffect(() => {
    loadLog();
    if (!run.active) return undefined;
    const timer = setInterval(loadLog, LOG_POLL_MS);
    return () => clearInterval(timer);
  }, [loadLog, run.active]);

  const failed = detail ? detail.failed : [];
  const failedTable = useSortedRows(failed, {
    protein: f => f.name,
    length: { value: f => f.length, type: 'number' },
    result: f => (f.status === 'oom' ? 'Out of memory (killed)' : `Failed (exit ${f.exit})`),
    seconds: { value: f => f.seconds, type: 'number' }
  }, { rememberAs: 'alphapulldown.msa.failed' });
  return (
    <div className={styles.detail}>
      {error && <p className="mff-danger-text">{error}</p>}
      <FailureNote failure={detail ? detail.failure : run.failure} what={`Run ${run.id}`} />
      <ProvenanceView record={detail ? detail.provenance : run.provenance} />
      {failed.length > 0 && (
        <>
          <h4 className="mff-box-title">Proteins that failed</h4>
          <table className="mff-table">
            <thead><tr><SortHeader table={failedTable} column="protein">Protein</SortHeader><SortHeader table={failedTable} column="length" className="mff-num">Length</SortHeader><SortHeader table={failedTable} column="result">Result</SortHeader><SortHeader table={failedTable} column="seconds" className="mff-num">Seconds</SortHeader><th /></tr></thead>
            <tbody>
              {failedTable.rows.map(f => (
                <tr key={f.index}>
                  <td className="mff-mono">{f.name}</td>
                  <td className="mff-num">{`${f.length.toLocaleString()} aa`}</td>
                  <td>{f.status === 'oom' ? 'Out of memory (killed)' : `Failed (exit ${f.exit})`}{f.reason ? <div className="mff-muted">{f.reason}</div> : null}</td>
                  <td className="mff-num">{f.seconds.toLocaleString()}</td>
                  <td><button type="button" className="mff-btn mff-btn-small" onClick={() => { setProtein(String(f.index)); setFile('protein'); }}>Log</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <div className="mff-toolbar">
        <span>Log:</span>
        <select className="mff-input" value={file} onChange={e => setFile(e.target.value)}>
          {!run.jobs && <option value="slurm.out">Job output (slurm.out)</option>}
          {!run.jobs && <option value="slurm.err">Job errors (slurm.err)</option>}
          {run.jobs && !protein && <option value="protein">Use the Log button of a failed protein</option>}
          {protein && <option value="protein">{`Protein ${protein} search`}</option>}
          {protein && run.jobs && <option value="job-out">{`Protein ${protein} job output`}</option>}
          {protein && run.jobs && <option value="job-err">{`Protein ${protein} job errors`}</option>}
        </select>
      </div>
      <LogViewer text={log.text} cut={log.truncated} maxLines={5000} label="Log" />
    </div>
  );
}

// The project has one run, shown in one card: the plan, the progress and the buttons Run (the first time), Cancel
// (while it goes) and Restart (after it stopped or failed: the same run goes on where it left).
// canEdit false: somebody who may only read the project sees the card, not the plan or the buttons.
function MsaTab({ coreApi, project, onChanged, canEdit }) {
  const { api } = coreApi;
  const msaMethod = useMsaMethod(api);
  const projectId = project.id;
  const [plan, setPlan] = useState(null);
  // what the user had open and chosen is kept per project
  const [redo, setRedo] = usePageState(`features:redo:${projectId}`, false, v => typeof v === 'boolean');
  const [runs, setRuns] = useState(null);
  const [open, setOpen] = usePageState(`features:details:${projectId}`, false, v => typeof v === 'boolean');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadPlan = useCallback(() => api.get(`/alphapulldown/projects/${projectId}/msa/plan`, { params: { redo: redo ? 1 : 0 } })
    .then(res => setPlan(res.data))
    .catch(err => setError(errorText(err))), [api, projectId, redo]);

  // an answer that comes after a newer one is dropped, so a slow old answer never puts old counts back
  const asked = useRef(0);
  const loadRuns = useCallback(() => {
    asked.current += 1;
    const mine = asked.current;
    return api.get(`/alphapulldown/projects/${projectId}/msa/runs`)
    .then(res => {
      if (mine !== asked.current) return;
      setRuns(res.data.runs);
      // A finished run adds its timings to the speed database, which changes the estimates.
      if (res.data.ingestedNow > 0) onChanged();
    })
    .catch(err => setError(errorText(err)));
  }, [api, projectId, onChanged]);

  // A different project starts from a clean slate.
  useEffect(() => {
    setPlan(null);
    setRuns(null);
    setError('');
  }, [projectId]);

  useEffect(() => { if (canEdit !== false) loadPlan(); }, [loadPlan, canEdit]);
  useEffect(() => { loadRuns(); }, [loadRuns]);

  // the run is the newest; older rows are shown (under Details) only when they hold results
  const run = runs && runs.length > 0 ? runs[0] : null;
  const earlier = (runs || []).slice(1).filter(r => r.progress.searched > 0 || r.progress.failed > 0);
  useEffect(() => {
    if (!run || !run.active) return undefined;
    const timer = setInterval(() => { loadRuns(); if (canEdit !== false) loadPlan(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [run, loadRuns, loadPlan, canEdit]);

  const base = `/alphapulldown/projects/${projectId}/msa/runs`;
  const act = request => {
    setBusy(true);
    setError('');
    request()
      .then(() => Promise.all([loadRuns(), loadPlan()]))
      .catch(err => setError(errorText(err)))
      .finally(() => setBusy(false));
  };
  const canAct = canEdit !== false && (!run || run.canChange !== false);
  const blocked = !plan || plan.problems.length > 0 || plan.toDo === 0 || !!plan.activeRun;
  return (
    <div>
      {error && <p className="mff-danger-text">{error}</p>}
      <div className="mff-box" data-msa-run>
        <div className={styles.runHeader}>
          <h4 className="mff-box-title">MSA run</h4>
          {run && <span className={badgeClass(run.state)}>{run.state}</span>}
          {run && run.slurmJobId && <span className="mff-muted">{`Slurm job ${run.slurmJobId}`}</span>}
          <span className="mff-spacer" />
          {run && <button type="button" className="mff-btn" onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>}
          {canAct && !run && <button type="button" className="mff-btn mff-btn-primary" onClick={() => act(() => api.post(base, { redo, msaMethod: msaMethod.method }))} disabled={busy || blocked}>{busy ? 'Submitting...' : 'Run'}</button>}
          {run && run.state === 'CANCELLING' && <span className="mff-muted">{run.jobs ? `Stopping: ${run.jobs.running.toLocaleString()} still running, they will finish` : 'Stopping: the job that is running will finish'}</span>}
          {canAct && run && run.active && run.state !== 'CANCELLING' && <button type="button" className="mff-btn mff-btn-danger" title="Drops what is not sent and cancels the jobs still waiting in Slurm. The jobs that are running finish and keep their features." onClick={() => act(() => api.post(`${base}/${run.id}/cancel`))} disabled={busy}>Cancel not running</button>}
          {canAct && run && run.active && <button type="button" className="mff-btn mff-btn-danger" title="Cancels every job of the run, the running ones too. The proteins they were searching are lost." onClick={() => act(() => api.post(`${base}/${run.id}/cancel`, { all: true }))} disabled={busy}>Cancel all</button>}
          {canAct && run && run.state !== 'CANCELLING' && (!run.active || run.oneJob) && <button type="button" className="mff-btn mff-btn-primary" title={run.active ? 'Ends the one job this run is and goes on with a job for each protein, keeping every protein done' : undefined} onClick={() => act(() => api.post(`${base}/${run.id}/restart`))} disabled={busy || (!!plan && (plan.problems.length > 0 || plan.toDo === 0))}>{busy ? 'Submitting...' : 'Restart'}</button>}
        </div>
        {runs === null && <p className="mff-muted">Loading...</p>}
        {runs !== null && !run && canEdit === false && <p className="mff-empty">This project has not run yet.</p>}
        {canEdit !== false && !run && <p><MsaMethodSelect state={msaMethod} /></p>}
        {run && <p><MsaMethodLine msa={run.msa} /></p>}
        {canEdit !== false && <PlanText plan={plan} redo={redo} onRedo={setRedo} hasRun={!!run} />}
        {run && <RunProgress run={run} />}
        {run && open && <RunDetail api={api} projectId={projectId} run={run} />}
        {run && open && earlier.length > 0 && (
          <div>
            <div className="mff-box-head"><h4 className="mff-box-title">Earlier runs with results</h4></div>
            {earlier.map(r => <EarlierRun key={r.id} api={api} projectId={projectId} run={r} />)}
          </div>
        )}
      </div>
      <MethodsPanel api={api} projectId={projectId} refreshKey={(runs || []).map(r => `${r.id}${r.state}`).join(',')} />
    </div>
  );
}

// An older row of the project that holds results: read only.
function EarlierRun({ api, projectId, run }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className={styles.runHeader}>
        <strong>{`Run ${run.id}`}</strong>
        <span className={badgeClass(run.state)}>{run.state}</span>
        <span className="mff-spacer" />
        <button type="button" className="mff-btn" onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>
      </div>
      <RunProgress run={run} />
      {open && <RunDetail api={api} projectId={projectId} run={run} />}
    </div>
  );
}

export default MsaTab;

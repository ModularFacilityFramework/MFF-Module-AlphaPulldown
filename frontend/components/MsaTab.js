// Features (CPU) tab: shows what a run of AlphaPulldown's feature search would be
// for the selected project (how many proteins, what it asks Slurm for),
// starts it, and follows each run - progress, failed proteins, logs. All of
// it goes through this module's own /alphapulldown routes; the backend talks
// to the Slurm module. Only ever touches core through the coreApi prop.
import React, { useCallback, useEffect, useState } from 'react';
import Progress from './Progress';
import MethodsPanel from './MethodsPanel';
import ProvenanceView from './ProvenanceView';
import { formatDuration } from './formatDuration';
import { errorText, badgeClass, formatWhen } from './runUi';
import FailureNote from './FailureNote';
import { shortFailure } from '../utils/failure';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { usePageState, useCoreApi } from '../utils/pageState';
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

function PlanPanel({ plan, redo, onRedo, onStart, starting }) {
  if (!plan) return <div className="mff-box">Loading...</div>;
  const r = plan.resources;
  const blocked = plan.problems.length > 0 || plan.toDo === 0 || !!plan.activeRun;
  return (
    <div className="mff-box">
      <h4 className="mff-box-title">New run</h4>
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
              {`One Slurm job searches ${r.parallel} protein${r.parallel === 1 ? '' : 's'} at a time (${r.rounds} round${r.rounds === 1 ? '' : 's'}) `}
              {`and asks for ${r.cpus.toLocaleString()} CPUs, ${formatGB(r.memMB)} memory and up to ${r.time}`}
              {r.partition ? ` on partition ${r.partition}.` : ' on the cluster default partition.'}
              {plan.method === 'mmseqs2' ? ' Searches use the public MMseqs2 server.' : ''}
            </p>
          )}
        </>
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
      {plan.activeRun && <p className="mff-warning">A run for this project is still going (run {plan.activeRun.id}).</p>}
      {plan.toDo === 0 && plan.proteins > 0 && plan.problems.length === 0 && (
        <p className="mff-hint">Every protein already has its features - the next tab can start.</p>
      )}
      <div className="mff-toolbar">
        {!plan.shared && (
          <label className="mff-check">
            <input type="checkbox" checked={redo} onChange={e => onRedo(e.target.checked)} />
            <span>Search again, even for your own proteins that already have features (shared library features are never rebuilt)</span>
          </label>
        )}
        <button type="button" className="mff-btn mff-btn-primary" onClick={onStart} disabled={blocked || starting}>
          {starting ? 'Submitting...' : 'Run'}
        </button>
      </div>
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

function RunCard({ run, open, onToggle, onCancel, onDelete, onAgain, busy, canAct = true }) {
  const done = run.progress.searched + run.progress.skipped;
  const percent = run.total > 0 ? Math.min(100, Math.round((done / run.total) * 100)) : 0;
  const seconds = runSeconds(run);
  return (
    <div className={styles.runCard}>
      <div className={styles.runHeader}>
        <strong>{`Run ${run.id}`}</strong>
        <span className={badgeClass(run.state)}>{run.state}</span>
        {run.slurmJobId && <span className="mff-muted">{`Slurm job ${run.slurmJobId}`}</span>}
        <span className="mff-spacer" />
        <button type="button" className="mff-btn mff-btn-primary" onClick={onToggle}>{open ? 'Hide details' : 'Details'}</button>
        {canAct && run.active && <button type="button" className="mff-btn mff-btn-danger" onClick={onCancel} disabled={busy}>Cancel</button>}
        {canAct && !run.active && <button type="button" className="mff-btn mff-btn-primary" onClick={onAgain} disabled={busy}>Run again</button>}
        {canAct && !run.active && <button type="button" className="mff-btn" onClick={onDelete} disabled={busy}>Delete</button>}
      </div>
      <Progress value={percent} max={100} label="Searched" tone="ok" />
      <div className={styles.runMeta}>
        {`${done.toLocaleString()} of ${run.total.toLocaleString()} done`}
        {run.progress.skipped > 0 ? ` (${run.progress.skipped.toLocaleString()} already had features)` : ''}
        {run.progress.failed > 0 && <span className={styles.failedText}>{`, ${run.progress.failed.toLocaleString()} failed`}</span>}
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
  const [file, setFile] = useState('slurm.out');
  const [protein, setProtein] = useState('');
  const [log, setLog] = useState({ text: '', truncated: false });
  const [error, setError] = useState('');

  useEffect(() => {
    api.get(`/alphapulldown/projects/${projectId}/msa/runs/${run.id}`)
      .then(res => setDetail(res.data))
      .catch(err => setError(errorText(err)));
  }, [api, projectId, run.id, run.state, run.progress.searched, run.progress.failed]);

  const loadLog = useCallback(() => {
    const params = file === 'protein' ? { file, index: protein } : { file };
    if (file === 'protein' && !protein) return Promise.resolve();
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
          <option value="slurm.out">Job output (slurm.out)</option>
          <option value="slurm.err">Job errors (slurm.err)</option>
          {protein && <option value="protein">{`Protein ${protein} search`}</option>}
        </select>
      </div>
      <LogViewer text={log.text} cut={log.truncated} maxLines={5000} label="Log" />
    </div>
  );
}

// canEdit false: somebody who may only read the project sees the runs, not the plan or the buttons.
function MsaTab({ coreApi, project, onChanged, canEdit }) {
  const { api } = coreApi;
  const projectId = project.id;
  const [plan, setPlan] = useState(null);
  // what the user had open and chosen is kept per project
  const [redo, setRedo] = usePageState(`features:redo:${projectId}`, false, v => typeof v === 'boolean');
  const [runs, setRuns] = useState(null);
  const [openId, setOpenId] = usePageState(`features:open-run:${projectId}`, null, v => v === null || Number.isInteger(v));
  const [starting, setStarting] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const loadPlan = useCallback(() => api.get(`/alphapulldown/projects/${projectId}/msa/plan`, { params: { redo: redo ? 1 : 0 } })
    .then(res => setPlan(res.data))
    .catch(err => setError(errorText(err))), [api, projectId, redo]);

  const loadRuns = useCallback(() => api.get(`/alphapulldown/projects/${projectId}/msa/runs`)
    .then(res => {
      setRuns(res.data.runs);
      // Finished runs add their timings to the speed database, which changes the estimates.
      if (res.data.ingestedNow > 0) onChanged();
    })
    .catch(err => setError(errorText(err))), [api, projectId, onChanged]);

  // A different project starts from a clean slate.
  useEffect(() => {
    setPlan(null);
    setRuns(null);
    setError('');
  }, [projectId]);

  useEffect(() => { if (canEdit !== false) loadPlan(); }, [loadPlan, canEdit]);
  useEffect(() => { loadRuns(); }, [loadRuns]);

  const anyActive = !!runs && runs.some(r => r.active);
  useEffect(() => {
    if (!anyActive) return undefined;
    const timer = setInterval(() => { loadRuns(); if (canEdit !== false) loadPlan(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [anyActive, loadRuns, loadPlan, canEdit]);

  function start() {
    setStarting(true);
    setError('');
    api.post(`/alphapulldown/projects/${projectId}/msa/runs`, { redo })
      .then(res => Promise.all([loadRuns(), loadPlan()]).then(() => setOpenId(res.data.id)))
      .catch(err => setError(errorText(err)))
      .finally(() => setStarting(false));
  }

  function act(run, request) {
    setBusyId(run.id);
    setError('');
    request()
      .then(() => Promise.all([loadRuns(), loadPlan()]))
      .catch(err => setError(errorText(err)))
      .finally(() => setBusyId(null));
  }

  const base = `/alphapulldown/projects/${projectId}/msa/runs`;
  return (
    <div>
      {error && <p className="mff-danger-text">{error}</p>}
      {canEdit !== false && <PlanPanel plan={plan} redo={redo} onRedo={setRedo} onStart={start} starting={starting} />}

      <div className="mff-box-head"><h4 className="mff-box-title">Runs</h4></div>
      {runs === null && <p className="mff-muted">Loading...</p>}
      {runs !== null && runs.length === 0 && <p className="mff-empty">No runs yet.</p>}
      {(runs || []).map(run => (
        <div key={run.id}>
          <RunCard
            run={run}
            open={openId === run.id}
            busy={busyId === run.id}
            canAct={canEdit !== false && run.canChange !== false}
            onToggle={() => setOpenId(openId === run.id ? null : run.id)}
            onCancel={() => act(run, () => api.post(`${base}/${run.id}/cancel`))}
            onDelete={() => act(run, () => api.delete(`${base}/${run.id}`))}
            onAgain={() => act(run, () => api.post(`${base}/${run.id}/again`).then(res => setOpenId(res.data.id)))}
          />
          {openId === run.id && <RunDetail api={api} projectId={projectId} run={run} />}
        </div>
      ))}
      <MethodsPanel api={api} projectId={projectId} refreshKey={(runs || []).map(r => `${r.id}${r.state}`).join(',')} />
    </div>
  );
}

export default MsaTab;

// One finished (or stopped) modelling job, read from the ABCFold module and
// shown here: every model with its numbers, the structure of the chosen model,
// and the job's logs. Nothing here sends the user to the ABCFold module.
import React, { useEffect, useMemo, useState } from 'react';
import { usePageState, useCoreApi } from '../../utils/pageState';
import OpenInMoorhen, { moorhenName } from '../OpenInMoorhen';
import { HelpIcon } from '../../utils/help';
import modelStyles from '../../styles/ModelJob.module.css';
import { formatDateTime } from '../../utils/dates';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { formatScore } from '../../utils/screenPatterns';
import { engineLabel, jobStateText } from '../../utils/modelling';
import FailureNote from '../FailureNote';
import { endedBadly } from '../../utils/failure';
import ModelViewer from './ModelViewer';
import ReportFrame from './ReportFrame';

const message = err => err.response?.data?.error || err.message;
const keyOf = (engine, m) => `${engine}:${m.seed}:${m.sample}`;

function save(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Log({ api, base, which }) {
  const { LogViewer } = useCoreApi().ui;
  const [log, setLog] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    setLog(null);
    setError('');
    api.get(`${base}/log`, { params: { which } })
      .then(res => { if (alive) setLog(res.data); })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, base, which]);
  if (error) return <p className="mff-danger-text">{error}</p>;
  if (!log) return <p className="mff-muted">Reading the log…</p>;
  if (!log.text) return <p className="mff-muted">This log is empty or not written yet.</p>;
  return (
    <div>
      <LogViewer text={log.text} cut={log.truncated} maxLines={5000} label="Log" />
    </div>
  );
}

function ModelJob({ coreApi, run, foldOrd, projectId, onClose }) {
  const { api } = coreApi;
  const base = `/alphapulldown/models/${run.id}/jobs/${foldOrd}`;
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = usePageState(`modelling:model:${run.id}:${foldOrd}`, '', v => typeof v === 'string');
  const [logName, setLogName] = usePageState(`modelling:log:${run.id}:${foldOrd}`, '', v => v === '' || v === 'out' || v === 'err');
  const [structure, setStructure] = useState({ key: '', text: null, error: '' });
  const [reportError, setReportError] = useState('');

  useEffect(() => {
    let alive = true;
    setJob(null);
    setError('');
    api.get(base)
      .then(res => { if (alive) setJob(res.data); })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, base]);

  const models = useMemo(() => (job ? job.engines.flatMap(e => e.models.map(m => ({ ...m, engine: e.engine, key: keyOf(e.engine, m) }))) : []), [job]);
  const chosen = models.find(m => m.key === picked) || models.find(m => m.best && m.file) || models.find(m => m.file) || null;
  const table = useSortedRows(models, {
    engine: { value: m => engineLabel(m.engine), type: 'text' },
    seed: { value: m => m.seed, type: 'number' },
    sample: { value: m => m.sample, type: 'number' },
    interface: { value: m => m.interfaceIptm, type: 'number' },
    iptm: { value: m => m.iptm, type: 'number' },
    ptm: { value: m => m.ptm, type: 'number' },
    rank: { value: m => m.rankingScore, type: 'number' },
    plddt: { value: m => m.plddt, type: 'number' }
  }, { rememberAs: 'alphapulldown.modelling.models' });

  const chosenFile = chosen ? chosen.file : null;
  const chosenKey = chosen ? chosen.key : '';
  useEffect(() => {
    if (!chosenFile) { setStructure({ key: '', text: null, error: '' }); return undefined; }
    let alive = true;
    setStructure({ key: chosenKey, text: null, error: '' });
    api.get(`${base}/model`, { params: { file: chosenFile }, responseType: 'text', transformResponse: [d => d] })
      .then(res => { if (alive) setStructure({ key: chosenKey, text: res.data, error: '' }); })
      .catch(err => { if (alive) setStructure({ key: chosenKey, text: null, error: message(err) }); });
    return () => { alive = false; };
  }, [api, base, chosenFile, chosenKey]);

  if (error) return <p className="mff-danger-text">{error}</p>;
  if (!job) return <p className="mff-muted">Reading the job…</p>;
  const download = () => {
    const extension = chosenFile.endsWith('.pdb') ? 'pdb' : 'cif';
    save(`${run.name}_${job.candidate || 'fold'}_${chosen.engine}_s${chosen.seed}_${chosen.sample}.${extension}`.replace(/[^A-Za-z0-9_.-]+/g, '_'), new Blob([structure.text], { type: 'text/plain' }));
  };
  const clash = models.some(m => m.clash);
  // The ABCFold report page, in a new tab (the one place MFF opens one): a fresh ticket at each click,
  // and the address built from the one this module's route was asked at.
  const openReport = () => {
    setReportError('');
    const tab = window.open('', '_blank');
    const asked = `${base}/report`;
    api.post(asked)
      .then(res => {
        const here = typeof api.getUri === 'function' ? api.getUri({ url: asked }) : `${(api.defaults && api.defaults.baseURL) || ''}${asked}`;
        const url = here.replace(asked, `/abcfold/jobs/${encodeURIComponent(res.data.abcfoldJobId)}/report/${encodeURIComponent(res.data.ticket)}/${res.data.entry}`);
        if (tab) tab.location.href = url; else window.open(url, '_blank');
      })
      .catch(err => { if (tab) tab.close(); setReportError(message(err)); });
  };
  return (
    <div className="mff-box" data-model-job>
      <p>
        <strong>{job.candidate || `Fold ${job.foldOrd}`}</strong>{` · ${job.pattern} · ${jobStateText(job)}`}
        {job.startedAt ? ` · started ${formatDateTime(job.startedAt)}` : ''}{job.endedAt ? ` · ended ${formatDateTime(job.endedAt)}` : ''}{' '}
        {job.abcfoldJobId && <button type="button" className="mff-btn mff-btn-primary" onClick={openReport}>Open the ABCFold report in a new tab</button>}{' '}
        <button type="button" className="mff-btn" onClick={onClose}>Close</button>
      </p>
      {reportError && <p className="mff-danger-text" role="alert">{reportError}</p>}
      {job.problem && <p className="mff-warning">{`The scores could not be read just now: ${job.problem}`}</p>}
      {endedBadly(job.state) ? (
        <FailureNote
          what="This job"
          stage={job.diagnosis && job.diagnosis.stage ? job.diagnosis.stage : ''}
          failure={{
            state: job.state,
            reason: (job.diagnosis && job.diagnosis.failureReason) || job.error || '',
            exitCode: job.diagnosis && job.diagnosis.exitCode !== null && job.diagnosis.exitCode !== undefined ? String(job.diagnosis.exitCode) : null,
            endedAt: job.endedAt
          }}
        />
      ) : job.error && <p className="mff-warning">{job.error}</p>}
      {models.length === 0 ? <p className="mff-muted">{job.state === 'COMPLETED' ? 'ABCFold gave no models for this job.' : 'No model yet.'}</p> : (
        <div>
          <div className="mff-box-head"><h4 className="mff-box-title">Models <HelpIcon page="modelling" anchor="models" label="Help on the models" /></h4></div>
          {clash && <p className="mff-hint">A model marked "clash" has atoms too close together.</p>}
          <div className="mff-table-wrap">
            <table className="mff-table">
              <thead>
                <tr>
                  <SortHeader table={table} column="engine">Engine</SortHeader>
                  <SortHeader table={table} column="seed" className="mff-num">Seed</SortHeader>
                  <SortHeader table={table} column="sample" className="mff-num">Sample</SortHeader>
                  <SortHeader table={table} column="interface" className="mff-num">Interface ipTM</SortHeader>
                  <SortHeader table={table} column="iptm" className="mff-num">ipTM</SortHeader>
                  <SortHeader table={table} column="ptm" className="mff-num">pTM</SortHeader>
                  <SortHeader table={table} column="rank" className="mff-num">Ranking score</SortHeader>
                  <SortHeader table={table} column="plddt" className="mff-num">pLDDT</SortHeader>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {table.rows.map(m => (
                  <tr key={m.key} onClick={() => m.file && setPicked(m.key)} className={[m.file ? modelStyles.clickRow : '', chosen && chosen.key === m.key ? modelStyles.picked : ''].join(' ')}>
                    <td>{engineLabel(m.engine)}</td>
                    <td className="mff-num">{m.seed}</td>
                    <td className="mff-num">{m.sample}</td>
                    <td className="mff-num">{formatScore(m.interfaceIptm)}</td>
                    <td className="mff-num">{formatScore(m.iptm)}</td>
                    <td className="mff-num">{formatScore(m.ptm)}</td>
                    <td className="mff-num">{formatScore(m.rankingScore)}</td>
                    <td className="mff-num">{m.plddt === null ? '' : m.plddt.toFixed(1)}</td>
                    <td>{[m.best ? 'best' : '', m.clash ? 'clash' : '', chosen && chosen.key === m.key ? 'shown below' : ''].filter(Boolean).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {chosen && !chosen.file && <p className="mff-muted">ABCFold has no structure file for this model.</p>}
          {chosen && chosen.file && (
            <div>
              <div className="mff-box-head"><h4 className="mff-box-title">{`Structure of ${engineLabel(chosen.engine)}, seed ${chosen.seed}, sample ${chosen.sample}`} <HelpIcon page="modelling" anchor="structure" label="Help on the structure" /></h4></div>
              {structure.error && <p className="mff-danger-text">{structure.error}</p>}
              {!structure.error && structure.text === null && <p className="mff-muted">Reading the model…</p>}
              {structure.text !== null && structure.key === chosen.key && (
                <div>
                  <ModelViewer text={structure.text} rememberAs="alphapulldown.modelling.structure" />
                  <button type="button" className="mff-btn mff-btn-primary" onClick={download}>Download the model</button>{' '}
                  <OpenInMoorhen coreApi={coreApi} projectId={projectId} label="Open in Moorhen" getFiles={() => [{ name: `${moorhenName(run.name, job.candidate || 'fold', chosen.engine, `s${chosen.seed}`, chosen.sample)}.${chosenFile.endsWith('.pdb') ? 'pdb' : 'cif'}`, text: structure.text }]} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {job.abcfoldJobId && (
        <>
          <div className="mff-box-head"><h4 className="mff-box-title">ABCFold report <HelpIcon page="modelling" anchor="report" label="Help on the report" /></h4></div>
          <ReportFrame api={api} base={base} ready={job.state === 'COMPLETED'} />
        </>
      )}
      <div className="mff-box-head"><h4 className="mff-box-title">Logs <HelpIcon page="modelling" anchor="logs" label="Help on the logs" /></h4></div>
      <div className="mff-toolbar">
        <button type="button" className={logName === 'out' ? 'mff-btn mff-btn-primary' : 'mff-btn'} onClick={() => setLogName(logName === 'out' ? '' : 'out')}>Output log</button>
        <button type="button" className={logName === 'err' ? 'mff-btn mff-btn-primary' : 'mff-btn'} onClick={() => setLogName(logName === 'err' ? '' : 'err')}>Error log</button>
      </div>
      {logName && <Log api={api} base={base} which={logName} />}
    </div>
  );
}

export default ModelJob;

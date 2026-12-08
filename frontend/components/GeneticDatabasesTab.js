// The Genetic databases tab: the databases the pipeline searches, how old they
// are, and updating and checking them. The updates run on the server whether
// or not this page is open.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import styles from '../styles/SequencesTab.module.css';
import own from '../styles/LibraryTab.module.css';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { count, formatBytes } from '../utils/libraryFormat';
import { formatDate, formatDateTime } from '../utils/dates';
import { STATUS, actionName, confirmText, fraction, isLive, progressLine } from '../utils/databases';
import { usePageState } from '../utils/pageState';
import { HelpIcon, HelpTip } from '../utils/help';
import TemplateRedo from './TemplateRedo';
import { useWriteAccess } from '../utils/access';

const BUSY_MS = 5000;
const IDLE_MS = 60000;
const CHIPS = { up_to_date: 'chipGreen', updating: 'chipBlue', update_available: 'chipAmber', failed: 'chipAmber', stopped: 'chipAmber', missing: 'chipAmber' };

const message = err => err.response?.data?.error || err.message;

function JobLog({ api, job }) {
  const [lines, setLines] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    api.get(`/alphapulldown/genetic-database-jobs/${job.id}/log`)
      .then(res => { if (alive) { setLines(res.data.lines); setError(''); } })
      .catch(err => { if (alive) setError(message(err)); });
    return () => { alive = false; };
  }, [api, job.id, job.state, job.bytesDone, job.phase]);
  if (error) return <div className={styles.errorText}>{error}</div>;
  if (lines === null) return <div className={styles.muted}>Loading the log…</div>;
  return <pre className={styles.mono} data-log style={{ maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{lines.join('\n') || 'Nothing written yet.'}</pre>;
}

// A job that is going, or ended without finishing.
function JobCard({ api, job, name, openLog, setOpenLog, onAction, busy }) {
  const part = fraction(job);
  const open = openLog === job.id;
  return (
    <div className={own.downloadRow} data-job={job.id}>
      <div className={own.downloadHead}>
        <strong>{`${actionName(job)}: ${name}`}</strong>
        <span className={`${styles.chip} ${isLive(job) ? styles.chipBlue : styles.chipAmber}`}>{job.state}</span>
        {job.canStop && <button type="button" className={styles.btnRed} disabled={busy} onClick={() => onAction(job, 'stop')}>Stop</button>}
        {job.canResume && <button type="button" className={styles.btnBlue} disabled={busy} onClick={() => onAction(job, 'resume')}>Resume</button>}
        <button type="button" className={styles.btnGray} aria-expanded={open} onClick={() => setOpenLog(open ? null : job.id)}>{open ? 'Hide log' : 'Log'}</button>
      </div>
      {isLive(job) && (
        <>
          <div>{job.phase}</div>
          {part === null ? <progress className={own.progress} aria-label={`${name} progress`} /> : <progress className={own.progress} value={part} max={1} aria-label={`${name} progress`} />}
          <div className={styles.hint}>{progressLine(job)}</div>
          <div className={styles.muted}>{`Started by ${job.startedBy} on ${formatDateTime(job.startedAt)}. It goes on if you leave this page.`}</div>
        </>
      )}
      {!isLive(job) && job.result && <div className={job.state === 'failed' ? styles.errorText : styles.hint}>{job.result}</div>}
      {open && <JobLog api={api} job={job} />}
    </div>
  );
}

const COLUMNS = [
  ['name', 'Database'], ['usedBy', 'Used for'], ['bytes', 'Size'], ['files', 'Files'], ['release', 'Release'],
  ['dataDate', 'Data date'], ['updatedAt', 'Last updated'], ['status', 'Status']
];

function Databases({ databases, busy, onStart }) {
  const table = useSortedRows(databases, {
    name: d => d.name,
    usedBy: d => d.usedBy.join(', '),
    bytes: { value: d => d.bytes, type: 'number' },
    files: { value: d => d.files, type: 'number' },
    release: d => d.release,
    dataDate: { value: d => d.dataDate, type: 'date' },
    updatedAt: { value: d => d.updatedAt, type: 'date' },
    status: d => STATUS[d.status]
  }, { rememberAs: 'alphapulldown.databases.list' });
  return (
    <div className={styles.tableWrapper}>
      <table className={styles.table}>
        <thead>
          <tr>
            {COLUMNS.map(([key, label]) => (
              <SortHeader key={key} table={table} column={key} label={label}>
                <HelpTip tab="databases" tipKey={key}>{label}</HelpTip>
              </SortHeader>
            ))}
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map(d => (
            <tr key={d.id} data-database={d.id}>
              <td>
                <strong>{d.name}</strong>
                <div className={styles.muted}>{d.what}</div>
                <div className={`${styles.muted} ${styles.mono}`}>{d.path}</div>
              </td>
              <td>{d.usedBy.join(', ')}</td>
              <td>{d.bytes === null ? '' : formatBytes(d.bytes)}</td>
              <td>{count(d.files)}</td>
              <td>{d.release}</td>
              <td>{formatDate(d.dataDate)}</td>
              <td>{formatDateTime(d.updatedAt)}</td>
              <td>
                <span className={`${styles.chip} ${styles[CHIPS[d.status]] || ''}`}>{STATUS[d.status]}</span>
                {d.statusNote && <div className={styles.muted}>{d.statusNote}</div>}
              </td>
              <td>
                {d.canUpdate || d.canCheck ? (
                  <>
                    {d.canUpdate && <button type="button" className={styles.btnBlue} disabled={busy} onClick={() => onStart(d, 'update')}>Update</button>}
                    {d.canCheck && <button type="button" className={styles.btnGray} disabled={busy} onClick={() => onStart(d, 'check')}>Check</button>}
                  </>
                ) : <span className={styles.muted}>{d.noUpdateReason}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function History({ jobs, nameOf }) {
  const table = useSortedRows(jobs, {
    database: j => nameOf(j),
    action: j => actionName(j),
    started: { value: j => j.startedAt, type: 'date' },
    ended: { value: j => j.endedAt, type: 'date' },
    by: j => j.startedBy,
    state: j => j.state,
    result: j => j.result
  }, { rememberAs: 'alphapulldown.databases.history' });
  const columns = [['database', 'Database'], ['action', 'Action'], ['started', 'Started'], ['ended', 'Ended'], ['by', 'By'], ['state', 'State'], ['result', 'Result']];
  return (
    <div className={styles.tableWrapper}>
      <table className={styles.table}>
        <thead><tr>{columns.map(([key, label]) => <SortHeader key={key} table={table} column={key} label={label}>{label}</SortHeader>)}</tr></thead>
        <tbody>
          {table.rows.map(j => (
            <tr key={j.id}>
              <td>{nameOf(j)}</td><td>{actionName(j)}</td><td>{formatDateTime(j.startedAt)}</td><td>{formatDateTime(j.endedAt)}</td>
              <td>{j.startedBy}</td><td>{j.state}</td><td>{j.result}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// What the page shows to someone who may look but not change: no action is offered.
function lockedData(data) {
  return { ...data, canChange: false, databases: data.databases.map(d => ({ ...d, canUpdate: false, canCheck: false })) };
}

function GeneticDatabasesTab({ coreApi, canEdit }) {
  const { api } = coreApi;
  const canWrite = useWriteAccess(coreApi);
  const [data, setData] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [openLog, setOpenLog] = usePageState('databases:log', null);
  const [showHistory, setShowHistory] = usePageState('databases:history', false, v => typeof v === 'boolean');
  const timer = useRef(null);
  const alive = useRef(true);

  const load = useCallback(() => {
    clearTimeout(timer.current);
    return Promise.all([api.get('/alphapulldown/genetic-databases'), api.get('/alphapulldown/genetic-database-jobs')])
      .then(([list, history]) => {
        if (!alive.current) return;
        setData(canEdit === false ? lockedData(list.data) : list.data);
        setJobs(history.data.jobs);
        setError('');
        const going = history.data.jobs.some(isLive) || list.data.otherUpdate || list.data.databases.some(d => d.statusNote === 'Counting the files.');
        clearTimeout(timer.current);
        timer.current = setTimeout(load, going ? BUSY_MS : IDLE_MS);
      })
      .catch(err => {
        if (!alive.current) return;
        setError(message(err));
        clearTimeout(timer.current);
        timer.current = setTimeout(load, IDLE_MS);
      });
  }, [api, canEdit]);

  useEffect(() => {
    alive.current = true;
    load();
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
    };
  }, [load]);

  function act(request) {
    setBusy(true);
    setActionError('');
    return request
      .catch(err => setActionError(message(err)))
      .then(load)
      .finally(() => setBusy(false));
  }

  function start(database, kind) {
    if (kind === 'update' && !window.confirm(confirmText(database))) return;
    act(api.post(`/alphapulldown/genetic-databases/${database.id}/${kind}`));
  }

  if (!data) return error ? <div className={styles.errorBanner}>{error}</div> : <p className={styles.muted}>Looking at the databases…</p>;

  const nameOf = job => {
    if (job.group === 'pdb') return 'PDB structures and sequences';
    const found = data.databases.find(d => d.id === job.databaseId);
    return found ? found.name : job.databaseId;
  };
  // the latest job of each database that is going or did not finish
  const latest = jobs.filter((job, at) => jobs.findIndex(j => j.group === job.group) === at && job.state !== 'done');

  return (
    <div>
      <h4 className={styles.sectionTitle}>Genetic databases <HelpIcon page="databases" label="Help on the genetic databases" /></h4>
      <p className={styles.muted}>
        {`Folder: ${data.folder}`}
        {data.diskFreeBytes !== null && ` · ${formatBytes(data.diskFreeBytes)} free`}
        {` · looked at ${formatDateTime(data.checkedAt)}`}
      </p>
      {error && <div className={styles.errorBanner}>{error}</div>}
      {!data.canChange && <p className={styles.hint} data-read-only>You can look at the databases, the history and the logs. Only staff can update, check, stop or resume them.</p>}
      {actionError && <div className={styles.errorBanner} role="alert">{actionError}</div>}
      {data.otherUpdate && <div className={styles.warningBanner} data-other-update>{data.otherUpdate.note}</div>}
      {data.warnings.map(w => <div key={w} className={styles.warningBanner}>{w}</div>)}
      {latest.map(job => (
        <JobCard key={job.id} api={api} job={job} name={nameOf(job)} busy={busy} openLog={openLog} setOpenLog={setOpenLog}
          onAction={(j, what) => act(api.post(`/alphapulldown/genetic-database-jobs/${j.id}/${what}`))} />
      ))}
      <Databases databases={data.databases} busy={busy} onStart={start} />

      <button type="button" className={own.helpToggle} aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>
        {showHistory ? '▾ ' : '▸ '}{`History (${count(jobs.length)})`}
      </button>
      {showHistory && <History jobs={jobs} nameOf={nameOf} />}

      <TemplateRedo api={api} canRedo={canWrite('precompute')} updating={!!data.otherUpdate || jobs.some(j => j.group === 'pdb' && j.kind === 'update' && isLive(j))} />
    </div>
  );
}

export default GeneticDatabasesTab;

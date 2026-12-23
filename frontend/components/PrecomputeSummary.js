// The top of the Library tab: how the precompute runs (MSA and template
// searches for the features of a proteome) are going. One row for each run that
// goes now or ended in the last week: proteins done of all with a bar, the ones
// that failed, the Slurm jobs, how fast it is, when it began and when it should
// end. It reads the same run data as the proteome's card, again every few
// seconds while the tab is open. A click on a row opens that proteome's card.
import React, { useCallback, useEffect, useState } from 'react';
import Progress from './Progress';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { HelpIcon, HelpTip } from '../utils/help';
import { formatDateTime } from '../utils/dates';
import { count, percentText } from '../utils/libraryFormat';
import { STATE_WORDS, duration, hoursMinutes, isGoing } from '../utils/featureRuns';

const GOING_MS = 15000;
const IDLE_MS = 60000;
const CHIP = { running: 'mff-chip-info', stopping: 'mff-chip-warn', finished: 'mff-chip-ok', interrupted: 'mff-chip-warn', stopped: 'mff-chip-muted' };

// Slurm jobs of the run by what they are doing: running, waiting (queued or not
// sent yet) and ended.
export function batchesOf(jobs) {
  const running = jobs.running || 0;
  const pending = (jobs.queued || 0) + (jobs.waiting || 0);
  return { running, pending, ended: Math.max(0, (jobs.total || 0) - running - pending) };
}

// "12 per hour", "3.5 per hour"; '' when it is not known.
export function rateText(rate) {
  if (rate === null || rate === undefined) return '';
  return `${rate >= 10 ? count(Math.round(rate)) : String(Math.round(rate * 10) / 10)} per hour`;
}

// One message line with its own button that hides it (for everybody, until something new happens to it).
function MessageLine({ className, onClear, children }) {
  return (
    <div className={className} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span>{children}</span>
      <HelpTip tab="library" tipKey="clear_message">
        <button type="button" className="mff-btn mff-btn-small" aria-label="Clear this message" onClick={e => { e.stopPropagation(); onClear(); }}>Clear</button>
      </HelpTip>
    </div>
  );
}

function PrecomputeSummary({ api, held, onOpen }) {
  const [runs, setRuns] = useState(null);
  const [clearError, setClearError] = useState('');

  const load = useCallback(() => api.get('/alphapulldown/feature-runs/progress')
    .then(res => setRuns((res.data.runs || []).map(r => ({ ...r, endsAt: isGoing(r) && r.estimate ? r.estimate.endsAt : null }))))
    .catch(err => { if (err.response?.status === 403) setRuns(false); }), [api]);
  useEffect(() => { load(); }, [load]);
  const going = Array.isArray(runs) && runs.some(isGoing);
  useEffect(() => {
    const timer = setInterval(load, going ? GOING_MS : IDLE_MS);
    return () => clearInterval(timer);
  }, [going, load]);

  // hides one message line at once, then reads the runs again
  const clearLine = (run, kind, reason = '') => {
    setClearError('');
    setRuns(rows => (Array.isArray(rows) ? rows.map(r => {
      if (r.id !== run.id) return r;
      if (kind === 'failure') return { ...r, failures: r.failures.filter(g => g.reason !== reason) };
      if (kind === 'preemption') return { ...r, preemption: { ...r.preemption, cleared: true } };
      return { ...r, problem: '' };
    }) : rows));
    return api.post(`/alphapulldown/feature-runs/${run.id}/clear-message`, { kind, reason })
      .catch(err => setClearError(`The message could not be cleared: ${err.response?.data?.message || err.message}`))
      .then(load);
  };

  const list = Array.isArray(runs) ? runs : [];
  const proteome = run => {
    const h = (held || []).find(x => x.upid === run.upid);
    return `${h && h.organism ? h.organism : run.upid} ${run.upid}`;
  };
  const table = useSortedRows(list, {
    proteome,
    state: r => (isGoing(r) ? '0' : '1') + (STATE_WORDS[r.state] || r.state),
    done: { value: r => (r.counts.total ? r.counts.done / r.counts.total : 0), type: 'number' },
    failed: { value: r => r.counts.failed, type: 'number' },
    batches: { value: r => batchesOf(r.jobs).running, type: 'number' },
    rate: { value: r => (r.ratePerHour === null || r.ratePerHour === undefined ? null : r.ratePerHour), type: 'number' },
    ends: { value: r => r.endsAt, type: 'date' },
    started: { value: r => r.startedAt, type: 'date' }
  }, { rememberAs: 'alphapulldown.library.progress' });

  // someone who may not precompute features has no runs to see
  if (runs === false || runs === null) return null;

  return (
    <div data-precompute-summary>
      <div className="mff-box-head">
        <h4 className="mff-box-title">Precompute progress <HelpIcon page="library" anchor="precompute-progress" label="Help on the precompute progress" /></h4>
      </div>
      {clearError && <div className="mff-danger-text" role="alert">{clearError}</div>}
      {!going && <p className="mff-muted">{list.length ? 'No precompute is running.' : 'No precompute is running, and none ran in the last week.'}</p>}
      {list.length > 0 && (
        <div className="mff-table-wrap">
          <table className="mff-table">
            <thead>
              <tr>
                <SortHeader table={table} column="proteome">Proteome</SortHeader>
                <SortHeader table={table} column="state">State</SortHeader>
                <SortHeader table={table} column="done">Proteins done</SortHeader>
                <SortHeader table={table} column="failed" className="mff-num">Failed</SortHeader>
                <SortHeader table={table} column="batches">Slurm batches</SortHeader>
                <SortHeader table={table} column="rate" className="mff-num">Rate</SortHeader>
                <SortHeader table={table} column="ends">Estimated finish</SortHeader>
                <SortHeader table={table} column="started">Started</SortHeader>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(r => {
                const b = batchesOf(r.jobs);
                const c = r.counts;
                const h = (held || []).find(x => x.upid === r.upid);
                const pre = r.preemption || { count: 0 };
                const showPreempted = pre.count > 0 && !pre.cleared;
                const trouble = (r.failures && r.failures.length > 0) || showPreempted || r.problem;
                return (
                  <React.Fragment key={r.id}>
                  <tr data-run-row={r.id} onClick={() => onOpen(r.upid)} style={{ cursor: 'pointer' }}>
                    <td>
                      <button type="button" className="mff-btn mff-btn-link" onClick={e => { e.stopPropagation(); onOpen(r.upid); }}>{h && h.organism ? h.organism : r.upid}</button>
                      <div className="mff-muted">{`${r.upid}, release ${r.release}${r.mode === 'templates' ? ', templates again' : ''}`}</div>
                    </td>
                    <td><span className={`mff-chip ${CHIP[r.state] || 'mff-chip-muted'}`}>{STATE_WORDS[r.state] || r.state}</span></td>
                    <td>
                      <Progress value={c.done} max={c.total || 1} label={`Proteins done for ${r.upid}`} tone={r.state === 'finished' ? 'ok' : undefined} />
                      <div className="mff-muted">{`${count(c.done)} of ${count(c.total)} (${percentText(c.done, c.total)})`}</div>
                    </td>
                    <td className={`mff-num${c.failed > 0 ? ' mff-danger-text' : ''}`}>{count(c.failed)}</td>
                    <td>{`${count(b.running)} running, ${count(b.pending)} pending, ${count(b.ended)} done`}</td>
                    <td className="mff-num">{rateText(r.ratePerHour)}</td>
                    <td>{isGoing(r) && r.estimate ? <>{formatDateTime(r.estimate.endsAt)}<div className="mff-muted">{`about ${hoursMinutes(r.estimate.leftSeconds)} left`}</div></> : ''}</td>
                    <td>{r.startedAt ? formatDateTime(r.startedAt) : ''}{!isGoing(r) && r.endedAt ? <div className="mff-muted">{`ended ${formatDateTime(r.endedAt)}`}</div> : null}</td>
                  </tr>
                  {trouble && (
                    <tr data-run-why={r.id} onClick={() => onOpen(r.upid)} style={{ cursor: 'pointer' }}>
                      <td colSpan={8}>
                        {(r.failures || []).map(g => <MessageLine key={g.reason} className="mff-danger-text" onClear={() => clearLine(r, 'failure', g.reason)}>{`${count(g.count)} failed: ${g.reason}`}</MessageLine>)}
                        {showPreempted && <MessageLine className="mff-warn-text" onClear={() => clearLine(r, 'preemption')}>{`Preempted by other work ${count(pre.count)} ${pre.count === 1 ? 'time' : 'times'}${pre.last ? `, last ${formatDateTime(pre.last)}` : ''}${pre.lostSeconds ? `, ${duration(pre.lostSeconds)} of work lost` : ''}. A batch whose job was preempted is sent again.`}</MessageLine>}
                        {r.problem && <MessageLine className="mff-danger-text" onClear={() => clearLine(r, 'problem')}>{`Slurm: ${r.problem}`}</MessageLine>}
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default PrecomputeSummary;

// One run: how far it is, its statistics, failures, proteins and who did what.
import React from 'react';
import shared from '../../styles/SequencesTab.module.css';
import own from '../../styles/LibraryTab.module.css';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { count, formatBytes } from '../../utils/libraryFormat';
import { formatDateTime } from '../../utils/dates';
import { duration, estimateNote, hoursMinutes, jobsLine, proteinsLine, timesRequeued } from '../../utils/featureRuns';
import { usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';

function Section({ id, title, children }) {
  const [open, setOpen] = usePageState(`features:open-${id}`, id !== 'proteins', v => typeof v === 'boolean');
  return (
    <div>
      <button type="button" className={own.helpToggle} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾ ' : '▸ '}{title}</button>
      {open && children}
    </div>
  );
}

function Bands({ bands }) {
  const table = useSortedRows(bands.map((b, i) => ({ ...b, order: i })), {
    band: { value: b => b.order, type: 'number' },
    proteins: { value: b => b.proteins, type: 'number' },
    average: { value: b => b.average, type: 'number' },
    median: { value: b => b.median, type: 'number' },
    slowest: { value: b => b.slowest, type: 'number' }
  }, { rememberAs: 'alphapulldown.features.bands' });
  return (
    <div className={shared.tableWrapper}>
      <table className={shared.table}>
        <thead>
          <tr>
            {[['band', 'Length'], ['proteins', 'Proteins'], ['average', 'Average'], ['median', 'Median'], ['slowest', 'Slowest']].map(([key, label]) => (
              <SortHeader key={key} table={table} column={key} label={label}>{label}</SortHeader>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(b => (
            <tr key={b.label}><td>{b.label}</td><td>{count(b.proteins)}</td><td>{duration(b.average)}</td><td>{duration(b.median)}</td><td>{duration(b.slowest)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Proteins({ proteins, attempts }) {
  const table = useSortedRows(proteins, {
    name: p => p.name,
    length: { value: p => p.length, type: 'number' },
    job: p => p.jobId,
    node: p => p.node,
    start: { value: p => p.startedAt, type: 'date' },
    end: { value: p => p.endedAt, type: 'date' },
    seconds: { value: p => p.seconds, type: 'number' },
    result: p => p.status
  }, { rememberAs: 'alphapulldown.features.proteins' });
  const columns = [['name', 'Protein'], ['length', 'Length'], ['job', 'Job id'], ['node', 'Node'], ['start', 'Start'], ['end', 'End'], ['seconds', 'Duration'], ['result', 'Result']];
  return (
    <>
      {attempts > proteins.length && <p className={shared.muted}>{`The latest ${count(proteins.length)} of ${count(attempts)}; the download has all.`}</p>}
      <div className={shared.tableWrapper}>
        <table className={shared.table}>
          <thead><tr>{columns.map(([key, label]) => <SortHeader key={key} table={table} column={key} label={label}>{label}</SortHeader>)}</tr></thead>
          <tbody>
            {table.rows.map(p => (
              <tr key={p.id} data-protein={p.name}>
                <td className={shared.mono}>{p.name}</td><td>{count(p.length)}</td><td>{p.jobId}</td><td>{p.node}</td>
                <td>{formatDateTime(p.startedAt)}</td><td>{formatDateTime(p.endedAt)}</td>
                <td>{['running', 'requeued'].includes(p.status) ? '' : duration(p.seconds)}</td>
                <td>{p.status}{p.error ? <div className={shared.muted}>{p.error.slice(-200)}</div> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// How long a run has been going and when it should end.
function Timing({ timing }) {
  const e = timing.estimate;
  return (
    <div className={own.cardGrid} data-timing>
      {timing.elapsedSeconds !== null && (
        <>
          <span className={own.cardLabel}>Running for</span>
          <span>{`${hoursMinutes(timing.elapsedSeconds)} (since ${formatDateTime(timing.startedAt)})`}</span>
        </>
      )}
      {e && (
        <>
          <span className={own.cardLabel}>Estimated end</span>
          <span>
            {`${formatDateTime(e.endsAt)}, about ${hoursMinutes(e.leftSeconds)} left `}
            <HelpIcon page="library" anchor="precompute-log" label="Help on the estimated end" />
            <div className={shared.muted}>{estimateNote(e)}</div>
          </span>
        </>
      )}
    </div>
  );
}

function FeatureDetail({ run, onDownload }) {
  const c = run.counts;
  const s = run.stats;
  const progress = [proteinsLine(run), jobsLine(run)].filter(Boolean).join(' · ');
  return (
    <div data-run>
      <p>
        <strong>{`${c.total ? Math.floor((100 * c.done) / c.total) : 0}%`}</strong>
        {run.mode === 'templates'
          ? ` of ${count(c.total)} proteins have their templates redone. `
          : ` of ${count(c.total)}${run.sample ? ' proteins (timing test)' : run.scope === 'reviewed' ? ' reviewed proteins' : ' proteins'} done. `}
        {progress}
      </p>
      <progress className={own.progress} max={c.total || 1} value={c.done} />
      {run.timing && <Timing timing={run.timing} />}
      {run.problem && <div className={shared.warningBanner}>{run.problem}</div>}
      <Section id="stats" title="Statistics">
        <div className={own.cardGrid}>
          <span className={own.cardLabel}>Time per protein</span>
          <span>{s.average === null ? 'none searched yet' : `average ${duration(s.average)}, median ${duration(s.median)}, slowest ${duration(s.slowest)} (${count(s.proteins)} searched)`}</span>
          <span className={own.cardLabel}>CPU-hours used</span><span>{count(s.cpuHours)}</span>
          <span className={own.cardLabel}>Disk used</span><span>{formatBytes(s.bytes)}</span>
          {run.jobs.requeued > 0 && (
            <>
              <span className={own.cardLabel}>Gave way</span>
              <span>{`Jobs were ${timesRequeued(run.jobs.requeued)} for other work. This is not a failure.`}</span>
            </>
          )}
        </div>
        {s.bands.length > 0 && <Bands bands={s.bands} />}
      </Section>
      {run.failed.length > 0 && (
        <Section id="failed" title={`Failed proteins (${count(run.failed.length)})`}>
          <p>Failed searches are tried again by itself up to three times. <HelpIcon page="library" anchor="failed" label="Help on failed proteins" /></p>
          <ul className={own.warnList}>
            {run.failed.slice(0, 200).map(f => <li key={f.name} className={own.warnItem}><span className={shared.mono}>{f.name}</span>{` (${count(f.length)} residues): ${f.error ? f.error.slice(-300) : f.status === 'oom' ? 'out of memory' : `exit code ${f.exit}`}`}{f.gaveUp ? ` Failed ${f.attempts} times; it is not tried again by itself.` : ''}</li>)}
          </ul>
        </Section>
      )}
      <Section id="proteins" title="Every protein">
        <Proteins proteins={run.proteins} attempts={run.attempts} />
      </Section>
      <Section id="events" title="Log of the run">
        <ul className={own.warnList}>
          {run.events.map(e => <li key={e.id}>{`${formatDateTime(e.at)} — ${e.action} by ${e.by}${e.detail ? `: ${e.detail}` : ''}`}</li>)}
        </ul>
      </Section>
      <p><button type="button" className={shared.btnGray} onClick={onDownload}>Download the log (CSV)</button> <HelpIcon page="library" anchor="precompute-log" label="Help on the log" /></p>
    </div>
  );
}

export default FeatureDetail;

// One run: how far it is, its statistics, failures, proteins and who did what.
import React from 'react';
import Progress from '../Progress';
import own from '../../styles/LibraryTab.module.css';
import { SortHeader, useSortedRows } from '../../utils/sortableTable';
import { SearchBox, useSearchedRows } from '../../utils/searchBox';
import { count, formatBytes } from '../../utils/libraryFormat';
import { formatDateTime } from '../../utils/dates';
import { duration, estimateNote, hoursMinutes, jobsLine, proteinsLine, slurmWord, timesPreempted, timesRequeued } from '../../utils/featureRuns';
import { usePageState } from '../../utils/pageState';
import { HelpIcon } from '../../utils/help';
import { setsText } from '../MsaMethodSelect';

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
    <div className="mff-table-wrap">
      <table className="mff-table">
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
  const search2 = useSearchedRows(proteins, { rememberAs: 'alphapulldown.features.proteins' });
  const table = useSortedRows(search2.rows, {
    name: p => p.name,
    length: { value: p => p.length, type: 'number' },
    job: p => p.jobId,
    node: p => p.node,
    start: { value: p => p.startedAt, type: 'date' },
    end: { value: p => p.endedAt, type: 'date' },
    seconds: { value: p => p.seconds, type: 'number' },
    result: p => p.status,
    sets: p => setsText(p.msaSets)
  }, { rememberAs: 'alphapulldown.features.proteins' });
  const columns = [['name', 'Protein'], ['length', 'Length'], ['job', 'Job id'], ['node', 'Node'], ['start', 'Start'], ['end', 'End'], ['seconds', 'Duration'], ['result', 'Result'], ['sets', 'MSA sets']];
  return (
    <>
      {attempts > proteins.length && <p className="mff-muted">{`The latest ${count(proteins.length)} of ${count(attempts)}; the download has all.`}</p>}
      <SearchBox search={search2} placeholder="Search the proteins" />
      <div className="mff-table-wrap">
        <table className="mff-table">
          <thead><tr>{columns.map(([key, label]) => <SortHeader key={key} table={table} column={key} label={label}>{label}</SortHeader>)}</tr></thead>
          <tbody>
            {table.rows.map(p => (
              <tr key={p.id} data-protein={p.name}>
                <td className="mff-mono">{p.name}</td><td>{count(p.length)}</td><td>{p.jobId}</td><td>{p.node}</td>
                <td>{formatDateTime(p.startedAt)}</td><td>{formatDateTime(p.endedAt)}</td>
                <td>{['running', 'requeued'].includes(p.status) ? '' : duration(p.seconds)}</td>
                <td>{p.status}{p.error ? <div className="mff-muted">{p.error.slice(-200)}</div> : null}</td>
                <td>{setsText(p.msaSets)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// Where each batch that still has proteins to search stands in Slurm: which job
// is on it (whoever sent it), how long its proteins should take for their
// length, and what stopping from outside has cost it.
function Batches({ slurm }) {
  const table = useSortedRows(slurm.batches, {
    batch: { value: b => b.id, type: 'number' },
    left: { value: b => b.left, type: 'number' },
    longest: { value: b => b.longest, type: 'number' },
    expected: { value: b => b.expectedSeconds, type: 'number' },
    state: b => slurmWord(b.state),
    job: { value: b => (b.slurmJobId ? Number(b.slurmJobId) : null), type: 'number' },
    node: b => b.node,
    since: { value: b => b.startedAt, type: 'date' },
    preempted: { value: b => b.preempted, type: 'number' },
    lost: { value: b => b.lostSeconds, type: 'number' }
  }, { rememberAs: 'alphapulldown.features.batches' });
  const columns = [['batch', 'Batch'], ['left', 'Proteins left'], ['longest', 'Longest (residues)'], ['expected', 'Expected for the longest'], ['state', 'Slurm'], ['job', 'Job id'], ['node', 'Node'], ['since', 'Started'], ['preempted', 'Preempted'], ['lost', 'Searching lost']];
  return (
    <>
      <p className="mff-muted">
        {`Every Slurm job of this run counts, whoever sent it.${slurm.scope === 'own' ? ' Only the jobs your account can see are listed.' : ''} A batch whose job Slurm preempted is sent again by itself (one sent by hand waits for Resume).`}
      </p>
      {slurm.unassigned.length > 0 && (
        <p className="mff-muted">
          {`In Slurm for this run, not tied to a batch yet (it ties itself to one when it starts its first protein): ${slurm.unassigned.map(u => `${u.jobId} (${slurmWord(u.state)}${u.partition ? `, ${u.partition}` : ''})`).join(', ')}.`}
        </p>
      )}
      <div className="mff-table-wrap">
        <table className="mff-table">
          <thead><tr>{columns.map(([key, label]) => <SortHeader key={key} table={table} column={key} label={label}>{label}</SortHeader>)}</tr></thead>
          <tbody>
            {table.rows.map(b => (
              <tr key={b.id} data-batch={b.id}>
                <td>{b.id}</td>
                <td>{count(b.left)}</td>
                <td>{count(b.longest)}</td>
                <td>{duration(b.expectedSeconds)}</td>
                <td>{slurmWord(b.state)}{b.byHand ? ' (sent by hand)' : ''}{b.partition ? `, ${b.partition}` : ''}{b.current ? <div className="mff-muted">{`${b.current.name}, ${count(b.current.length)} residues`}</div> : null}</td>
                <td>{b.slurmJobId}</td>
                <td>{b.node}</td>
                <td>{formatDateTime(b.startedAt)}</td>
                <td>{b.preempted ? `${timesPreempted(b.preempted)}${b.lastPreemptedAt ? `, last ${formatDateTime(b.lastPreemptedAt)}` : ''}` : ''}</td>
                <td>{b.lostSeconds ? duration(b.lostSeconds) : ''}</td>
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
            <div className="mff-muted">{estimateNote(e)}</div>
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
      <Progress max={c.total || 1} value={c.done} />
      {run.copying > 0 && <p>{`${count(run.copying)} ${run.copying === 1 ? 'protein is' : 'proteins are'} being copied from other feature sets.`}</p>}
      {run.timing && <Timing timing={run.timing} />}
      {run.problem && <div className="mff-warning">{run.problem}</div>}
      {run.slurm && run.slurm.batches.length > 0 && (
        <Section id="batches" title={`Slurm jobs of the ${count(run.slurm.batches.length)} batches still open`}>
          <Batches slurm={run.slurm} />
        </Section>
      )}
      <Section id="stats" title="Statistics">
        <div className={own.cardGrid}>
          <span className={own.cardLabel}>Time per protein</span>
          <span>{s.average === null ? 'none searched yet' : `average ${duration(s.average)}, median ${duration(s.median)}, slowest ${duration(s.slowest)} (${count(s.proteins)} searched)`}</span>
          <span className={own.cardLabel}>CPU-hours used</span><span>{count(s.cpuHours)}</span>
          <span className={own.cardLabel}>Disk used</span><span>{formatBytes(s.bytes)}</span>
          {run.jobs.preempted > 0 && (
            <>
              <span className={own.cardLabel}>Preempted</span>
              <span>{`Slurm stopped jobs of this run for other work ${count(run.jobs.preempted)} ${run.jobs.preempted === 1 ? 'time' : 'times'}${run.jobs.lostSeconds ? `, which cost about ${duration(run.jobs.lostSeconds)} of searching` : ''}. Such a batch is sent again by itself (one sent by hand waits for Resume) and the protein it was on starts again from the beginning. This is not a failure of the protein.`}</span>
            </>
          )}
          {run.jobs.requeued > 0 && (
            <>
              <span className={own.cardLabel}>Put back in the queue</span>
              <span>{`Before this version, jobs were ${timesRequeued(run.jobs.requeued)} (by Slurm after other work took their place, or by the job itself). This is not a failure.`}</span>
            </>
          )}
        </div>
        {s.bands.length > 0 && <Bands bands={s.bands} />}
      </Section>
      {run.retrying > 0 && <p>{`${count(run.retrying)} ${run.retrying === 1 ? 'protein that failed is' : 'proteins that failed are'} being tried once more, each in a job of its own.`}</p>}
      {run.failed.length > 0 && (
        <Section id="failed" title={`Failed proteins (${count(run.failed.length)})`}>
          <p>A failed protein is tried once more by itself (with more memory if it ran out), and its batch carries on meanwhile. These still failed, or were not tried again (over the time limit). Use Resume to search them again. <HelpIcon page="library" anchor="failed" label="Help on failed proteins" /></p>
          <ul className={own.warnList}>
            {run.failed.slice(0, 200).map(f => <li key={f.name} className={own.warnItem}><span className="mff-mono">{f.name}</span>{` (${count(f.length)} residues${f.node ? `, on ${f.node}` : ''}${f.triedAgain ? ', tried twice' : ''}): ${f.error ? f.error.slice(0, 600) : f.status === 'oom' ? 'out of memory' : `exit code ${f.exit}`}`}</li>)}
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
      <p><button type="button" className="mff-btn" onClick={onDownload}>Download the log (CSV)</button> <HelpIcon page="library" anchor="precompute-log" label="Help on the log" /></p>
    </div>
  );
}

export default FeatureDetail;

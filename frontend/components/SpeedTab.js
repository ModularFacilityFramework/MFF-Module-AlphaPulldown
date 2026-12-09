// Speed statistics (staff only): what the anonymised speed database holds and
// how much each estimate rests on. Read-only - the samples carry no names,
// users or projects, and nothing here can add, change or remove one. Rendered
// from GET /alphapulldown/speed/summary (backend/routes/speedRoutes.js).
import React, { useCallback, useEffect, useState } from 'react';
import { formatDuration } from './formatDuration';
import { errorText } from './runUi';
import { usePageState } from '../utils/pageState';
import { SortHeader, useSortedRows } from '../utils/sortableTable';
import { formatDate } from '../utils/dates';
import styles from '../styles/SpeedTab.module.css';
import { HelpTip } from '../utils/help';

const STAGE_TITLES = { msa: 'MSA search (CPU)', fold: 'Structure prediction (GPU)', screen: 'Screen folds (GPU)' };
const LEVEL_TEXT = {
  none: { text: 'No estimate', className: 'levelNone', hint: 'Fewer than 5 finished samples: too few for an estimate.' },
  low: { text: 'Low', className: 'levelLow', hint: '5 to 29 finished samples.' },
  good: { text: 'Good', className: 'levelGood', hint: '30 or more finished samples.' }
};

function fmt(value) {
  return Number(value).toLocaleString();
}

function seconds(value) {
  return value === null || value === undefined ? '—' : formatDuration(value);
}

function Tile({ value, label, sub }) {
  return (
    <div className={styles.tile}>
      <div className={styles.tileValue}>{value}</div>
      <div className={styles.tileLabel}>{label}</div>
      {sub && <div className={styles.tileSub}>{sub}</div>}
    </div>
  );
}

function Overview({ summary }) {
  const total = summary.totals.msa.samples + summary.totals.fold.samples + summary.totals.screen.samples;
  return (
    <div className={styles.tiles}>
      <Tile value={fmt(total)} label="Samples recorded" sub={summary.firstDay ? `${formatDate(summary.firstDay)} to ${formatDate(summary.lastDay)}` : 'none yet'} />
      {Object.keys(STAGE_TITLES).map(stage => {
        const t = summary.totals[stage];
        const notFinished = t.oom + t.timeout + t.failed;
        return (
          <Tile
            key={stage}
            value={fmt(t.samples)}
            label={STAGE_TITLES[stage]}
            sub={t.samples > 0 ? `${fmt(t.ok)} finished, ${fmt(notFinished)} did not` : undefined}
          />
        );
      })}
    </div>
  );
}

function Activity({ activity }) {
  const peak = Math.max(1, ...activity.map(d => d.msa + d.fold + d.screen));
  const total = activity.reduce((acc, d) => acc + d.msa + d.fold + d.screen, 0);
  return (
    <div className={styles.panel}>
      <h4 className={styles.panelTitle}>Samples recorded per day, last {activity.length} days</h4>
      {total === 0 ? (
        <p className={styles.muted}>Nothing recorded in this period.</p>
      ) : (
        <div className={styles.activity}>
          {activity.map(d => (
            <div
              key={d.day}
              className={styles.activityDay}
              title={`${formatDate(d.day)}: ${d.msa} MSA search, ${d.fold} prediction, ${d.screen} screen fold`}
            >
              <div className={styles.activityScreen} style={{ height: `${(d.screen / peak) * 100}%` }} />
              <div className={styles.activityFold} style={{ height: `${(d.fold / peak) * 100}%` }} />
              <div className={styles.activityMsa} style={{ height: `${(d.msa / peak) * 100}%` }} />
            </div>
          ))}
        </div>
      )}
      <p className={styles.legend}>
        <span className={`${styles.swatch} ${styles.activityMsa}`} /> MSA
        <span className={`${styles.swatch} ${styles.activityFold}`} /> Prediction
        <span className={`${styles.swatch} ${styles.activityScreen}`} /> Screen fold
      </p>
    </div>
  );
}

const LEVEL_RANK = { none: 0, low: 1, good: 2 };

function Bands({ bands, stage }) {
  const table = useSortedRows(bands, {
    size: b => b.label,
    samples: { value: b => b.samples, type: 'number' },
    finished: { value: b => b.finished, type: 'number' },
    quick: { value: b => (b.run ? b.run.p25 : null), type: 'number' },
    median: { value: b => (b.run ? b.run.p50 : null), type: 'number' },
    slow: { value: b => (b.run ? b.run.p90 : null), type: 'number' }
  }, { rememberAs: `alphapulldown.speed.${stage}-bands` });
  return (
    <table className={styles.bandTable}>
      <thead>
        <tr><SortHeader table={table} column="size">Size (aa)</SortHeader><SortHeader table={table} column="samples" className={styles.numeric}>Samples</SortHeader><SortHeader table={table} column="finished" className={styles.numeric}>Finished</SortHeader><SortHeader table={table} column="quick" className={styles.numeric}>Quickest quarter</SortHeader><SortHeader table={table} column="median" className={styles.numeric}>Median</SortHeader><SortHeader table={table} column="slow" className={styles.numeric}>Slowest tenth</SortHeader></tr>
      </thead>
      <tbody>
        {table.rows.map(b => (
          <tr key={b.label}>
            <td>{b.label}</td>
            <td className={styles.numeric}>{fmt(b.samples)}</td>
            <td className={styles.numeric}>{fmt(b.finished)}</td>
            <td className={styles.numeric}>{seconds(b.run && b.run.p25)}</td>
            <td className={styles.numeric}>{seconds(b.run && b.run.p50)}</td>
            <td className={styles.numeric}>{seconds(b.run && b.run.p90)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function GroupRow({ group, stage, open, onToggle }) {
  const level = LEVEL_TEXT[group.level];
  const notFinished = group.oom + group.timeout + group.failed;
  return (
    <>
      <tr className={styles.groupRow} onClick={onToggle}>
        <td>
          <button type="button" className={styles.toggle} aria-expanded={open} onClick={e => { e.stopPropagation(); onToggle(); }}>
            {open ? '▾' : '▸'}
          </button>
        </td>
        <td title={group.method}>{group.methodText}</td>
        <td title={group.hardware}>{group.hardwareText}</td>
        <td className={styles.numeric}>{fmt(group.samples)}</td>
        <td className={styles.numeric}>{fmt(group.finished)}</td>
        <td className={styles.numeric} title={`${group.oom} out of memory, ${group.timeout} timed out, ${group.failed} failed`}>
          {notFinished > 0 ? <span className={styles.failedText}>{fmt(notFinished)}</span> : '0'}
        </td>
        <td><span className={`${styles.badge} ${styles[level.className]}`} title={level.hint}>{level.text}</span></td>
        <td className={styles.numeric}>{seconds(group.run && group.run.p50)}</td>
        <td className={styles.numeric}>{seconds(group.run && group.run.p90)}</td>
        <td className={styles.numeric}>{seconds(group.queue && group.queue.p50)}</td>
        <td className={styles.numeric}>{fmt(group.minLength)} - {fmt(group.maxLength)}</td>
      </tr>
      {open && (
        <tr>
          <td />
          <td colSpan={10} className={styles.bandCell}>
            <Bands bands={group.bands} stage={stage} />
            <p className={styles.muted}>
              Times are for finished jobs only. Queue time is the median wait before a job started (blank for MSA searches, which are timed per protein).
            </p>
          </td>
        </tr>
      )}
    </>
  );
}

function StageTable({ stage, groups }) {
  const [openKey, setOpenKey] = usePageState(`speed:open:${stage}`, null); // the expanded row, remembered
  const keyOf = g => `${g.method}|${g.hardware}`;
  const table = useSortedRows(groups, {
    what: g => g.methodText,
    where: g => g.hardwareText,
    samples: { value: g => g.samples, type: 'number' },
    finished: { value: g => g.finished, type: 'number' },
    notFinished: { value: g => g.oom + g.timeout + g.failed, type: 'number' },
    confidence: { value: g => LEVEL_RANK[g.level], type: 'number' },
    typical: { value: g => (g.run ? g.run.p50 : null), type: 'number' },
    slow: { value: g => (g.run ? g.run.p90 : null), type: 'number' },
    queue: { value: g => (g.queue ? g.queue.p50 : null), type: 'number' },
    sizes: { value: g => g.minLength, type: 'number' }
  }, { rememberAs: `alphapulldown.speed.${stage}` });
  return (
    <div className={styles.panel}>
      <h4 className={styles.panelTitle}>{STAGE_TITLES[stage]}</h4>
      {groups.length === 0 ? (
        <p className={styles.muted}>No samples yet. Each finished {stage === 'msa' ? 'MSA search' : stage === 'screen' ? 'screen fold' : 'structure prediction'} adds one.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th />
                <SortHeader table={table} column="what">What was run</SortHeader><SortHeader table={table} column="where">Where</SortHeader><SortHeader table={table} column="samples" className={styles.numeric}>Samples</SortHeader><SortHeader table={table} column="finished" className={styles.numeric}>Finished</SortHeader><SortHeader table={table} column="notFinished" className={styles.numeric}>Did not</SortHeader><SortHeader table={table} column="confidence" label="Confidence"><HelpTip tab="speed" tipKey="confidence">Confidence</HelpTip></SortHeader><SortHeader table={table} column="typical" className={styles.numeric}>Typical</SortHeader><SortHeader table={table} column="slow" className={styles.numeric}>Slow</SortHeader><SortHeader table={table} column="queue" className={styles.numeric}>Queue</SortHeader><SortHeader table={table} column="sizes" className={styles.numeric}>Sizes (aa)</SortHeader>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(g => (
                <GroupRow
                  key={keyOf(g)}
                  stage={stage}
                  group={g}
                  open={openKey === keyOf(g)}
                  onToggle={() => setOpenKey(openKey === keyOf(g) ? null : keyOf(g))}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SpeedTab({ coreApi }) {
  const { api } = coreApi;
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    return api.get('/alphapulldown/speed/summary')
      .then(res => { setSummary(res.data); setError(''); })
      .catch(err => setError(errorText(err)))
      .finally(() => setLoading(false));
  }, [api]);

  useEffect(() => { load(); }, [load]);

  if (!summary) return error ? <p className={styles.errorText}>{error}</p> : <div className={styles.muted}>Loading...</div>;

  const partial = Object.keys(STAGE_TITLES).filter(stage => summary.loaded[stage] < summary.totals[stage].samples);
  return (
    <div>
      <p className={styles.hint}>
        Every finished MSA search and structure prediction adds one anonymous sample: sizes, a method label, a hardware label, how long it took and how it ended.
        No user, project, protein name or sequence is stored. New jobs cannot be started yet, so these come from earlier ones.
      </p>
      <div className={styles.controls}>
        <button type="button" className={styles.btnGray} onClick={load} disabled={loading}>{loading ? 'Refreshing...' : 'Refresh'}</button>
        {error && <span className={styles.errorText}>{error}</span>}
      </div>

      <Overview summary={summary} />
      <Activity activity={summary.activity} />

      {partial.length > 0 && (
        <p className={styles.warning}>
          The tables below use the newest {partial.map(stage => `${fmt(summary.loaded[stage])} of ${fmt(summary.totals[stage].samples)} ${STAGE_TITLES[stage]}`).join(' and ')} samples,
          which are the ones the estimates learn from. Older ones are still stored.
        </p>
      )}
      {summary.groupsOmitted > 0 && (
        <p className={styles.warning}>{fmt(summary.groupsOmitted)} smaller classes are not listed.</p>
      )}

      {Object.keys(STAGE_TITLES).map(stage => (
        <StageTable key={stage} stage={stage} groups={summary.groups.filter(g => g.stage === stage)} />
      ))}
      <p className={styles.muted}>
        A class is one method on one kind of hardware. An estimate only learns from its own class, so a class with no estimate needs more finished jobs of exactly that kind.
        Click a row for the timings by size.
      </p>
    </div>
  );
}

export default SpeedTab;

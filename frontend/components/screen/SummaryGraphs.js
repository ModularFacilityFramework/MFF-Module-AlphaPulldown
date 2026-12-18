// The screen's scores as graphs, all drawn by core: how the interface ipTM is
// spread over the finished folds (with the cut-off), how it goes with a second
// score, and the best folds side by side. Each mark has its value on hover,
// and the table below holds the same numbers.
import React from 'react';
import { useCoreApi } from '../../utils/pageState';
import { formatScore } from '../../utils/screenPatterns';

const BIN = 0.05;
const HEIGHT = 220;
export const BEST_TOP = 10;
export const BEST_MIN = 0.6;

const present = v => typeof v === 'number' && Number.isFinite(v);
const nameOf = r => r.candidate || `fold ${r.ord}`;

// The best folds as the screen sends them to ABCFold: top ten at or above the cut-off.
export function bestOf(rows) {
  return rows.filter(r => present(r.criteria.interfaceIptm)).sort((a, b) => b.criteria.interfaceIptm - a.criteria.interfaceIptm || a.ord - b.ord).slice(0, BEST_TOP);
}

function Histogram({ values }) {
  const { Plot } = useCoreApi();
  const bins = Array.from({ length: Math.round(1 / BIN) }, (_, i) => ({ from: i * BIN, n: 0 }));
  values.forEach(v => { bins[Math.min(bins.length - 1, Math.max(0, Math.floor(v / BIN)))].n += 1; });
  const filled = bins.filter(b => b.n > 0);
  const series = (name, colour, list) => ({
    name,
    kind: 'bar',
    colour,
    x: list.map(b => b.from + BIN / 2),
    y: list.map(b => b.n),
    labels: list.map(b => `${b.n} fold${b.n === 1 ? '' : 's'} with interface ipTM from ${b.from.toFixed(2)} to ${(b.from + BIN).toFixed(2)}`)
  });
  return (
    <div className="mff-box">
      <div className="mff-box-head"><span className="mff-box-title">How the interface ipTM is spread over the finished folds</span></div>
      <Plot
        label="Histogram of the interface ipTM of the finished folds"
        height={HEIGHT}
        zoom={false}
        legend={false}
        x={{ label: 'Interface ipTM', type: 'number', min: 0, max: 1 }}
        y={{ label: 'Folds', zero: true, whole: true }}
        lines={[{ axis: 'x', value: BEST_MIN, label: `cut-off ${BEST_MIN}` }]}
        series={[
          series('Below the cut-off', 'muted', filled.filter(b => b.from < BEST_MIN - 1e-9)),
          series('At or above the cut-off', 'brand', filled.filter(b => b.from >= BEST_MIN - 1e-9))
        ]}
      />
    </div>
  );
}

function Scatter({ rows, best }) {
  const { Plot } = useCoreApi();
  const second = rows.some(r => present(r.criteria.ipsae)) ? { key: 'ipsae', label: 'ipSAE' } : { key: 'pdockq2', label: 'pDockQ2' };
  const points = rows.filter(r => present(r.criteria.interfaceIptm) && present(r.criteria[second.key]));
  if (points.length === 0) return null;
  const bestSet = new Set(best.map(b => b.ord));
  const clamp = v => Math.min(1, Math.max(0, v));
  const series = (name, colour, list) => ({
    name,
    kind: 'scatter',
    colour,
    x: list.map(r => clamp(r.criteria.interfaceIptm)),
    y: list.map(r => clamp(r.criteria[second.key])),
    labels: list.map(r => `${nameOf(r)} (${r.pattern}): interface ipTM ${formatScore(r.criteria.interfaceIptm)}, ${second.label} ${formatScore(r.criteria[second.key])}`)
  });
  return (
    <div className="mff-box">
      <div className="mff-box-head"><span className="mff-box-title">{`Interface ipTM against ${second.label}`}</span></div>
      <Plot
        label={`Interface ipTM against ${second.label} of the finished folds`}
        height={HEIGHT}
        zoom={false}
        x={{ label: 'Interface ipTM', type: 'number', min: 0, max: 1 }}
        y={{ label: second.label, type: 'number', min: 0, max: 1 }}
        series={[
          series('The other folds', 'muted', points.filter(r => !bestSet.has(r.ord))),
          series('The best folds', 'brand', points.filter(r => bestSet.has(r.ord)))
        ]}
      />
    </div>
  );
}

function BestBars({ best }) {
  const { UsageBar } = useCoreApi();
  if (best.length === 0) return null;
  return (
    <div className="mff-box">
      <div className="mff-box-head"><span className="mff-box-title">{`The ${best.length} best folds by interface ipTM`}</span></div>
      {best.map((r, i) => (
        <UsageBar
          key={r.ord}
          label={`${i + 1}. ${nameOf(r)}`}
          value={Math.max(0, r.criteria.interfaceIptm)}
          max={1}
          text={formatScore(r.criteria.interfaceIptm)}
          colour={r.criteria.interfaceIptm >= BEST_MIN ? 'brand' : 'muted'}
        />
      ))}
    </div>
  );
}

function SummaryGraphs({ rows }) {
  const values = rows.map(r => r.criteria.interfaceIptm).filter(present);
  if (values.length === 0) return <p className="mff-muted">No finished fold has an interface ipTM to draw.</p>;
  const best = bestOf(rows).filter(r => r.criteria.interfaceIptm >= BEST_MIN);
  return (
    <div className="mff-grid" data-graphs>
      <Histogram values={values} />
      <Scatter rows={rows} best={best} />
      <BestBars best={bestOf(rows)} />
    </div>
  );
}

export default SummaryGraphs;

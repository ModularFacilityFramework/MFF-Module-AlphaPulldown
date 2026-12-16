// The screen's scores as graphs: how the interface ipTM is spread over the
// finished folds (with the cut-off), how it goes with a second score, and the
// best folds side by side. Colours come from the theme only; each mark has its
// value in a tooltip, and the table below holds the same numbers.
import React from 'react';
import styles from '../../styles/SummaryGraphs.module.css';
import { formatScore } from '../../utils/screenPatterns';

const W = 560;
const H = 220;
const LEFT = 44;
const RIGHT = 12;
const TOP = 24;
const BOTTOM = 34;
const innerW = W - LEFT - RIGHT;
const innerH = H - TOP - BOTTOM;
const BIN = 0.05;
export const BEST_TOP = 10;
export const BEST_MIN = 0.6;

const present = v => typeof v === 'number' && Number.isFinite(v);

// The best folds as the screen sends them to ABCFold: top ten at or above the cut-off.
export function bestOf(rows) {
  return rows.filter(r => present(r.criteria.interfaceIptm)).sort((a, b) => b.criteria.interfaceIptm - a.criteria.interfaceIptm || a.ord - b.ord).slice(0, BEST_TOP);
}

function Axes({ xTicks, yTicks, x, y, xLabel, yLabel }) {
  return (
    <g>
      {yTicks.map(t => (
        <g key={`y${t}`}>
          <line x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} className={styles.grid} />
          <text x={LEFT - 6} y={y(t) + 4} textAnchor="end" className={styles.tick}>{Number(t.toFixed(2))}</text>
        </g>
      ))}
      {xTicks.map(t => <text key={`x${t}`} x={x(t)} y={H - BOTTOM + 14} textAnchor="middle" className={styles.tick}>{Number(t.toFixed(2))}</text>)}
      <text x={LEFT + innerW / 2} y={H - 4} textAnchor="middle" className={styles.label}>{xLabel}</text>
      <text x={12} y={TOP + innerH / 2} textAnchor="middle" className={styles.label} transform={`rotate(-90 12 ${TOP + innerH / 2})`}>{yLabel}</text>
    </g>
  );
}

function Histogram({ values }) {
  const bins = Array.from({ length: Math.round(1 / BIN) }, (_, i) => ({ from: i * BIN, n: 0 }));
  values.forEach(v => { bins[Math.min(bins.length - 1, Math.max(0, Math.floor(v / BIN)))].n += 1; });
  const most = Math.max(1, ...bins.map(b => b.n));
  const x = v => LEFT + v * innerW;
  const y = n => TOP + innerH - (n / most) * innerH;
  const step = Math.max(1, Math.ceil(most / 4));
  const yTicks = [];
  for (let t = 0; t <= most; t += step) yTicks.push(t);
  return (
    <figure className={styles.figure}>
      <figcaption className={styles.title}>How the interface ipTM is spread over the finished folds</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Histogram of the interface ipTM of the finished folds" className={styles.svg}>
        <Axes x={x} y={y} xTicks={[0, 0.2, 0.4, 0.6, 0.8, 1]} yTicks={yTicks} xLabel="Interface ipTM" yLabel="Folds" />
        {bins.filter(b => b.n > 0).map(b => (
          <rect key={b.from} x={x(b.from) + 1} y={y(b.n)} width={Math.max(1, innerW * BIN - 2)} height={TOP + innerH - y(b.n)} rx="2" className={b.from >= BEST_MIN - 1e-9 ? styles.markBrand : styles.markMuted}>
            <title>{`${b.n} fold${b.n === 1 ? '' : 's'} with interface ipTM from ${b.from.toFixed(2)} to ${(b.from + BIN).toFixed(2)}`}</title>
          </rect>
        ))}
        <line x1={x(BEST_MIN)} x2={x(BEST_MIN)} y1={TOP} y2={TOP + innerH} className={styles.cut} />
        <text x={x(BEST_MIN) + 4} y={TOP - 8} className={styles.tick}>{`cut-off ${BEST_MIN}`}</text>
      </svg>
    </figure>
  );
}

function Scatter({ rows, best }) {
  const second = rows.some(r => present(r.criteria.ipsae)) ? { key: 'ipsae', label: 'ipSAE' } : { key: 'pdockq2', label: 'pDockQ2' };
  const points = rows.filter(r => present(r.criteria.interfaceIptm) && present(r.criteria[second.key]));
  if (points.length === 0) return null;
  const x = v => LEFT + v * innerW;
  const y = v => TOP + innerH - v * innerH;
  const bestSet = new Set(best.map(b => b.ord));
  const dot = (r, cls) => (
    <circle key={r.ord} cx={x(Math.min(1, Math.max(0, r.criteria.interfaceIptm)))} cy={y(Math.min(1, Math.max(0, r.criteria[second.key])))} r="4" className={cls}>
      <title>{`${r.candidate || `fold ${r.ord}`} (${r.pattern}): interface ipTM ${formatScore(r.criteria.interfaceIptm)}, ${second.label} ${formatScore(r.criteria[second.key])}`}</title>
    </circle>
  );
  return (
    <figure className={styles.figure}>
      <figcaption className={styles.title}>{`Interface ipTM against ${second.label}`}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Interface ipTM against ${second.label} of the finished folds`} className={styles.svg}>
        <Axes x={x} y={y} xTicks={[0, 0.2, 0.4, 0.6, 0.8, 1]} yTicks={[0, 0.5, 1]} xLabel="Interface ipTM" yLabel={second.label} />
        {points.filter(r => !bestSet.has(r.ord)).map(r => dot(r, styles.dotMuted))}
        {points.filter(r => bestSet.has(r.ord)).map(r => dot(r, styles.dotBrand))}
      </svg>
      <div className={styles.legend}>
        <span><span className={`${styles.swatch} ${styles.swatchBrand}`} />The best folds</span>
        <span><span className={`${styles.swatch} ${styles.swatchMuted}`} />The other folds</span>
      </div>
    </figure>
  );
}

function BestBars({ best }) {
  if (best.length === 0) return null;
  const row = 20;
  const height = TOP + best.length * row + 24;
  const labelW = 150;
  const x = v => labelW + v * (W - labelW - 40);
  return (
    <figure className={styles.figure}>
      <figcaption className={styles.title}>{`The ${best.length} best folds by interface ipTM`}</figcaption>
      <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label="The best folds by interface ipTM" className={styles.svg}>
        {[0, 0.5, 1].map(t => <line key={t} x1={x(t)} x2={x(t)} y1={TOP} y2={TOP + best.length * row} className={styles.grid} />)}
        {[0, 0.5, 1].map(t => <text key={`t${t}`} x={x(t)} y={TOP + best.length * row + 14} textAnchor="middle" className={styles.tick}>{t}</text>)}
        {best.map((r, i) => (
          <g key={r.ord}>
            <text x={labelW - 6} y={TOP + i * row + 13} textAnchor="end" className={styles.tick}>{`${i + 1}. ${r.candidate || `fold ${r.ord}`}`}</text>
            <rect x={x(0)} y={TOP + i * row + 3} width={Math.max(2, x(Math.max(0, r.criteria.interfaceIptm)) - x(0))} height="12" rx="2" className={r.criteria.interfaceIptm >= BEST_MIN ? styles.markBrand : styles.markMuted}>
              <title>{`${r.candidate || `fold ${r.ord}`} (${r.pattern}): interface ipTM ${formatScore(r.criteria.interfaceIptm)}`}</title>
            </rect>
            <text x={x(Math.max(0, r.criteria.interfaceIptm)) + 4} y={TOP + i * row + 13} className={styles.tick}>{formatScore(r.criteria.interfaceIptm)}</text>
          </g>
        ))}
      </svg>
    </figure>
  );
}

function SummaryGraphs({ rows }) {
  const values = rows.map(r => r.criteria.interfaceIptm).filter(present);
  if (values.length === 0) return <p className={styles.muted}>No finished fold has an interface ipTM to draw.</p>;
  const best = bestOf(rows).filter(r => r.criteria.interfaceIptm >= BEST_MIN);
  return (
    <div className={styles.graphs} data-graphs>
      <Histogram values={values} />
      <Scatter rows={rows} best={best} />
      <BestBars best={bestOf(rows)} />
    </div>
  );
}

export default SummaryGraphs;

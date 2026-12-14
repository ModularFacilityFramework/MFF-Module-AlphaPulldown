// The results of a screen as one graph: the pairs from left to right in the
// table's order (best first unless the user sorts otherwise), one strip of bars
// per ticked score, each with its own scale (they are not comparable numbers).
// Pointing at a pair lights it in every strip; clicking opens the result.
import React, { useEffect, useRef, useState } from 'react';
import styles from '../../styles/SequencesTab.module.css';
import { usePageState } from '../../utils/pageState';
import { formatScore, judgeValue } from '../../utils/screenPatterns';

const LEFT = 40;
const STRIP = 86;
const TITLE = 18;
const GAP = 18;
const LABELS = 74;
const MIN_SLOT = 14;
const MAX_SLOT = 46;
const DEFAULT_TICKS = ['interface', 'ipsae', 'pdockq2', 'pae'];

const fromScores = key => s => (typeof s[key] === 'number' ? s[key] : null);
// by the whole column name
const fromJudge = names => s => judgeValue(s.judge, names);

// max: the top of the scale; grows to hold a larger value
export const PLOT_SCORES = [
  { key: 'interface', label: 'Interface ipTM', pick: fromScores('interfaceIptmBest'), max: 1, digits: 2 },
  { key: 'ipsae', label: 'ipSAE', pick: fromJudge(['interface_ipsae', 'ipsae']), max: 1, digits: 2 },
  { key: 'pdockq2', label: 'pDockQ2', pick: fromJudge(['interface_pdockq2', 'pdockq2']), max: 1, digits: 2 },
  { key: 'pae', label: 'Interface PAE min (Å, lower is better)', pick: fromScores('interfacePaeMinBest'), max: 32, digits: 1 },
  { key: 'iptm', label: 'ipTM', pick: fromScores('iptm'), max: 1, digits: 2 },
  { key: 'ptm', label: 'pTM', pick: fromScores('ptm'), max: 1, digits: 2 },
  { key: 'ranking', label: 'Ranking score', pick: fromScores('rankingScore'), max: 1, digits: 2 },
  { key: 'metascore', label: 'AlphaJudge meta score', pick: fromJudge(['interface_meta_score']), max: 1, digits: 2 },
  { key: 'lis', label: 'LIS', pick: fromJudge(['interface_lis']), max: 1, digits: 2 },
  { key: 'ilis', label: 'iLIS', pick: fromJudge(['interface_ilis']), max: 1, digits: 2 },
  { key: 'pdockq', label: 'pDockQ', pick: fromJudge(['pdockq/mpdockq']), max: 1, digits: 2 },
  { key: 'avgpae', label: 'Interface PAE mean (Å, lower is better)', pick: fromJudge(['average_interface_pae']), max: 32, digits: 1 },
  { key: 'plddt', label: 'Interface pLDDT', pick: fromJudge(['interface_average_plddt']), max: 100, digits: 1 },
  { key: 'interfaceMean', label: 'Interface ipTM (mean of the chain pairs)', pick: fromScores('interfaceIptmMean'), max: 1, digits: 2 },
  { key: 'disordered', label: 'Fraction disordered', pick: fromScores('fractionDisordered'), max: 1, digits: 2 }
];

export const pairName = f => (f.control ? `${f.control} only` : f.candidate || f.spec);

const isKeys = v => Array.isArray(v) && v.every(k => typeof k === 'string');

// a bar with a rounded top, standing on the baseline
function barPath(x, width, top, base) {
  const r = Math.min(4, width / 2, base - top);
  return `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${base}Z`;
}

function ResultsPlot({ folds, openOrd, onOpen }) {
  const [ticked, setTicked] = usePageState('screen:plot-scores', DEFAULT_TICKS, isKeys);
  const [over, setOver] = useState(null);
  const [room, setRoom] = useState(900);
  const box = useRef(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const measure = () => setRoom(el.clientWidth || 900);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const scored = folds.filter(f => f.scores);
  // only the scores some result has can be ticked
  const offered = PLOT_SCORES.filter(score => scored.some(f => score.pick(f.scores) !== null));
  const shown = offered.filter(score => ticked.includes(score.key));
  const toggle = key => setTicked(ticked.includes(key) ? ticked.filter(k => k !== key) : [...ticked, key]);
  const slot = scored.length ? Math.max(MIN_SLOT, Math.min(MAX_SLOT, Math.floor((room - LEFT - 8) / scored.length))) : MAX_SLOT;
  const bar = Math.max(4, Math.min(24, slot - 4));
  const width = LEFT + slot * scored.length + 8;
  const height = shown.length * (TITLE + STRIP + GAP) + LABELS;
  const pointed = over === null ? null : scored.findIndex(f => f.ord === over);
  const openAt = scored.findIndex(f => f.ord === openOrd);

  return (
    <div>
      <div className={styles.controls} data-plot-scores>
        <span>Show on the graph</span>
        {offered.map(score => (
          <label key={score.key} className={styles.checkboxField}>
            <input type="checkbox" checked={ticked.includes(score.key)} onChange={() => toggle(score.key)} /><span>{score.label}</span>
          </label>
        ))}
      </div>
      <div ref={box} style={{ position: 'relative' }}>
        {scored.length === 0 && <p className={styles.muted}>No finished result to plot yet.</p>}
        {scored.length > 0 && shown.length === 0 && <p className={styles.muted}>Tick a score to draw it.</p>}
        {scored.length > 0 && shown.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <svg width={width} height={height} role="group" aria-label="Scores of the results, best first" style={{ display: 'block', fontSize: 11 }}>
              {openAt >= 0 && <rect x={LEFT + openAt * slot} y="0" width={slot} height={height - LABELS} fill="var(--brand)" opacity="0.14" />}
              {pointed !== null && pointed >= 0 && <rect x={LEFT + pointed * slot} y="0" width={slot} height={height - LABELS} fill="var(--ink)" opacity="0.08" />}
              {shown.map((score, row) => {
                const top = row * (TITLE + STRIP + GAP) + TITLE;
                const base = top + STRIP;
                const max = Math.max(score.max, ...scored.map(f => score.pick(f.scores) || 0));
                return (
                  <g key={score.key} data-strip={score.key}>
                    <text x={LEFT} y={top - 6} fill="var(--ink)" fontWeight="600">{score.label}</text>
                    {[0, 0.5, 1].map(part => (
                      <g key={part}>
                        <line x1={LEFT} x2={width - 8} y1={base - part * STRIP} y2={base - part * STRIP} stroke="var(--line)" />
                        <text x={LEFT - 6} y={base - part * STRIP + 4} textAnchor="end" fill="var(--ink-muted)">{Number((max * part).toFixed(1))}</text>
                      </g>
                    ))}
                    {scored.map((f, i) => {
                      const value = score.pick(f.scores);
                      if (value === null) return null;
                      // a zero still shows as a sliver, so it is not read as missing
                      const tall = Math.max(1.5, (Math.max(0, value) / max) * STRIP);
                      return <path key={f.ord} d={barPath(LEFT + i * slot + (slot - bar) / 2, bar, base - tall, base)} fill="var(--brand)" />;
                    })}
                  </g>
                );
              })}
              {scored.map((f, i) => {
                const x = LEFT + i * slot + slot / 2;
                const y = height - LABELS + 6;
                return (
                  <g key={f.ord}>
                    {slot >= 12 && <text transform={`translate(${x},${y}) rotate(-60)`} textAnchor="end" fill="var(--ink-muted)">{pairName(f).slice(0, 14)}</text>}
                    <rect
                      x={LEFT + i * slot} y="0" width={slot} height={height} fill="transparent" style={{ cursor: 'pointer' }}
                      tabIndex="0" role="button" data-pair={f.ord}
                      aria-label={`${pairName(f)}: ${shown.map(s => `${s.label} ${formatScore(s.pick(f.scores), s.digits) || 'none'}`).join(', ')}. Open this result.`}
                      onClick={() => onOpen(f.ord)}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(f.ord); } }}
                      onMouseEnter={() => setOver(f.ord)} onMouseLeave={() => setOver(null)}
                      onFocus={() => setOver(f.ord)} onBlur={() => setOver(null)}
                    />
                  </g>
                );
              })}
            </svg>
          </div>
        )}
        {pointed !== null && pointed >= 0 && shown.length > 0 && (
          <div role="status" style={{ position: 'absolute', top: 0, right: 0, background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 4, padding: '6px 8px', fontSize: 12, color: 'var(--ink)', pointerEvents: 'none' }}>
            <strong>{`${pointed + 1}. ${pairName(scored[pointed])}`}</strong>
            {shown.map(score => <div key={score.key}>{`${score.label}: ${formatScore(score.pick(scored[pointed].scores), score.digits) || '-'}`}</div>)}
          </div>
        )}
      </div>
    </div>
  );
}

export default ResultsPlot;

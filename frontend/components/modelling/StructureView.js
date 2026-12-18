// A small turnable view of a model's backbone: a line through the residues of
// each chain, coloured by chain or by the model's confidence, inside a
// transparent surface of the same colours. Drag to turn it.
// It reads the model text it is given and nothing else.
import React, { useMemo, useRef, useState } from 'react';
import styles from '../../styles/ModelJob.module.css';
import { parseBackbone, project, band } from '../../utils/structureTrace';
import { usePageState } from '../../utils/pageState';

const SIZE = 420;
// the theme's colours only: chains cycle through these
const CHAIN_COLOURS = ['var(--brand)', 'var(--info)', 'var(--status-warn)', 'var(--status-ok)', 'var(--danger)', 'var(--ink-muted)'];
const BANDS = [
  { key: 'veryHigh', label: 'Very high (90 and over)', colour: 'var(--brand)' },
  { key: 'high', label: 'High (70 to 90)', colour: 'var(--info)' },
  { key: 'low', label: 'Low (50 to 70)', colour: 'var(--status-warn)' },
  { key: 'veryLow', label: 'Very low (under 50)', colour: 'var(--danger)' },
  { key: 'none', label: 'Not given', colour: 'var(--ink-muted)' }
];
const BAND_COLOUR = Object.fromEntries(BANDS.map(b => [b.key, b.colour]));
const GAP = 8; // Å between neighbouring residues beyond which the chain is broken
const START = { rx: -0.3, ry: 0.4 };
// The surface is drawn as the outline of discs around the alpha carbons, a little
// wider than a side chain reaches, so it is a soft shell, not a computed
// molecular surface. 35% opaque, so the trace shows through.
const SURFACE_REACH = 5.5; // angstrom
const SURFACE_OPACITY = 0.35;
const SURFACE_MAX_DISCS = 2500;

function StructureView({ text, rememberAs }) {
  const chains = useMemo(() => parseBackbone(text), [text]);
  const [colourBy, setColourBy] = usePageState(`${rememberAs}:colour`, 'chain', v => v === 'chain' || v === 'confidence');
  const [surface, setSurface] = usePageState(`${rememberAs}:surface`, true, v => typeof v === 'boolean');
  const [turn, setTurn] = useState(START);
  const drag = useRef(null);

  const drawn = useMemo(() => project(chains, turn.rx, turn.ry, SIZE, SURFACE_REACH), [chains, turn]);
  // the discs of the surface, far side first (the shell is one layer, so the order only sets which colour shows where they meet)
  const discs = useMemo(() => {
    if (!surface) return [];
    const total = drawn.reduce((n, c) => n + c.points.length, 0);
    const step = Math.max(1, Math.ceil(total / SURFACE_MAX_DISCS));
    const out = [];
    drawn.forEach((chain, ci) => {
      chain.points.forEach((p, i) => {
        if (i % step !== 0) return;
        out.push({ key: `${chain.id}-${i}`, x: p.x, y: p.y, z: p.z, r: p.r * Math.sqrt(step), colour: colourBy === 'chain' ? CHAIN_COLOURS[ci % CHAIN_COLOURS.length] : BAND_COLOUR[band(p.b)] });
      });
    });
    return out.sort((p, q) => p.z - q.z);
  }, [drawn, surface, colourBy]);
  const segments = useMemo(() => {
    const out = [];
    drawn.forEach((chain, ci) => {
      for (let i = 1; i < chain.points.length; i += 1) {
        const a = chain.points[i - 1];
        const b = chain.points[i];
        const original = chains[ci].points;
        const far = Math.hypot(original[i].x - original[i - 1].x, original[i].y - original[i - 1].y, original[i].z - original[i - 1].z) > GAP;
        if (far) continue;
        out.push({ key: `${chain.id}-${i}`, a, b, z: (a.z + b.z) / 2, colour: colourBy === 'chain' ? CHAIN_COLOURS[ci % CHAIN_COLOURS.length] : BAND_COLOUR[band(b.b)] });
      }
    });
    // the far side first, so the near side is drawn over it
    return out.sort((p, q) => p.z - q.z);
  }, [drawn, chains, colourBy]);

  if (chains.length === 0) return <p className="mff-muted">This model file has no backbone to draw.</p>;
  const onDown = e => { drag.current = { x: e.clientX, y: e.clientY, ...turn }; e.currentTarget.setPointerCapture(e.pointerId); };
  const onMove = e => {
    if (!drag.current) return;
    setTurn({ rx: drag.current.rx + (e.clientY - drag.current.y) * 0.01, ry: drag.current.ry + (e.clientX - drag.current.x) * 0.01 });
  };
  const onUp = () => { drag.current = null; };
  return (
    <div>
      <div className="mff-toolbar">
        <label>Colour by{' '}
          <select className="mff-input" value={colourBy} onChange={e => setColourBy(e.target.value)} aria-label="Colour the model by">
            <option value="chain">Chain</option>
            <option value="confidence">Confidence (pLDDT)</option>
          </select>
        </label>
        <label className="mff-check">
          <input type="checkbox" checked={surface} onChange={e => setSurface(e.target.checked)} />
          <span>Transparent surface</span>
        </label>
        <button type="button" className="mff-btn" onClick={() => setTurn(START)}>Reset the view</button>
      </div>
      <svg className={styles.view} width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label="Backbone of the model; drag to turn it"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {discs.length > 0 && (
          <g opacity={SURFACE_OPACITY} data-surface>
            {discs.map(d => <circle key={d.key} cx={d.x} cy={d.y} r={d.r} style={{ fill: d.colour }} />)}
          </g>
        )}
        {segments.map(s => <line key={s.key} x1={s.a.x} y1={s.a.y} x2={s.b.x} y2={s.b.y} strokeWidth="2" strokeLinecap="round" style={{ stroke: s.colour }} />)}
      </svg>
      <div className={styles.legend}>
        {colourBy === 'chain'
          ? chains.map((c, i) => <span key={c.id}><span className={styles.swatch} style={{ background: CHAIN_COLOURS[i % CHAIN_COLOURS.length] }} />{`Chain ${c.id} (${c.points.length} residues)`}</span>)
          : BANDS.map(b => <span key={b.key}><span className={styles.swatch} style={{ background: b.colour }} />{b.label}</span>)}
      </div>
    </div>
  );
}

export default StructureView;

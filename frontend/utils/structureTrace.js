// The backbone of a model file for the small structure view: one point per
// residue (the alpha carbon of a protein residue, C1' of a nucleotide), chain by
// chain, with the model's own confidence (the B-factor column, which the
// structure predictors fill with the per-residue pLDDT). mmCIF and PDB text.
const MAX_POINTS = 30000;
const BACKBONE = new Set(['CA', "C1'", 'C1*']);

const tokens = line => (line.match(/'[^']*'|"[^"]*"|\S+/g) || []).map(t => ((t[0] === "'" || t[0] === '"') && t.length > 1 ? t.slice(1, -1) : t));

function fromCif(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line, i) => line.startsWith('_atom_site.') && lines[i - 1] && lines[i - 1].trim() === 'loop_');
  if (start < 0) return [];
  const names = [];
  let at = start;
  while (at < lines.length && lines[at].startsWith('_atom_site.')) { names.push(lines[at].trim().slice('_atom_site.'.length)); at += 1; }
  const col = name => names.indexOf(name);
  const atomCol = col('label_atom_id') >= 0 ? col('label_atom_id') : col('auth_atom_id');
  const chainCol = col('label_asym_id') >= 0 ? col('label_asym_id') : col('auth_asym_id');
  const xyz = [col('Cartn_x'), col('Cartn_y'), col('Cartn_z')];
  const bCol = col('B_iso_or_equiv');
  const modelCol = col('pdbx_PDB_model_num');
  if (atomCol < 0 || chainCol < 0 || xyz.some(c => c < 0)) return [];
  const chains = new Map();
  let first = null;
  let count = 0;
  for (; at < lines.length; at += 1) {
    const line = lines[at];
    if (line.startsWith('#') || line.startsWith('loop_') || line.startsWith('_')) break;
    if (!line.trim()) continue;
    const t = tokens(line);
    if (t.length < names.length) continue;
    if (!BACKBONE.has(t[atomCol])) continue;
    if (modelCol >= 0) {
      if (first === null) first = t[modelCol];
      if (t[modelCol] !== first) break;
    }
    const point = { x: Number(t[xyz[0]]), y: Number(t[xyz[1]]), z: Number(t[xyz[2]]), b: bCol >= 0 ? Number(t[bCol]) : null };
    if (![point.x, point.y, point.z].every(Number.isFinite)) continue;
    if (!chains.has(t[chainCol])) chains.set(t[chainCol], []);
    chains.get(t[chainCol]).push(point);
    count += 1;
    if (count >= MAX_POINTS) break;
  }
  return [...chains].map(([id, points]) => ({ id, points }));
}

function fromPdb(text) {
  const chains = new Map();
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('ENDMDL')) break;
    if (!line.startsWith('ATOM')) continue;
    if (!BACKBONE.has(line.slice(12, 16).trim())) continue;
    const point = { x: Number(line.slice(30, 38)), y: Number(line.slice(38, 46)), z: Number(line.slice(46, 54)), b: Number(line.slice(60, 66)) };
    if (![point.x, point.y, point.z].every(Number.isFinite)) continue;
    const id = line.slice(21, 22).trim() || 'A';
    if (!chains.has(id)) chains.set(id, []);
    chains.get(id).push({ ...point, b: Number.isFinite(point.b) ? point.b : null });
    count += 1;
    if (count >= MAX_POINTS) break;
  }
  return [...chains].map(([id, points]) => ({ id, points }));
}

export function parseBackbone(text) {
  const cif = text.includes('_atom_site.') ? fromCif(text) : [];
  return cif.length > 0 ? cif : fromPdb(text);
}

// The confidence bands of the usual pLDDT colouring.
export function band(b) {
  if (b === null || b === undefined || !Number.isFinite(b)) return 'none';
  if (b >= 90) return 'veryHigh';
  if (b >= 70) return 'high';
  if (b >= 50) return 'low';
  return 'veryLow';
}

// Turns the points by `rx` (about the horizontal axis) and `ry` (about the vertical one), centred, scaled into a box of `size`.
// `reachA`: a distance in angstrom that each point also gets in pixels (`r`), for drawing the surface around the residues.
export function project(chains, rx, ry, size, reachA = 0) {
  const all = chains.flatMap(c => c.points);
  if (all.length === 0) return [];
  const mean = k => all.reduce((n, p) => n + p[k], 0) / all.length;
  const cx = mean('x'); const cy = mean('y'); const cz = mean('z');
  const cosX = Math.cos(rx); const sinX = Math.sin(rx); const cosY = Math.cos(ry); const sinY = Math.sin(ry);
  const turned = chains.map(c => ({
    id: c.id,
    points: c.points.map(p => {
      const x0 = p.x - cx; const y0 = p.y - cy; const z0 = p.z - cz;
      const x1 = x0 * cosY + z0 * sinY;
      const z1 = -x0 * sinY + z0 * cosY;
      const y2 = y0 * cosX - z1 * sinX;
      const z2 = y0 * sinX + z1 * cosX;
      return { x: x1, y: y2, z: z2, b: p.b };
    })
  }));
  const reach = Math.max(1, ...turned.flatMap(c => c.points.map(p => Math.hypot(p.x, p.y))));
  const scale = (size / 2 - 12) / reach;
  return turned.map(c => ({ id: c.id, points: c.points.map(p => ({ x: size / 2 + p.x * scale, y: size / 2 - p.y * scale, z: p.z, b: p.b, r: reachA * scale })) }));
}

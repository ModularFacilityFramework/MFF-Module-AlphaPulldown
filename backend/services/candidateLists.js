// Saved candidate lists belong to the Science project, not to one bait: a list
// made on any bait of the project can be picked for every other bait that has
// the same genome. target_id keeps the bait it was made on (what the list was
// worked out against); science_project_id says whose project it is.
//
// Lists saved before this belonged to their bait alone. They are taken into
// their project (adopt) and lists that say the same thing are merged into one
// (plan/merge): the same proteome copy, the same proteins, the same extra
// proteins outside the genome. Screens that used a merged-away list are pointed
// at the one kept; what a screen recorded about its list stays as recorded.
const crypto = require('crypto');

const NAME_MAX = 100;

function parsed(text, fallback) {
  try {
    const value = JSON.parse(text);
    return value === null || value === undefined ? fallback : value;
  } catch (err) {
    return fallback;
  }
}

const stable = value => JSON.stringify(value);

// What a list says, whoever saved it and whatever it is called: a short digest.
function contentKey(row) {
  const result = parsed(row.result_json, {});
  const definition = parsed(row.definition_json, {});
  const proteome = result.proteome && result.proteome.sha256 ? result.proteome.sha256 : `${row.upid}/${row.release_name}/${row.subset}`;
  const accessions = (Array.isArray(result.rows) ? result.rows : []).map(r => String((r && r.accession) || '')).sort();
  const outside = (Array.isArray(definition.outside) ? definition.outside : []).map(stable).sort();
  return crypto.createHash('sha256').update(stable([proteome, accessions, outside])).digest('hex');
}

function fitName(name, suffix) {
  const text = String(name || '').trim();
  const room = Math.max(1, NAME_MAX - suffix.length);
  return `${text.length > room ? text.slice(0, room).trim() : text}${suffix}`;
}

// rows: the lists of one project (id, target_id, name, ...), baitNames: Map of
// target id -> name. Returns { merge: [{ from, into }], rename: [{ id, name }] }.
// The oldest list of each set of identical ones is kept; a kept list whose name
// is already taken in the project gets the name of its bait added.
function plan(rows, baitNames = new Map()) {
  const sorted = rows.slice().sort((a, b) => Number(a.id) - Number(b.id));
  const kept = new Map();
  const merge = [];
  for (const row of sorted) {
    const key = contentKey(row);
    if (kept.has(key)) merge.push({ from: Number(row.id), into: Number(kept.get(key).id) });
    else kept.set(key, row);
  }
  const taken = new Set();
  const rename = [];
  for (const row of kept.values()) {
    const lower = name => String(name).trim().toLowerCase();
    let name = String(row.name).trim();
    if (taken.has(lower(name))) {
      const bait = baitNames.get(Number(row.target_id));
      name = fitName(name, bait ? ` (${bait})` : ` (${row.id})`);
      if (taken.has(lower(name))) name = fitName(String(row.name).trim(), ` (${row.id})`);
    }
    taken.add(lower(name));
    if (name !== row.name) rename.push({ id: Number(row.id), name });
  }
  return { merge, rename };
}

// Puts the lists of baits of this Science project into it, then merges the
// identical ones. Safe to repeat. Returns { adopted, merged, renamed }.
async function ensureProject(conn, scienceProjectId) {
  const sid = Number(scienceProjectId);
  const out = { adopted: 0, merged: 0, renamed: 0 };
  if (!sid) return out;
  const adopted = await conn.query(
    `UPDATE alphapulldown_candidate_lists l
       JOIN alphapulldown_targets t ON t.id = l.target_id
       JOIN alphapulldown_projects p ON p.id = t.project_id
     SET l.science_project_id = p.science_project_id
     WHERE l.science_project_id IS NULL AND p.science_project_id = ?`,
    [sid]
  );
  out.adopted = Number(adopted.affectedRows || 0);
  if (out.adopted === 0) return out;
  const rows = await conn.query('SELECT id, target_id, name, upid, release_name, subset, definition_json, result_json FROM alphapulldown_candidate_lists WHERE science_project_id = ?', [sid]);
  const baits = await conn.query(
    `SELECT t.id, t.name FROM alphapulldown_targets t JOIN alphapulldown_projects p ON p.id = t.project_id WHERE p.science_project_id = ?`,
    [sid]
  );
  const { merge, rename } = plan(rows, new Map(baits.map(b => [Number(b.id), b.name])));
  for (const m of merge) {
    await conn.query('UPDATE alphapulldown_screens SET list_id = ? WHERE list_id = ?', [m.into, m.from]);
    await conn.query('DELETE FROM alphapulldown_candidate_lists WHERE id = ?', [m.from]);
  }
  // the kept lists first took the names of those merged away, so rename after
  for (const r of rename) await conn.query('UPDATE alphapulldown_candidate_lists SET name = ? WHERE id = ?', [r.name, r.id]);
  out.merged = merge.length;
  out.renamed = rename.length;
  return out;
}

// Every project that has a list not yet adopted: at start-up, and again later
// when old projects are moved into Science.
async function ensureAll(pool) {
  const conn = await pool.getConnection();
  const total = { adopted: 0, merged: 0, renamed: 0 };
  try {
    const projects = await conn.query(
      `SELECT DISTINCT p.science_project_id AS id
         FROM alphapulldown_candidate_lists l
         JOIN alphapulldown_targets t ON t.id = l.target_id
         JOIN alphapulldown_projects p ON p.id = t.project_id
        WHERE l.science_project_id IS NULL AND p.science_project_id IS NOT NULL`
    );
    for (const project of projects) {
      const done = await ensureProject(conn, project.id);
      total.adopted += done.adopted;
      total.merged += done.merged;
      total.renamed += done.renamed;
    }
  } finally {
    conn.release();
  }
  return total;
}

// The lists a bait may use: those of its Science project (or, for a bait with
// no project, its own) made for its genome. { where, params } to put after
// "FROM alphapulldown_candidate_lists" (the table is named l).
function visible(bait) {
  const sid = Number(bait.link && bait.link.science_project_id) || 0;
  const upid = bait.row.genome_upid;
  if (sid) return { where: 'WHERE (l.science_project_id = ? OR l.target_id = ?) AND l.upid = ?', params: [sid, bait.row.id, upid] };
  return { where: 'WHERE l.target_id = ? AND l.upid = ?', params: [bait.row.id, upid] };
}

module.exports = { NAME_MAX, contentKey, plan, ensureProject, ensureAll, visible };

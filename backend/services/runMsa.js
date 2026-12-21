// The record of which MSA method and which set a run used, for every kind of
// run (an MSA tab run, a precompute, a Screen run, a Model run). Kept in its
// own table so the older run tables stay as they are.
const KINDS = ['msa-run', 'precompute', 'screen', 'model'];

async function record(conn, kind, runId, { method, store = '', extra = null }) {
  if (!KINDS.includes(kind)) throw new Error(`Unknown run kind ${kind}`);
  await conn.query(
    `INSERT INTO alphapulldown_run_msa (run_kind, run_id, method, store_key, extra_json) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE method = VALUES(method), store_key = VALUES(store_key), extra_json = VALUES(extra_json)`,
    [kind, runId, method, store, extra ? JSON.stringify(extra) : null]
  );
}

// { method, store } of one run; runs from before there were methods are jackhmmer.
async function of(conn, kind, runId) {
  const rows = await conn.query('SELECT method, store_key FROM alphapulldown_run_msa WHERE run_kind = ? AND run_id = ?', [kind, runId]);
  return rows[0] ? { method: rows[0].method, store: rows[0].store_key || '' } : { method: 'jackhmmer', store: '', before: true };
}

// record(), with the store of that method the library has now (runs that read the shared store)
async function recordWithStore(conn, kind, runId, method, libraryDir) {
  const stores = libraryDir ? await require('./msaMethods').storesOf(libraryDir).catch(() => ({})) : {};
  await record(conn, kind, runId, { method, store: stores[method] || '' });
}

module.exports = { KINDS, record, recordWithStore, of };

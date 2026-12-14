// Times that Slurm gave in seconds were once stored as if they were
// milliseconds, so they landed in January 1970. Each such time is put right
// (its seconds read as milliseconds again). Safe to run at every start: a time
// that is already right is never touched.
const COLUMNS = [
  ['alphapulldown_screen_batches', ['started_at', 'ended_at']],
  ['alphapulldown_msa_runs', ['started_at', 'ended_at']],
  ['alphapulldown_cofold_items', ['slurm_submitted_at', 'started_at', 'ended_at']],
  ['alphapulldown_model_jobs', ['started_at', 'ended_at']]
];
// seconds since 1970 read as milliseconds are always before March 1970
const WRONG_BEFORE = new Date('1970-03-01T00:00:00Z');

function corrected(date) {
  const ms = new Date(date).getTime();
  return ms > 0 && ms < WRONG_BEFORE.getTime() ? new Date(ms * 1000) : null;
}

async function repair(pool) {
  const conn = await pool.getConnection();
  let fixed = 0;
  try {
    for (const [table, columns] of COLUMNS) {
      for (const column of columns) {
        const rows = await conn.query(`SELECT id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL AND ${column} < ?`, [WRONG_BEFORE]);
        for (const row of rows) {
          const right = corrected(row.value);
          if (!right) continue;
          await conn.query(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, [right, row.id]);
          fixed += 1;
        }
      }
    }
  } finally {
    conn.release();
  }
  return fixed;
}

module.exports = { repair, corrected };

// The module's database pool, handed to the routes so that a request never
// holds a connection while it waits for something else (the Slurm module,
// UniProt, the disk). A "connection" taken from it borrows a real one only
// for each statement and gives it back at once; a transaction keeps one real
// connection from begin to commit or rollback. Without this every request held
// one of the few connections for as long as it took, and a slow Slurm answer
// could leave nothing for the rest ("pool timeout").
function lazyConnection(pool) {
  let held = null;
  const giveBack = () => {
    if (held) {
      const conn = held;
      held = null;
      conn.release();
    }
  };
  return {
    query: (sql, values) => (held ? held.query(sql, values) : pool.query(sql, values)),
    batch: (sql, values) => (held ? held.batch(sql, values) : pool.batch(sql, values)),
    async beginTransaction() {
      if (held) throw new Error('A transaction is already open on this connection');
      held = await pool.getConnection();
      try {
        await held.beginTransaction();
      } catch (err) {
        giveBack();
        throw err;
      }
    },
    async commit() {
      if (!held) return;
      try {
        await held.commit();
      } finally {
        giveBack();
      }
    },
    async rollback() {
      if (!held) return;
      try {
        await held.rollback();
      } finally {
        giveBack();
      }
    },
    release: giveBack
  };
}

function lazyPool(pool) {
  return new Proxy(pool, {
    get(target, key) {
      if (key === 'getConnection') return async () => lazyConnection(target);
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}

module.exports = { lazyPool, lazyConnection };

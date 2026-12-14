const test = require('node:test');
const assert = require('node:assert');
const { lazyPool } = require('./lazyPool');

// a pool of `size` connections that makes others wait for a free one, and counts those in use
function fakePool(size) {
  const state = { inUse: 0, peak: 0, log: [] };
  const waiting = [];
  const take = async () => {
    if (state.inUse >= size) await new Promise(resolve => waiting.push(resolve));
    state.inUse += 1;
    state.peak = Math.max(state.peak, state.inUse);
  };
  const give = () => { state.inUse -= 1; const next = waiting.shift(); if (next) next(); };
  const pool = {
    state,
    async query(sql) { await take(); try { await new Promise(r => setImmediate(r)); state.log.push(['pool', sql]); return [sql]; } finally { give(); } },
    async batch(sql) { await take(); give(); return [sql]; },
    async getConnection() {
      await take();
      return {
        query: async sql => { state.log.push(['held', sql]); return [sql]; },
        beginTransaction: async () => state.log.push(['held', 'begin']),
        commit: async () => state.log.push(['held', 'commit']),
        rollback: async () => state.log.push(['held', 'rollback']),
        release: () => give()
      };
    }
  };
  return pool;
}

test('a request waiting on something slow holds no database connection', async () => {
  const raw = fakePool(2);
  const pool = lazyPool(raw);
  // ten requests, each one asks, then waits a while for another service, then asks again
  const request = async () => {
    const conn = await pool.getConnection();
    try {
      await conn.query('SELECT 1');
      await new Promise(r => setTimeout(r, 20));
      await conn.query('SELECT 2');
    } finally {
      conn.release();
    }
  };
  await Promise.all(Array.from({ length: 10 }, request));
  assert.strictEqual(raw.state.inUse, 0);
  assert.ok(raw.state.peak <= 2);
});

test('a transaction keeps one connection from begin to commit, then gives it back', async () => {
  const raw = fakePool(2);
  const conn = await lazyPool(raw).getConnection();
  await conn.beginTransaction();
  await conn.query('INSERT');
  assert.strictEqual(raw.state.inUse, 1);
  await conn.commit();
  assert.strictEqual(raw.state.inUse, 0);
  assert.deepStrictEqual(raw.state.log.map(l => l.join(':')), ['held:begin', 'held:INSERT', 'held:commit']);
  await conn.beginTransaction();
  await conn.rollback();
  assert.strictEqual(raw.state.inUse, 0);
  conn.release();
  assert.strictEqual(raw.state.inUse, 0);
});

test('a connection released inside an open transaction is still given back', async () => {
  const raw = fakePool(1);
  const conn = await lazyPool(raw).getConnection();
  await conn.beginTransaction();
  conn.release();
  assert.strictEqual(raw.state.inUse, 0);
});

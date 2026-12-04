// The bounds on what one request may ask of the backend.
const test = require('node:test');
const assert = require('node:assert');
const uniprot = require('./uniprotClient');
const rules = require('./targetRules');
const paths = require('./libraryPaths');
const { sanitizeName, describeHeader } = require('./fastaTools');
const { readModel, MAX_MODEL_CHAINS, MAX_MODEL_RESIDUES } = require('./modelReader');
const { compareSequences } = require('./sequenceMatch');
const { createDownloads, failureWords, LIMITS } = require('./libraryDownloads');
const { sendFailure, httpError } = require('./httpError');

const quick = fn => {
  const started = Date.now();
  fn();
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
};

// `length` residues that repeat nowhere in a way that matters.
function random(length, seed) {
  let x = seed;
  let out = '';
  for (let i = 0; i < length; i += 1) {
    x = (x * 48271) % 2147483647;
    out += 'ACDEFGHIKLMNPQRSTVWY'[x % 20];
  }
  return out;
}

test('a very long name or header is cut before it is cleaned', () => {
  const awkward = `a${'.-'.repeat(2000000)}b`;
  quick(() => assert.ok(sanitizeName(awkward).length <= 100));
  quick(() => describeHeader(`sp|P12345|X ${' '.repeat(2000000)}x`));
  assert.strictEqual(sanitizeName('  my chain  '), 'my_chain');
});

const cif = (chains, length) => [
  'data_x', 'loop_', '_entity_poly.entity_id', '_entity_poly.type', '_entity_poly.pdbx_seq_one_letter_code_can',
  `1 'polypeptide(L)' ${'A'.repeat(length)}`,
  'loop_', '_struct_asym.id', '_struct_asym.entity_id',
  ...Array.from({ length: chains }, (_, i) => `C${i} 1`), ''
].join('\n');

test('a model with too many chains or residues is refused', async () => {
  assert.strictEqual((await readModel(cif(3, 20))).chains.length, 3);
  await assert.rejects(readModel(cif(MAX_MODEL_CHAINS + 1, 20)), /protein chains/);
  await assert.rejects(readModel(cif(20, Math.ceil(MAX_MODEL_RESIDUES / 19))), /protein residues/);
});

test('a PDB chain with very many residue lines is read in reasonable time', async () => {
  const line = i => `ATOM  ${String(i % 99999).padStart(5)}  CA  ALA A${String(i % 9999).padStart(4)}${String.fromCharCode(65 + Math.floor(i / 9999))}`;
  const text = Array.from({ length: 200000 }, (_, i) => line(i)).join('\n');
  const started = Date.now();
  const model = await readModel(text);
  assert.strictEqual(model.chains.length, 1);
  assert.ok(Date.now() - started < 5000);
});

test('mapping a model aligns only where no stretch matches, within a budget', () => {
  assert.strictEqual(compareSequences('ACDEFGHIKL', 'ACDEFGHIKV', { align: false }).status, 'different');
  assert.strictEqual(compareSequences('ACDEFGHIKL', 'MACDEFGHIKLM', { align: false }).status, 'contained');
  const bait = Array.from({ length: 5 }, (_, i) => ({ label: `c${i}`, sequence: random(5000, i + 1) }));
  const model = Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, sequence: random(4000, i + 100) }));
  const started = Date.now();
  const first = rules.mapModelToChains(bait, model);
  assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
  assert.ok(first.every(m => m.status === 'none'));
  quick(() => assert.deepStrictEqual(rules.mapModelToChains(bait, model), first));
});

test('the chains checked at once stay within the totals', () => {
  const chain = (n, letter) => ({ origin: 'sequence', sequence: letter.repeat(n) });
  const big = [chain(20000, 'A'), chain(20000, 'C'), chain(20000, 'D'), chain(20000, 'A'), chain(20001, 'E'), chain(100, 'F')];
  assert.deepStrictEqual(rules.withinLimits(big), [big[0], big[1], big[3], big[5]]);
  const saved = rules.normalizeChains([chain(20000, 'A'), chain(20000, 'C'), chain(20000, 'D')]);
  assert.ok(saved.errors.some(e => /residues together/.test(e)));
  assert.deepStrictEqual(rules.normalizeChains(Array.from({ length: 5 }, () => chain(20000, 'A'))).errors, []);
});

test('only so many downloads run at once, and so many a day for one person', async t => {
  const info = uniprot.proteomeInfo;
  let release;
  const gate = new Promise((resolve, reject) => { release = () => reject(new Error('stopped')); });
  gate.catch(() => {});
  uniprot.proteomeInfo = () => gate;
  t.after(() => { uniprot.proteomeInfo = info; });
  let today = 0;
  let id = 0;
  const pool = {
    getConnection: async () => ({
      query: async sql => {
        if (/^INSERT/.test(sql)) return { insertId: ++id };
        if (/^SELECT COUNT/.test(sql)) return [{ n: today }];
        return [];
      },
      release: () => {}
    })
  };
  const downloads = createDownloads({ pool, library: {}, libraryDir: () => '/nowhere' });
  const upid = n => `UP${String(n).padStart(9, '0')}`;
  const running = [];
  today = LIMITS.perUserPerDay;
  await assert.rejects(downloads.start({ upid: upid(1), userId: 1 }), { status: 429 });
  today = 0;
  for (let n = 0; n < LIMITS.runningPerUser; n += 1) running.push(await downloads.start({ upid: upid(n + 1), userId: 1 }));
  await assert.rejects(downloads.start({ upid: upid(20), userId: 1 }), { status: 429, message: /You already have/ });
  for (let n = running.length; n < LIMITS.running; n += 1) running.push(await downloads.start({ upid: upid(n + 1), userId: 10 + n }));
  await assert.rejects(downloads.start({ upid: upid(21), userId: 99 }), { status: 429, message: /already running/ });
  release();
  await Promise.all(running.map(d => downloads.wait(d.id)));
});

test('a failure shown to everyone carries no server path or statement', () => {
  assert.strictEqual(failureWords(Object.assign(new Error("EACCES: open '/a/b'"), { code: 'EACCES', syscall: 'open', path: '/a/b' })), 'The library folder could not be read or written (EACCES).');
  assert.strictEqual(failureWords(Object.assign(new Error('SELECT ...'), { sqlState: '42000' })), 'The database did not take the record.');
  assert.strictEqual(failureWords(new Error('UniProt answered 500')), 'UniProt answered 500');
});

test('an unexpected failure sends only the words of the route', t => {
  const logged = t.mock.method(console, 'error', () => {});
  const reply = () => {
    const res = { status: code => { res.code = code; return res; }, json: body => { res.body = body; return res; } };
    return res;
  };
  const failed = sendFailure(reply(), 'Failed to read', new Error('connect /run/secret.sock'));
  assert.deepStrictEqual([failed.code, failed.body], [500, { error: 'Failed to read' }]);
  assert.strictEqual(logged.mock.callCount(), 1);
  assert.strictEqual(sendFailure(reply(), 'x', httpError(404, 'Not found')).body.error, 'Not found');
});

test('another software environment is another feature set; the default keeps its name', () => {
  const config = { format: 'f', maxTemplateDate: '2050-01-01', dataDir: '/path/to/db' };
  const plain = paths.configHash(config);
  assert.strictEqual(paths.configHash({ ...config, envName: paths.DEFAULT_ENV_NAME }), plain);
  assert.notStrictEqual(paths.configHash({ ...config, envName: 'other' }), plain);
});

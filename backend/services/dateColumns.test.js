// User's order (09/12/2026): dates must sort as dates in every table. Core's
// sorter is right; what this checks is what this module hands it. Every table
// column that shows a date is declared { value: <raw date>, type: 'date' } (never
// the formatted text, never a bare text column), and lists made on the server
// are in real date order. There is no browser here, so the column declarations
// are read out of the component sources and their accessors are run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const { newestFirst } = require('./newestFirst');

const frontend = path.join(__dirname, '../../frontend');
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const sources = walk(path.join(frontend, 'components')).filter(f => f.endsWith('.js'));

// The dates the order gave: two on the same day, a year apart from the rest.
const ORDERED = ['2025-12-31T09:00:00.000Z', '2026-11-10T09:00:00.000Z', '2026-12-05T09:00:00.000Z', '2026-12-09T09:00:00.000Z', '2026-12-09T14:59:00.000Z'];
// every way a raw date reaches a column: a Date, the ISO text, milliseconds
const FORMS = [v => new Date(v), v => v, v => Date.parse(v)];

function walkNodes(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    const child = node[key];
    if (Array.isArray(child)) child.forEach(c => walkNodes(c, visit));
    else if (child && typeof child.type === 'string') walkNodes(child, visit);
  }
}

// Every column declared in a useSortedRows(rows, { ... }) call: { file, call, key, spec (source text), date }
function columnsOf(file) {
  const text = fs.readFileSync(file, 'utf8');
  const ast = parser.parse(text, { sourceType: 'module', plugins: ['jsx'] });
  const found = [];
  walkNodes(ast, node => {
    if (node.type !== 'CallExpression' || node.callee.name !== 'useSortedRows' || !node.arguments[1] || node.arguments[1].type !== 'ObjectExpression') return;
    for (const prop of node.arguments[1].properties) {
      const key = prop.key.name || prop.key.value;
      const typeProp = prop.value.type === 'ObjectExpression' ? prop.value.properties.find(p => p.key.name === 'type') : null;
      const valueProp = prop.value.type === 'ObjectExpression' ? prop.value.properties.find(p => p.key.name === 'value') : null;
      found.push({
        file: path.relative(frontend, file),
        key,
        date: !!typeProp && typeProp.value.value === 'date',
        accessor: text.slice((valueProp ? valueProp.value : prop.value).start, (valueProp ? valueProp.value : prop.value).end),
        formatted: /format(Date|DateTime)?\(/.test(text.slice(prop.start, prop.end))
      });
    }
  });
  return found;
}

const all = sources.flatMap(columnsOf);
const dateColumns = all.filter(c => c.date);

test('the date columns of this module are the ones expected, so a new one cannot slip in unchecked', () => {
  assert.deepStrictEqual(dateColumns.map(c => `${c.file}#${c.key}`).sort(), [
    'components/FeatureSets.js#cutoff',
    'components/FeatureSets.js#made',
    'components/GeneticDatabasesTab.js#dataDate',
    'components/GeneticDatabasesTab.js#ended',
    'components/GeneticDatabasesTab.js#started',
    'components/GeneticDatabasesTab.js#updatedAt',
    'components/PrecomputeSummary.js#ends',
    'components/PrecomputeSummary.js#started',
    'components/ProjectRuns.js#created',
    'components/candidates/SavedLists.js#saved',
    'components/features/FeatureDetail.js#end',
    'components/features/FeatureDetail.js#since',
    'components/features/FeatureDetail.js#start'
  ]);
});

test('no table shows a date in a column that is not declared as a date', () => {
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    const shows = /<td[^>]*>\{[^}]*format(Date|DateTime)\(/.test(text);
    if (shows) assert.ok(columnsOf(file).some(c => c.date), `${path.relative(frontend, file)} shows a date in a table without a date column`);
  }
});

test('every date column hands core the raw date and the date type: date order, ascending and descending', () => {
  for (const column of dateColumns) {
    assert.ok(!column.formatted, `${column.file}#${column.key} sorts the formatted text`);
    // the accessor sees a row whose every field is the raw date; what it returns must be that date untouched
    // eslint-disable-next-line no-new-func
    const accessor = new Function(`return (${column.accessor});`)();
    FORMS.forEach(form => {
      const rows = [...ORDERED].reverse().map(iso => {
        const raw = form(iso);
        const row = new Proxy({}, { get: () => raw });
        return { raw, got: accessor(row), iso };
      });
      rows.forEach(r => assert.strictEqual(r.got, r.raw, `${column.file}#${column.key} changes the date before sorting`));
      // what core's date sort does: by the instant
      const ascending = rows.slice().sort((a, b) => new Date(a.got) - new Date(b.got)).map(r => r.iso);
      assert.deepStrictEqual(ascending, ORDERED, `${column.file}#${column.key} ascending`);
      assert.deepStrictEqual(rows.slice().sort((a, b) => new Date(b.got) - new Date(a.got)).map(r => r.iso), [...ORDERED].reverse(), `${column.file}#${column.key} descending`);
    });
  }
});

test('lists made on the server put merged rows in real date order, newest first', () => {
  const rows = [
    { id: 1, kind: 'feature', createdAt: new Date('2026-11-10T09:00:00Z') },
    { id: 2, kind: 'cofold', createdAt: '2026-12-09 14:59:00' },
    { id: 3, kind: 'feature', createdAt: '2025-12-31T09:00:00Z' },
    { id: 4, kind: 'cofold', createdAt: Date.parse('2026-12-05T09:00:00Z') },
    { id: 5, kind: 'feature', createdAt: new Date('2026-12-09T09:00:00Z') },
    { id: 6, kind: 'feature', createdAt: null }
  ];
  // the 14:59 row is in the server's local time zone when written without one: compare on the same footing
  const sorted = newestFirst(rows.map(r => (r.id === 2 ? { ...r, createdAt: new Date('2026-12-09T14:59:00Z') } : r)));
  assert.deepStrictEqual(sorted.map(r => r.id), [2, 5, 4, 1, 3, 6]);
  // grouped by kind in, by date out
  assert.deepStrictEqual(newestFirst(rows.filter(r => r.createdAt).map(r => (r.id === 2 ? { ...r, createdAt: '2026-12-09T14:59:00Z' } : r))).map(r => r.kind), ['cofold', 'feature', 'cofold', 'feature', 'feature']);
  // two in the same second: the later one made first
  assert.deepStrictEqual(newestFirst([{ id: 7, createdAt: '2026-12-09T09:00:00Z' }, { id: 8, createdAt: '2026-12-09T09:00:00Z' }]).map(r => r.id), [8, 7]);
});

test('every "newest first" query on the server orders by the date column, not the id alone', () => {
  const backend = path.join(__dirname, '..');
  const files = walk(backend).filter(f => f.endsWith('.js') && !f.endsWith('.test.js'));
  const queries = files.flatMap(f => (fs.readFileSync(f, 'utf8').match(/ORDER BY[^`'"]*DESC[^`'"]*/g) || []).map(q => `${path.relative(backend, f)}: ${q}`));
  const idOnly = queries.filter(q => /ORDER BY\s+(\w+\.)?id DESC/.test(q));
  // what remains with id alone is a sequence, not a date list (the results of one job's own timings and the like)
  assert.deepStrictEqual(idOnly, []);
});

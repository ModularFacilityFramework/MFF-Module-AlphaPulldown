const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const server = require('./dates');
const fakeCore = require('./testdata/fakeCore');

// The screen's helper is an ES module with no imports: load its source as it
// is, without the export keywords.
function screenDates() {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/utils/dates.js'), 'utf8').replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  return new Function(`${source}\nreturn { setCoreDates, formatDate, formatDateTime };`)();
}

const CASES = [
  ['2026-11-04', '04/11/2026'],
  ['2050-01-01', '01/01/2050'],
  ['04-November-2026', '04/11/2026'],
  ['5-June-2025', '05/06/2025'],
  [new Date(2026, 10, 30, 9, 5), '30/11/2026'],
  ['2026-11-30T09:05:00', '30/11/2026'],
  ['2026-11-30 09:05:00', '30/11/2026'],
  [new Date(2026, 0, 2).getTime(), '02/01/2026'],
  // not dates: release names, versions, a word that is not a month
  ['2026_04', '2026_04'],
  ['v4', 'v4'],
  ['4', '4'],
  ['04-Brumaire-2026', '04-Brumaire-2026'],
  ['', ''],
  [null, ''],
  [undefined, '']
];

test('dates read day month year, on the server and on screen alike', () => {
  const screen = screenDates();
  screen.setCoreDates(fakeCore.dates);
  for (const [value, shown] of CASES) {
    assert.strictEqual(server.formatDate(value), shown, `server: ${String(value)}`);
    assert.strictEqual(screen.formatDate(value), shown, `screen: ${String(value)}`);
  }
});

test('a time is shown as dd/MM/yyyy HH:mm, and a day alone gets no made-up time', () => {
  const screen = screenDates();
  screen.setCoreDates(fakeCore.dates);
  const { formatDateTime } = screen;
  assert.strictEqual(formatDateTime(new Date(2026, 10, 3, 7, 4, 59)), '03/11/2026 07:04');
  assert.strictEqual(formatDateTime(new Date(2026, 10, 3, 23, 0).toISOString()), '03/11/2026 23:00');
  assert.strictEqual(formatDateTime('2026-11-03'), '03/11/2026');
  assert.strictEqual(formatDateTime(null), '');
});

// Core's formatter as mff-core describes it: '' for whatever is not a date.
function fakeCoreDates(seen) {
  const answer = (name, value) => {
    seen.push([name, value]);
    return (/^\d{4}-\d{2}-\d{2}/.test(String(value)) || /^\d{1,2}-[A-Za-z]+-\d{4}$/.test(String(value))) && !String(value).startsWith('2026-13') ? `core:${name}:${value}` : '';
  };
  return {
    formatDate: value => answer('date', value),
    formatDateTime: value => answer('time', value),
    toIsoDate: () => '2031-02-03'
  };
}

test('core\'s formatter is the one used', () => {
  const screen = screenDates();
  const seen = [];
  screen.setCoreDates(fakeCoreDates(seen));
  server.setCoreDates(fakeCoreDates(seen));
  try {
    assert.strictEqual(screen.formatDate('2026-11-04'), 'core:date:2026-11-04');
    assert.strictEqual(screen.formatDateTime('2026-11-04T10:00:00Z'), 'core:time:2026-11-04T10:00:00Z');
    // what is written as a date goes to core as it is
    assert.strictEqual(screen.formatDate('04-November-2026'), 'core:date:04-November-2026');
    assert.strictEqual(server.formatDate('04-November-2026'), 'core:date:04-November-2026');
    // versions and release names are not lost; an unreadable year-first date is not shown
    assert.strictEqual(screen.formatDate('v4'), 'v4');
    assert.strictEqual(server.formatDate('2026_04'), '2026_04');
    assert.strictEqual(screen.formatDate('2026-13-45'), '');
    assert.strictEqual(server.formatDate('2026-13-45'), '');
    assert.strictEqual(server.today(), '2031-02-03');
  } finally {
    server.setCoreDates(fakeCore.dates);
  }
});

test('a date for storage is ISO: ISO stays, what core reads becomes ISO, the rest is empty', () => {
  assert.strictEqual(server.toIso('2026-11-04'), '2026-11-04');
  assert.strictEqual(server.toIso('04-November-2026'), '2026-11-04');
  assert.strictEqual(server.toIso('2026_04'), '');
  assert.strictEqual(server.toIso(''), '');
});

test('today is the calendar day here, not the day in UTC', () => {
  assert.strictEqual(server.today(new Date(2026, 5, 1, 0, 30)), '2026-06-01');
  assert.strictEqual(server.today(new Date(2026, 11, 31, 23, 30)), '2026-12-31');
});

test('no code formats a date by the browser or lets it pick the order', () => {
  const root = path.join(__dirname, '../..');
  const banned = /toLocaleDateString|toLocaleTimeString|toDateString|toUTCString|DateTimeFormat|type=["']date["']|type: ?["'](date-input|datetime-local)["']|datetime-local|new Date\([^)]*\)\.toLocaleString/;
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
        fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
          if (banned.test(line)) found.push(`${path.relative(root, full)}:${i + 1}`);
        });
      }
    }
  };
  walk(path.join(root, 'frontend'));
  walk(path.join(root, 'backend'));
  assert.deepStrictEqual(found, []);
});

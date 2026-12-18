const test = require('node:test');
const assert = require('node:assert');
const runPlan = require('./featureRunPlan');

const at = (base, minutes) => new Date(base + minutes * 60000).toISOString();
const BASE = Date.UTC(2026, 11, 18, 9, 0, 0);
const done = (from, to) => ({ status: 'ok', started_at: at(BASE, from), ended_at: at(BASE, to) });

test('a run that goes: what ended in the last hour over the time at work', () => {
  const results = [done(0, 10), done(10, 20), done(20, 30), done(30, 45), done(45, 60), done(60, 75), done(75, 90)];
  // 100 minutes in: the last hour (from minute 40) holds the ends at 45, 60, 75 and 90
  assert.strictEqual(runPlan.rateOf(results, BASE + 100 * 60000, true), 4);
});

test('a run that goes for less than an hour: all of it over the time since the first start', () => {
  const results = [done(0, 10), done(10, 20), done(20, 30)];
  assert.strictEqual(runPlan.rateOf(results, BASE + 30 * 60000, true), 6);
});

test('a run that has ended: all of it over its span', () => {
  const results = [done(0, 30), done(0, 60), done(30, 120), { status: 'failed', started_at: at(BASE, 0), ended_at: at(BASE, 10) }];
  assert.strictEqual(runPlan.rateOf(results, BASE + 999 * 60000, false), 1.5);
});

test('too little is known: no rate', () => {
  assert.strictEqual(runPlan.rateOf([], BASE, true), null);
  assert.strictEqual(runPlan.rateOf([done(0, 1)], BASE + 5 * 60000, true), null);
  assert.strictEqual(runPlan.rateOf([done(0, 1), done(0, 1)], BASE + 60000, true), null);
  assert.strictEqual(runPlan.rateOf([{ status: 'ok', started_at: null, ended_at: null }, done(0, 5)], BASE + 10 * 60000, true), null);
});

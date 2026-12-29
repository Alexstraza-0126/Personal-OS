const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { historyPeriod } = load(path.resolve(__dirname, '../modules/fitness/history-filter.ts'));
test('count and minutes include only matching unique actual workouts and both boundaries', () => {
  const today = '2026-12-20';
  const first = { id: 'a', date: '2026-12-01', status: 'completed', duration: 40, actualDuration: 25, workoutType: '有氧' };
  const items = [first, first, { ...first, id: 'b', date: today, status: 'partial' },
    { ...first, id: 'c', status: 'planned' }, { ...first, id: 'd', status: 'skipped' },
    { ...first, id: 'e', workoutType: '力量' }];
  const result = historyPeriod(items, today, first.date, today, '有氧');
  assert.equal(result.count, 2);
  assert.equal(result.minutes, 50);
  assert.equal(historyPeriod(items, today, today, today, '有氧').count, 1);
  assert.equal(historyPeriod(items, today, '', '', '').count, 3);
});

test('editing or removing the last record of a type resets that selection while preserving dates', () => {
  const today = '2026-12-20';
  const run = { id: 'run', date: today, status: 'completed', duration: 20, workoutType: '有氧' };
  const lift = { ...run, id: 'lift', date: '2026-12-19', duration: 30, workoutType: '力量' };
  const collect = (rows, from = '') => historyPeriod(rows, today, from, '', '有氧');
  assert.equal(collect([run, lift]).activeType, '有氧');
  const edited = collect([{ ...run, workoutType: '力量' }, lift]);
  assert.equal(edited.activeType, '');
  assert.equal(edited.count, 2);
  assert.equal(edited.minutes, 50);
  const removed = collect([lift]);
  assert.equal(removed.activeType, '');
  assert.equal(removed.count, 1);
  assert.equal(removed.minutes, 30);
  assert.equal(collect([lift], today).count, 0);
  assert.equal(collect([lift], today).recent.minutes, 30);
  assert.equal(collect([run, lift], today).recent.count, 2);
});

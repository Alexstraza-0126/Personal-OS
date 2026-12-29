const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { dailyHealth, trainingDaySummary, defaultHealth } = load(path.resolve(__dirname, '../modules/fitness/health.ts'));
test('the card and meal guidance agree on ongoing, upcoming and expired training', () => {
  const date = '2026-12-18';
  const now = new Date(date + 'T12:00:00+08:00');
  const item = startTime => ({ date, startTime, id: startTime, status: 'planned', duration: 40 });
  for (const [times, expected, gap] of [
    [['08:00','20:00'], '20:00', 480], [['11:30','20:00'], '11:30', 0], [['11:20'], undefined, undefined],
  ]) {
    const list = times.map(item);
    const card = dailyHealth(date, {}, [], list, defaultHealth, {}, now);
    const summary = trainingDaySummary(list, defaultHealth.preferences, now);
    assert.equal(card.next?.startTime, expected);
    assert.equal(card.workouts.length, times.length);
    assert.equal(summary.minutesUntilPlan, gap);
    assert.equal(summary.hasPlan, expected !== undefined);
  }
});

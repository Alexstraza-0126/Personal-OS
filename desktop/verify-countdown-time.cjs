const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { importantDates } = load(path.resolve(__dirname, '../modules/personal-tools/important-dates.ts'));
test('clock times precede date-only entries within a priority group', () => {
  const date = '2026-12-20';
  const event = { date, title: '期中考试' };
  const list = importantDates([{ id: 't', title: '截止', dueAt: '2026-12-19T21:15:00-05:00' }],
    [{ ...event, id: 'a', startTime: '12:00' }, { ...event, id: 'b', startTime: '09:00' }],
    [{ id: 'm', date, title: '生日', annual: false }], new Date(date + 'T08:00:00+08:00'));
  assert.deepEqual(Array.from(list, item => item.id), ['b', 't', 'a', 'm']);
  assert.equal(list[1].time.slice(0, 5), '10:15');
  assert.equal(list[3].time, undefined);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQuickEvent } from '../quick-parse.ts';

test('clock ranges cannot donate partial digits to a month/day match', () => {
  for (const [input, start, end, title] of [
    ['明天09:00-11:00写报告', '09:00', '11:00', '写报告'],
    ['明天8-10点做作业', '08:00', '10:00', '做作业'],
    ['明天下午2 - 4点讨论', '14:00', '16:00', '讨论'],
  ]) {
    const parsed = parseQuickEvent(input, '2024-03-05');
    assert.deepEqual([parsed.date, parsed.startTime, parsed.endTime, parsed.title],
      ['2024-03-06', start, end, title]);
  }
  assert.equal(parseQuickEvent('10-3 开会', '2024-03-05').date, '2024-10-03');
});

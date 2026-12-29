import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQuickEvent } from '../quick-parse.ts';

test('preserve street numbers and duration units after a clock', () => {
  const parse = input => parseQuickEvent(input, '2024-03-05');
  for (const room of ['2号楼', '12号楼', '三楼', '十二楼']) {
    const event = parse('明天1点' + room + '开会');
    assert.equal(event.title, room + '开会');
    assert.equal(event.startTime, '01:00');
  }
  for (const time of ['1点20分', '1:20', '一点二十分']) assert.equal(parse(time).startTime, '01:20');
  for (const minutes of ['30分钟', '三十分钟']) {
    const event = parse('9点' + minutes + '复习');
    assert.deepEqual([event.startTime, event.endTime, event.title], ['09:00', '09:30', '复习']);
  }
});

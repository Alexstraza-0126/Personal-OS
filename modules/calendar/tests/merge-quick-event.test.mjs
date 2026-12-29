import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeQuickEvent } from '../merge-quick-event.ts';
import { parseQuickEvent } from '../quick-parse.ts';

test('title-only edits retain cross-midnight dates and date edits shift both ends', () => {
  const source = Object.freeze({ title: '旧', note: '备注', date: '2024-03-05', endDate: '2024-03-06',
    startTime: '23:00', endTime: '01:00' });
  assert.deepEqual(mergeQuickEvent(source, parseQuickEvent('整理资料', source.date)), { ...source, title: '整理资料' });
  assert.deepEqual(mergeQuickEvent(source, parseQuickEvent('2024-12-31', source.date)),
    { ...source, date: '2024-12-31', endDate: '2025-01-01' });
});

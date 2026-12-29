import assert from 'node:assert/strict';
import test from 'node:test';
import { buildImportPreview, DEFAULT_PERIOD_MAP } from '../import/domain.mjs';

const config = { semesterStart: '2027-01-04', periodMap: DEFAULT_PERIOD_MAP, confirmed: true };
const row = { id: 'a', name: '物理', code: 'SCI1', teacher: '甲', location: 'A',
  day: 1, startPeriod: 1, endPeriod: 2, weeksText: '1-4', selected: true };
const preview = (rows, strategy = 'add', courses = []) =>
  buildImportPreview({ courses, calendarRevision: 0 }, { rows, strategy, config });

test('different course codes require review before deduplication or merge', () => {
  const second = { ...row, id: 'b', code: 'SCI2' };
  for (const result of [preview([row, second]), preview([row, { ...second, weeksText: '5-8' }], 'merge')]) {
    assert.equal(result.valid, false);
    assert.match(result.results[1].messages[0], /SCI1.*SCI2/);
  }
  for (const code of ['', 'SCI1']) {
    assert.equal(preview([row, { ...second, code }]).results[1].status, 'duplicate');
  }
  const courses = preview([row]).courses;
  const updated = preview([{ ...second, day: 2, updateTargetId: courses[0].id }], 'update', courses);
  assert.equal(updated.changes[0].after.code, 'SCI1');
});

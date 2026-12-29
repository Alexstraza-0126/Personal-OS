import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWeekList } from '../import/domain.mjs';

test('each list segment owns its parity qualifier', () => {
  assert.deepEqual(parseWeekList('1-4(单),6'), [1, 3, 6]);
  assert.deepEqual(parseWeekList('1-6(单),7-10'), [1, 3, 5, 7, 8, 9, 10]);
  assert.deepEqual(parseWeekList('1-4(odd),5-8(双)'), [1, 3, 6, 8]);
  assert.deepEqual(parseWeekList('2～8双周'), [2, 4, 6, 8]);
  assert.deepEqual(parseWeekList('1-3,5,7-8'), [1, 2, 3, 5, 7, 8]);
  for (const bad of ['2(单),4', '1-8单双', '1-8(双', '单周']) assert.throws(() => parseWeekList(bad));
});

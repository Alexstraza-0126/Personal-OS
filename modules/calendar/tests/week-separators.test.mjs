import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWeekList } from '../import/domain.mjs';

test('spaces distinguish consecutive weeks without splitting padded ranges', () => {
  for (const input of ['第1周 第2周', '第1周第2周', '1 2', '第1、2周', '１　２']) {
    assert.deepEqual(parseWeekList(input), [1, 2]);
  }
  assert.deepEqual(parseWeekList('第 12 周'), [12]);
  assert.deepEqual(parseWeekList('1 - 12'), Array.from({ length: 12 }, (_, i) => i + 1));
  assert.throws(() => parseWeekList('1 - 2 - 3'));
});

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { localTrainingLog } = load(path.resolve(__dirname, '../modules/fitness/training-coach.ts'));
void test('do not borrow sets or RPE across a second movement', () => {
  for (const text of ['卧推 60kg，划船 40kg 3×8', '卧推60kg 3×8，划船 RPE 9', '卧推60kg 划船40kg 3×8']) {
    assert.throws(() => localTrainingLog(text), /拆行/);
  }
  const entries = localTrainingLog('卧推60kg 2×6，划船40kg 3×8 RPE9');
  assert.equal(entries.length, 2);
  assert.equal(entries[0].sets.length, 2);
  assert.equal(entries[0].sets[0].rpe, undefined);
  assert.equal(entries[1].sets[0].weight, 40);
  assert.equal(entries[1].sets[0].rpe, 9);
  assert.equal(localTrainingLog('卧推60公斤三组，8、8、7，最后一组RPE 9')[0].sets[2].rpe, 9);
});

void test('dates, rest intervals and last-set annotations do not introduce another exercise', () => {
  const last = localTrainingLog('卧推60kg 3×8，最后RPE 9');
  assert.equal(last[0].sets.length, 3);
  assert.equal(last[0].sets[0].rpe, undefined);
  assert.equal(last[0].sets[1].rpe, undefined);
  assert.equal(last[0].sets[2].rpe, 9);
  for (const raw of ['今天，卧推60kg 3×8', '卧推60kg 3×8，休息90秒', '卧推60kg 3×8，状态很好']) {
    const entries = localTrainingLog(raw);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].exercise, '卧推');
    assert.equal(entries[0].sets.length, 3);
  }
  for (const raw of ['卧推60kg，划船3×8', '卧推60kg 3×8，划船2×6', '卧推60kg，划船8、8、7', '卧推60kg 3×8，划船最后RPE9']) {
    assert.throws(() => localTrainingLog(raw), /拆行/);
  }
});

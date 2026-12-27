const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { mergeLog } = load(path.resolve(__dirname, '../modules/fitness/merge-log.ts'));
const { exercise } = load(path.resolve(__dirname, '../modules/fitness/health.ts'));
test('keep, append and replace are distinct and overflows never mutate the source', () => {
  const original = { ...exercise('卧推'), sets: Array(3).fill({ weight: 60, reps: 8 }) };
  const log = { exercise: '卧推', sets: [{ weight: 40, reps: 6 }] };
  assert.equal(mergeLog([original], [log], {})[0], original);
  assert.equal(mergeLog([original], [log], { 卧推: 'append' })[0].sets.length, 4);
  assert.equal(mergeLog([original], [log], { 卧推: 'replace' })[0].sets.length, 1);
  const all = [{ ...log, exercise: '划船' }, ...Array(6).fill(log)];
  assert.throws(() => mergeLog([original], all, { 卧推: 'append' }), /超过/);
  assert.equal(original.sets.length, 3);
});

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { finalGoal } = load(path.resolve(__dirname, '../modules/nutrition/goal-input.ts'));
test('only a changed final goal may be submitted', () => {
  for (const input of ['', ' ', '0', '-1', '0.2', '2000', 'NaN', '1e309']) {
    assert.equal(finalGoal(input, 2000), null);
  }
  assert.equal(finalGoal('2200', 2000), 2200);
  assert.equal(finalGoal('1', 2000), 1);
  assert.equal(finalGoal('80.5', 85), 80.5);
});

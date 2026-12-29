const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { estimateFromFoodReference: estimate } = load(path.resolve(__dirname, '../modules/nutrition/index.ts'));
test('food aliases use the same per-item mass and retain counts', () => {
  for (const amount of [1, 2]) {
    const counted = estimate('鸡蛋' + amount + '个');
    assert.equal(counted.calories, amount * 70);
    for (const name of ['鸡蛋', '水煮蛋']) {
      assert.deepEqual(estimate(name + amount * 50 + 'g'), counted);
      assert.deepEqual(estimate(name + amount + '个'), counted);
    }
  }
  assert.deepEqual(estimate('豆沙包80克'), estimate('红豆卷1个'));
});

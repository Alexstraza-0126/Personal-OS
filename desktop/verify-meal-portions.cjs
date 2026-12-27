const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { estimateFromFoodReference: estimate } = load(path.resolve(__dirname, '../modules/nutrition/index.ts'));
test('each occurrence consumes its own portion only', () => {
  assert.deepEqual(estimate('鸡蛋1个，鸡蛋1个'), estimate('鸡蛋2个'));
  assert.deepEqual(estimate('鸡蛋1个水煮蛋1个'), estimate('鸡蛋2个'));
  assert.deepEqual(estimate('米饭 鸡蛋2个'), estimate('米饭，鸡蛋2个'));
  assert.equal(estimate('米饭 鸡蛋2个').calories, 314);
  assert.equal(estimate('牛奶 250ML、米饭约100克').calories, 269);
  assert.equal(estimate('测试菜'), null);
});

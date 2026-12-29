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

test('portion punctuation does not cross into adjacent food names', () => {
  for (const sample of ['鸡蛋：2个', '鸡蛋×2个', '鸡蛋(100g)', '鸡蛋（100 克）', '鸡蛋1个，鸡蛋1个']) {
    assert.equal(estimate(sample).calories, 140, sample);
  }
  assert.equal(estimate('鸡蛋 2 个，米饭：200 克').calories, 372);
  assert.equal(estimate('鸡蛋 米饭200克').calories, 302);
});

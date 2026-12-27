const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { describeLocalEstimate, estimateFromFoodReference } = load(path.resolve(__dirname, '../modules/nutrition/index.ts'));
test('local estimates disclose skipped fragments and default amounts', () => {
  const mixed = '米饭100克，测试菜200克';
  assert.match(describeLocalEstimate(mixed), /部分识别.*测试菜200克未识别/);
  assert.equal(estimateFromFoodReference(mixed).calories, 116);
  assert.match(describeLocalEstimate('米饭、水煮蛋'), /全部识别.*米饭默认 150克.*水煮蛋默认 1份/);
  assert.equal(describeLocalEstimate('牛奶250ML，鸡蛋2个'), '全部识别');
  assert.match(describeLocalEstimate('未知菜'), /未识别任何食物.*未知菜/);
});

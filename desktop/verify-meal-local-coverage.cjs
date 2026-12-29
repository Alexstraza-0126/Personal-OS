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

test('portion punctuation does not cross into adjacent food names', () => {
  for (const sample of ['鸡蛋：2个', '鸡蛋×2个', '鸡蛋(100g)', '鸡蛋（100 克）', '鸡蛋1个，鸡蛋1个']) {
    assert.equal(estimateFromFoodReference(sample).calories, 140, sample);
  }
  assert.equal(estimateFromFoodReference('鸡蛋 2 个，米饭：200 克').calories, 372);
  assert.equal(estimateFromFoodReference('鸡蛋 米饭200克').calories, 302);
});

assert.equal(describeLocalEstimate('鸡蛋(100g)，鸡蛋×2个'), '全部识别');

const estimate = estimateFromFoodReference;

void test('weights and inline aliases remain scoped to the current item', () => {
  for (const [sample, calories] of [
    ['米饭净重200克', 232], ['牛奶净含量500ml', 305], ['鸡胸肉（熟重200克）', 266],
    ['米饭约为200克', 232], ['鸡蛋（水煮蛋）1个', 70], ['水煮蛋 (鸡蛋) 2个', 140],
    ['鸡蛋1个，水煮蛋1个', 140], ['鸡蛋（水煮蛋1个）', 140], ['鸡蛋(米饭200克)', 302],
    ['米饭净重200克牛奶净含量500ml', 537], ['米饭大约为 200 克', 232],
  ]) assert.equal(estimate(sample).calories, calories, sample);
});

void test('weight connectors and exact aliases are not defaulted or reported as missing', () => {
  for (const text of ['米饭净重200克', '牛奶净含量500ml', '鸡胸肉（熟重200克）', '米饭约为200克', '鸡蛋（水煮蛋）1个']) {
    assert.equal(describeLocalEstimate(text), '全部识别', text);
  }
  assert.match(describeLocalEstimate('米饭净重200克，没见过的食物20克'), /仅部分识别.*没见过的食物20克未识别/);
});

test('multiplication signs and total weights stay inside each food', () => {
  for (const [sample, calories] of [
    ['鸡蛋✕2个', 140], ['鸡蛋＊2个', 140], ['鸡蛋✖2个', 140], ['鸡蛋两个共100克', 140],
    ['鸡蛋×2个', 140], ['鸡蛋*2个', 140], ['鸡蛋X2个', 140],
    ['鸡蛋两个共80克', 112], ['鸡蛋2个共80克', 112], ['鸡蛋✕2个米饭共100克', 256],
  ]) {
    assert.equal(estimate(sample).calories, calories, sample);
    assert.equal(describeLocalEstimate(sample), '全部识别', sample);
  }
  assert.equal(estimate('鸡蛋2个，牛奶共100ml').calories, 201);
});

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

void test('weights and inline aliases remain scoped to the current item', () => {
  for (const [sample, calories] of [
    ['米饭净重200克', 232], ['牛奶净含量500ml', 305], ['鸡胸肉（熟重200克）', 266],
    ['米饭约为200克', 232], ['鸡蛋（水煮蛋）1个', 70], ['水煮蛋 (鸡蛋) 2个', 140],
    ['鸡蛋1个，水煮蛋1个', 140], ['鸡蛋（水煮蛋1个）', 140], ['鸡蛋(米饭200克)', 302],
    ['米饭净重200克牛奶净含量500ml', 537], ['米饭大约为 200 克', 232],
  ]) assert.equal(estimate(sample).calories, calories, sample);
});

test('multiplication signs and total weights stay inside each food', () => {
  for (const [sample, calories] of [
    ['鸡蛋✕2个', 140], ['鸡蛋＊2个', 140], ['鸡蛋✖2个', 140], ['鸡蛋两个共100克', 140],
    ['鸡蛋×2个', 140], ['鸡蛋*2个', 140], ['鸡蛋X2个', 140],
    ['鸡蛋两个共80克', 112], ['鸡蛋2个共80克', 112], ['鸡蛋✕2个米饭共100克', 256],
  ]) {
    assert.equal(estimate(sample).calories, calories, sample);
  }
  assert.equal(estimate('鸡蛋2个，牛奶共100ml').calories, 201);
});

void test('explicit quantities win within a food, including after classifiers', () => {
  for (const [sample, equivalent] of [
    ['米饭一碗（200克）', '米饭200克'], ['米饭一碗200克', '米饭200克'], ['米饭大概200克', '米饭200克'],
    ['鸡蛋两枚共100克', '鸡蛋100克'], ['鸡蛋两枚共80克', '鸡蛋80克'],
    ['鸡蛋两枚共100克米饭200克', '鸡蛋100克，米饭200克'],
    ['牛奶一盒（500ml）', '牛奶500ml'], ['鸡胸肉约重200克', '鸡胸肉200克'],
    ['鸡蛋1个（水煮蛋）', '鸡蛋1个'], ['鸡蛋1个+水煮蛋1个', '鸡蛋2个'],
    ['鸡蛋（1个）（水煮蛋）', '鸡蛋1个'], ['鸡蛋两枚', '鸡蛋2个'],
    ['鸡蛋1个（水煮蛋1个）', '鸡蛋2个'], ['水煮蛋2枚 (鸡蛋)＋米饭200克', '鸡蛋2个，米饭200克'],
  ]) {
    assert.deepEqual(estimate(sample), estimate(equivalent), sample);
  }
  assert.equal(estimate('鸡蛋1个（水煮蛋）').calories, 70);
  assert.equal(estimate('鸡蛋1个+水煮蛋1个').calories, 140);
  assert.equal(estimate('鸡蛋两枚共100克米饭200克').calories, 372);
  assert.deepEqual(estimate('米饭1碗+未知菜200克，鸡蛋1个'), estimate('米饭1碗，鸡蛋1个'));
});

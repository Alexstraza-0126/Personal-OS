const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { mealQuestion } = load(path.resolve(__dirname, '../modules/nutrition/meal-question.ts'));
test('only include training when selected and keep the food-only draft usable', () => {
  const meals = [{ meal: '早饭', foods: '合成餐', calories: 123, protein: 4, fat: 5, carbs: 6 }];
  const goals = { calories: 1800, protein: 70, fat: 50, carbs: 220 };
  const summary = '合成训练22分钟';
  const plain = mealQuestion(meals, goals, summary);
  assert.match(plain, /合成餐.*1800/);
  assert.equal(plain.includes(summary), false);
  assert.equal(mealQuestion(meals, goals, summary, true).includes(summary), true);
  assert.equal(mealQuestion(meals, goals, summary, false), plain);
});

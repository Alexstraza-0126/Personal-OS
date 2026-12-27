const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { copyMeal } = load(path.resolve(__dirname, '../modules/nutrition/copy-meal.ts'));
test('copy keeps the target date, asks before replacing input and leaves no shared identity', () => {
  const old = { id: 'old', date: '2026-12-20', meal: '早餐', foods: '米饭', calories: 100, carbs: 3, protein: 2, fat: 1 };
  const draft = { date: '2026-12-21', meal: '午餐', foods: '已有内容' };
  assert.equal(copyMeal(draft, old, () => false), draft);
  const next = copyMeal(draft, old, () => true);
  assert.equal(next.date, draft.date);
  assert.equal(next.meal, old.meal);
  assert.equal(next.calories, '100');
  assert.ok(!('id' in next));
  next.foods = '修改';
  assert.equal(old.foods, '米饭');
});

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { correctMeal } = load(path.resolve(__dirname, '../modules/nutrition/correct-meal.ts'));
const { nutritionForDay } = load(path.resolve(__dirname, '../modules/nutrition/calculations.ts'));
test('a correction moves the same id between days without altering its original snapshot', () => {
  const initial = { id: 'a', date: '2026-12-20', meal: '午餐', foods: '米饭', calories: 100, carbs: 3, protein: 2, fat: 1 };
  const revised = { ...initial, date: '2026-12-21', meal: '晚餐', calories: 210 };
  const next = correctMeal([initial], initial, revised);
  assert.equal(next.length, 1);
  assert.equal(next[0].id, initial.id);
  assert.equal(initial.calories, 100);
  assert.equal(nutritionForDay(initial.date, {}, next, {}).mealCount, 0);
  assert.equal(nutritionForDay(revised.date, {}, next, {}).consumed.calories, 210);
  assert.throws(() => correctMeal(next, initial, revised), /已变化/);
  assert.throws(() => correctMeal([initial], initial, { ...revised, fat: -1 }), /核对/);
});

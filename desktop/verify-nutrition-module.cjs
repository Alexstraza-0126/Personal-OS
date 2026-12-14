const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const nutrition = load(path.resolve(__dirname, '../modules/nutrition/index.ts'));
const profile = {age:'30',height:'170',weight:'65',sex:'female',activity:'1.375',goal:'maintain',eligible:true};
test('body estimates retain the original formula, explicit eligibility and editable base goals', () => {
  const { targets, basis } = nutrition.estimateBodyTargets(profile);
  assert.equal(targets.calories, Math.round((650+6.25*170-150-161)*1.375));
  assert.match(basis,/20%/);
  assert.throws(()=>nutrition.estimateBodyTargets({...profile,eligible:false}));
  assert.throws(()=>nutrition.estimateBodyTargets({...profile,weight:'44',goal:'lose'}));
});
test('meal estimates, deduplication and optional training summary keep goals independent', () => {
  const base = nutrition.defaultNutritionGoals;
  const amount = nutrition.estimateFromFoodReference('米饭150g');
  const meal = { ...amount, date:'2026-12-02', id:'m' };
  const day = nutrition.nutritionForDay(meal.date, base, [meal,meal], profile);
  assert.equal(day.mealCount,1); assert.equal(day.consumed.calories,amount.calories);
  assert.equal(day.nutrition.targets.calories,base.calories);
  const active = nutrition.nutritionForDay(meal.date,base,[],profile,{qualifyingHighIntensity:true,dynamicNutrition:true,completed:0,hasPlan:true,minutesUntilPlan:45});
  assert.equal(active.nutrition.suggestedTargets.calories, base.calories+100);
  assert.equal(active.nutrition.targets.calories,base.calories); assert.match(active.mealAdvice,/训练前/);
});

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');

const nutrition = load(path.resolve(__dirname, '../modules/nutrition/index.ts'));

const defaultGoals = { calories: 2000, protein: 100, carbs: 250, fat: 65 };
const baseProfile = {
  age: '30',
  height: '170',
  weight: '65',
  sex: 'female',
  activity: '1.375',
  goal: 'maintain',
  eligible: true,
};

function makeMeal(overrides) {
  return {
    id: 'meal-default',
    date: '2026-12-07',
    meal: '午餐',
    foods: '鸡胸肉与米饭',
    calories: 600,
    protein: 40,
    carbs: 65,
    fat: 20,
    ...overrides,
  };
}

void test('nutritionTrends strictly validates endDate and windowDays and uses UTC date math', () => {
  for (const badDate of ['', '2026-1-5', '2026/12/05', '2026-12-05T00:00:00Z', '2026-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', null, undefined]) {
    assert.throws(() => nutrition.nutritionTrends([], defaultGoals, badDate, 7), /日期/);
  }
  for (const badWindow of [0, -1, -7, 32, 100, 7.5, Number.NaN, Number.POSITIVE_INFINITY, '7']) {
    assert.throws(() => nutrition.nutritionTrends([], defaultGoals, '2026-12-07', badWindow), /1 至 31/);
  }

  const singleDay = nutrition.nutritionTrends([], defaultGoals, '2026-12-07', 1);
  assert.equal(singleDay.startDate, '2026-12-07');
  assert.equal(singleDay.endDate, '2026-12-07');
  assert.equal(singleDay.days.length, 1);

  const leapWindow = nutrition.nutritionTrends([], defaultGoals, '2024-03-02', 7);
  assert.equal(leapWindow.startDate, '2024-02-25');
  assert.equal(leapWindow.endDate, '2024-03-02');
  assert.ok(leapWindow.days.some((day) => day.date === '2024-02-29'));

  const crossYear = nutrition.nutritionTrends([], defaultGoals, '2026-01-03', 7);
  assert.equal(crossYear.startDate, '2025-12-28');
  assert.equal(crossYear.endDate, '2026-01-03');

  const maxWindow = nutrition.nutritionTrends([], defaultGoals, '2026-12-31', 31);
  assert.equal(maxWindow.startDate, '2026-12-01');
  assert.equal(maxWindow.endDate, '2026-12-31');
  assert.equal(maxWindow.unrecordedDays, 31);
});

void test('nutritionTrends separates recorded vs unrecorded days across 7-day and 14-day gaps', () => {
  const meals = [
    makeMeal({ id: 'out-old', date: '2026-11-23', meal: '晚餐', calories: 900, protein: 40, carbs: 90, fat: 35 }),
    makeMeal({ id: 'day-14-in', date: '2026-11-30', meal: '午餐', calories: 1600, protein: 80, carbs: 180, fat: 60 }),
    makeMeal({ id: 'd1-a', date: '2026-12-01', meal: '早餐', calories: 500, protein: 25, carbs: 60, fat: 16 }),
    makeMeal({ id: 'd1-b', date: '2026-12-01', meal: '午餐', calories: 1300, protein: 65, carbs: 150, fat: 44 }),
    makeMeal({ id: 'd4', date: '2026-12-04', meal: '晚餐', calories: 2000, protein: 100, carbs: 230, fat: 70 }),
    makeMeal({ id: 'd7', date: '2026-12-07', meal: '加餐', calories: 2200, protein: 110, carbs: 260, fat: 80 }),
    makeMeal({ id: 'out-future', date: '2026-12-08', meal: '早餐', calories: 700, protein: 30, carbs: 80, fat: 25 }),
  ];

  const sevenDay = nutrition.nutritionTrends(meals, defaultGoals, '2026-12-07');
  assert.equal(sevenDay.windowDays, 7);
  assert.equal(sevenDay.startDate, '2026-12-01');
  assert.equal(sevenDay.endDate, '2026-12-07');
  assert.equal(sevenDay.recordedDays, 3);
  assert.equal(sevenDay.unrecordedDays, 4);
  assert.equal(sevenDay.totalMeals, 4);
  // Recorded days only: (1800 + 2000 + 2200) / 3 = 2000, NOT 6000 / 7.
  assert.equal(sevenDay.avgCalories, 2000);
  assert.equal(sevenDay.avgProtein, 100);
  assert.equal(sevenDay.avgCarbs, 233.3);
  assert.equal(sevenDay.avgFat, 70);

  const fourteenDay = nutrition.nutritionTrends(meals, defaultGoals, '2026-12-07', 14);
  assert.equal(fourteenDay.windowDays, 14);
  assert.equal(fourteenDay.startDate, '2026-11-24');
  assert.equal(fourteenDay.recordedDays, 4);
  assert.equal(fourteenDay.unrecordedDays, 10);
  assert.equal(fourteenDay.totalMeals, 5);
  // Recorded days only: (1600 + 1800 + 2000 + 2200) / 4 = 1900.
  assert.equal(fourteenDay.avgCalories, 1900);
  assert.equal(fourteenDay.avgProtein, 95);
  assert.equal(fourteenDay.avgCarbs, 220);
  assert.equal(fourteenDay.avgFat, 67.5);
});

void test('nutritionTrends deduplicates duplicate meal IDs keeping the latest entry', () => {
  const meals = [
    makeMeal({ id: 'dup-1', date: '2026-12-05', meal: '早餐', calories: 300, protein: 10, carbs: 40, fat: 10 }),
    makeMeal({ id: 'dup-1', date: '2026-12-05', meal: '午餐', calories: 750, protein: 45, carbs: 80, fat: 25 }),
    // Moved out of window in latest revision -> must not remain in window
    makeMeal({ id: 'moved-out', date: '2026-12-06', meal: '晚餐', calories: 900, protein: 50, carbs: 90, fat: 30 }),
    makeMeal({ id: 'moved-out', date: '2026-11-01', meal: '晚餐', calories: 900, protein: 50, carbs: 90, fat: 30 }),
    // Moved into window in latest revision -> must be counted
    makeMeal({ id: 'moved-in', date: '2026-11-01', meal: '晚餐', calories: 400, protein: 20, carbs: 50, fat: 12 }),
    makeMeal({ id: 'moved-in', date: '2026-12-07', meal: '晚餐', calories: 550, protein: 35, carbs: 60, fat: 18 }),
  ];

  const result = nutrition.nutritionTrends(meals, defaultGoals, '2026-12-07', 7);
  assert.equal(result.totalMeals, 2);
  assert.equal(result.recordedDays, 2);
  assert.equal(result.unrecordedDays, 5);
  assert.equal(result.totals.calories, 1300);
  assert.equal(result.avgCalories, 650);
  assert.equal(result.mealSlots['早餐'].mealCount, 0);
  assert.equal(result.mealSlots['午餐'].calories, 750);
  assert.equal(result.mealSlots['晚餐'].calories, 550);
});

void test('nutritionTrends handles empty windows, 0-kcal meals, and 0 macro energy without NaN', () => {
  const empty = nutrition.nutritionTrends([], defaultGoals, '2026-12-07', 7);
  assert.equal(empty.recordedDays, 0);
  assert.equal(empty.unrecordedDays, 7);
  assert.equal(empty.avgCalories, null);
  assert.equal(empty.avgProtein, null);
  assert.equal(empty.avgCarbs, null);
  assert.equal(empty.avgFat, null);
  assert.deepEqual({ ...empty.macroEnergyShare }, {
    proteinPct: null,
    carbsPct: null,
    fatPct: null,
    totalMacroCalories: 0,
  });
  for (const slot of nutrition.MEAL_SLOTS) {
    assert.equal(empty.mealSlots[slot].calorieSharePct, null);
  }
  assert.equal(empty.adherence.daysWithinCalorieBand, 0);
  assert.equal(empty.adherence.daysMeetingProtein, 0);
  assert.equal(empty.adherence.calorieBandRatePct, null);
  assert.equal(empty.adherence.proteinTargetRatePct, null);

  const zeroMeal = nutrition.nutritionTrends(
    [makeMeal({ id: 'zero-1', date: '2026-12-07', meal: '加餐', foods: '黑咖啡', calories: 0, protein: 0, carbs: 0, fat: 0 })],
    defaultGoals,
    '2026-12-07',
    7,
  );
  assert.equal(zeroMeal.recordedDays, 1);
  assert.equal(zeroMeal.unrecordedDays, 6);
  assert.equal(zeroMeal.avgCalories, 0);
  assert.equal(zeroMeal.avgProtein, 0);
  assert.equal(zeroMeal.avgCarbs, 0);
  assert.equal(zeroMeal.avgFat, 0);
  assert.deepEqual({ ...zeroMeal.macroEnergyShare }, {
    proteinPct: null,
    carbsPct: null,
    fatPct: null,
    totalMacroCalories: 0,
  });
  assert.equal(zeroMeal.mealSlots['加餐'].mealCount, 1);
  assert.equal(zeroMeal.mealSlots['加餐'].calorieSharePct, null);

  const caloriesOnly = nutrition.nutritionTrends(
    [makeMeal({ id: 'cal-only', date: '2026-12-07', meal: '早餐', calories: 300, protein: 0, carbs: 0, fat: 0 })],
    defaultGoals,
    '2026-12-07',
    7,
  );
  assert.equal(caloriesOnly.avgCalories, 300);
  assert.deepEqual({ ...caloriesOnly.macroEnergyShare }, {
    proteinPct: null,
    carbsPct: null,
    fatPct: null,
    totalMacroCalories: 0,
  });
  assert.equal(caloriesOnly.mealSlots['早餐'].calorieSharePct, 100);
  assert.equal(caloriesOnly.mealSlots['午餐'].calorieSharePct, 0);
});

void test('nutritionTrends computes macro energy shares (4*P / 4*C / 9*F) and meal-slot shares accurately', () => {
  // Protein: 45g * 4 = 180 kcal (20%), Carbs: 90g * 4 = 360 kcal (40%), Fat: 40g * 9 = 360 kcal (40%), total = 900 kcal
  const meals = [
    makeMeal({ id: 's1', date: '2026-12-06', meal: '早餐', calories: 250, protein: 15, carbs: 30, fat: 10 }),
    makeMeal({ id: 's2', date: '2026-12-06', meal: '午餐', calories: 400, protein: 20, carbs: 40, fat: 15 }),
    makeMeal({ id: 's3', date: '2026-12-06', meal: '晚餐', calories: 250, protein: 10, carbs: 20, fat: 10 }),
    makeMeal({ id: 's4', date: '2026-12-06', meal: '加餐', calories: 100, protein: 0, carbs: 0, fat: 5 }),
  ];

  const result = nutrition.nutritionTrends(meals, defaultGoals, '2026-12-07', 7);
  assert.deepEqual({ ...result.macroEnergyShare }, {
    proteinPct: 20,
    carbsPct: 40,
    fatPct: 40,
    totalMacroCalories: 900,
  });
  assert.equal(result.mealSlots['早餐'].calorieSharePct, 25);
  assert.equal(result.mealSlots['午餐'].calorieSharePct, 40);
  assert.equal(result.mealSlots['晚餐'].calorieSharePct, 25);
  assert.equal(result.mealSlots['加餐'].calorieSharePct, 10);
});

void test('nutritionTrends evaluates calorie ±10% band, protein >=80% adherence, and guards goal <= 0', () => {
  const meals = [
    // Exact lower calorie bound (1800) + exact 80% protein bound (80)
    makeMeal({ id: 'a1', date: '2026-12-01', calories: 1800, protein: 80, carbs: 200, fat: 60 }),
    // Exact upper calorie bound (2200) + just below 80% protein (79.9)
    makeMeal({ id: 'a2', date: '2026-12-02', calories: 2200, protein: 79.9, carbs: 260, fat: 70 }),
    // Below calorie band (1799) + meets protein (105)
    makeMeal({ id: 'a3', date: '2026-12-03', calories: 1799, protein: 105, carbs: 190, fat: 55 }),
    // Above calorie band (2201) + misses protein (40)
    makeMeal({ id: 'a4', date: '2026-12-04', calories: 2201, protein: 40, carbs: 320, fat: 80 }),
  ];

  const result = nutrition.nutritionTrends(meals, defaultGoals, '2026-12-07', 7);
  assert.equal(result.recordedDays, 4);
  assert.equal(result.unrecordedDays, 3);
  assert.equal(result.adherence.calorieBandEvaluated, true);
  assert.equal(result.adherence.proteinTargetEvaluated, true);
  assert.equal(result.adherence.daysWithinCalorieBand, 2);
  assert.equal(result.adherence.daysMeetingProtein, 2);
  assert.equal(result.adherence.calorieBandRatePct, 50);
  assert.equal(result.adherence.proteinTargetRatePct, 50);

  // Floating-point boundary safety: 1400 * 1.1 and 107 * 0.8
  const fpBoundary = nutrition.nutritionTrends(
    [makeMeal({ id: 'fp', date: '2026-12-07', calories: 1540, protein: 85.6, carbs: 150, fat: 50 })],
    { calories: 1400, protein: 107, carbs: 180, fat: 50 },
    '2026-12-07',
    7,
  );
  assert.equal(fpBoundary.adherence.daysWithinCalorieBand, 1);
  assert.equal(fpBoundary.adherence.daysMeetingProtein, 1);

  // Guard goal <= 0 (must not count even 0-kcal / 0g days as adherent)
  const zeroGoal = nutrition.nutritionTrends(
    [makeMeal({ id: 'zg', date: '2026-12-07', calories: 0, protein: 0, carbs: 0, fat: 0 })],
    { calories: 0, protein: -10, carbs: 0, fat: 0 },
    '2026-12-07',
    7,
  );
  assert.equal(zeroGoal.adherence.calorieBandEvaluated, false);
  assert.equal(zeroGoal.adherence.proteinTargetEvaluated, false);
  assert.equal(zeroGoal.adherence.daysWithinCalorieBand, 0);
  assert.equal(zeroGoal.adherence.daysMeetingProtein, 0);
  assert.equal(zeroGoal.adherence.calorieBandRatePct, null);
  assert.equal(zeroGoal.adherence.proteinTargetRatePct, null);
  assert.equal(zeroGoal.days[6].withinCalorieBand, null);
  assert.equal(zeroGoal.days[6].meetingProtein, null);
});

void test('estimateBodyTargets remains 100% backward compatible for 1-arg callers and supports all 3 presets', () => {
  const oneArg = nutrition.estimateBodyTargets(baseProfile);
  const explicitBalanced = nutrition.estimateBodyTargets(baseProfile, nutrition.MACRO_SPLIT_PRESETS.balanced);
  assert.deepEqual(oneArg, explicitBalanced);

  const expectedCalories = Math.round((10 * 65 + 6.25 * 170 - 5 * 30 - 161) * 1.375);
  assert.equal(oneArg.targets.calories, expectedCalories);
  assert.equal(oneArg.targets.protein, Math.round((expectedCalories * 0.2) / 4));
  assert.equal(oneArg.targets.carbs, Math.round((expectedCalories * 0.5) / 4));
  assert.equal(oneArg.targets.fat, Math.round((expectedCalories * 0.3) / 9));
  assert.match(oneArg.basis, /蛋白质 20%、碳水 50%、脂肪 30%/);

  assert.equal(nutrition.MACRO_SPLIT_PRESETS.balanced.label, '均衡');
  assert.equal(nutrition.MACRO_SPLIT_PRESETS.high_protein.label, '高蛋白');
  assert.equal(nutrition.MACRO_SPLIT_PRESETS.low_carb.label, '控碳');

  const highProtein = nutrition.estimateBodyTargets(baseProfile, nutrition.MACRO_SPLIT_PRESETS.high_protein);
  assert.equal(highProtein.targets.calories, expectedCalories);
  assert.equal(highProtein.targets.protein, Math.round((expectedCalories * 0.3) / 4));
  assert.equal(highProtein.targets.carbs, Math.round((expectedCalories * 0.45) / 4));
  assert.equal(highProtein.targets.fat, Math.round((expectedCalories * 0.25) / 9));
  assert.match(highProtein.basis, /蛋白质 30%、碳水 45%、脂肪 25%/);

  const lowCarb = nutrition.estimateBodyTargets(baseProfile, nutrition.MACRO_SPLIT_PRESETS.low_carb);
  assert.equal(lowCarb.targets.calories, expectedCalories);
  assert.equal(lowCarb.targets.protein, Math.round((expectedCalories * 0.25) / 4));
  assert.equal(lowCarb.targets.carbs, Math.round((expectedCalories * 0.35) / 4));
  assert.equal(lowCarb.targets.fat, Math.round((expectedCalories * 0.4) / 9));
  assert.match(lowCarb.basis, /蛋白质 25%、碳水 35%、脂肪 40%/);
});

void test('validateMacroSplit accepts boundary splits and rejects non-100%, non-integer, and out-of-bounds splits', () => {
  for (const validSplit of [
    nutrition.MACRO_SPLIT_PRESETS.balanced,
    nutrition.MACRO_SPLIT_PRESETS.high_protein,
    nutrition.MACRO_SPLIT_PRESETS.low_carb,
    { proteinPct: 10, carbsPct: 70, fatPct: 20 },
    { proteinPct: 45, carbsPct: 40, fatPct: 15 },
    { proteinPct: 35, carbsPct: 15, fatPct: 50 },
  ]) {
    const validated = nutrition.validateMacroSplit(validSplit);
    assert.equal(validated.proteinPct + validated.carbsPct + validated.fatPct, 100);
  }

  const invalidSplits = [
    // Sum != 100 while all fields in bounds
    { proteinPct: 25, carbsPct: 50, fatPct: 30 },
    { proteinPct: 20, carbsPct: 45, fatPct: 30 },
    // Non-integers summing to 100
    { proteinPct: 20.5, carbsPct: 49.5, fatPct: 30 },
    // Non-finite / non-number
    { proteinPct: Number.NaN, carbsPct: 50, fatPct: 50 },
    { proteinPct: Number.POSITIVE_INFINITY, carbsPct: 50, fatPct: 30 },
    { proteinPct: '20', carbsPct: 50, fatPct: 30 },
    null,
    // Out-of-bounds even when sum == 100
    { proteinPct: 9, carbsPct: 61, fatPct: 30 },
    { proteinPct: 46, carbsPct: 34, fatPct: 20 },
    { proteinPct: 40, carbsPct: 14, fatPct: 46 },
    { proteinPct: 15, carbsPct: 71, fatPct: 14 },
    { proteinPct: 36, carbsPct: 50, fatPct: 14 },
    { proteinPct: 20, carbsPct: 29, fatPct: 51 },
  ];

  for (const bad of invalidSplits) {
    assert.throws(() => nutrition.validateMacroSplit(bad));
    assert.throws(() => nutrition.estimateBodyTargets(baseProfile, bad));
  }
});

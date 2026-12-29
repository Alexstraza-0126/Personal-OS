const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const nutrition = load(path.resolve(__dirname, '../modules/nutrition/index.ts'));
const profile = {age:'30',height:'170',weight:'65',sex:'female',activity:'1.375',goal:'maintain',eligible:true};

function loadNutritionRenderer() {
  const filename = path.resolve(__dirname, '../modules/nutrition/renderer.tsx');
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const passthrough = ({ children }) => children ?? null;
  const icon = () => null;
  const stubs = new Proxy({}, { get: () => passthrough });
  const iconStubs = new Proxy({}, { get: () => icon });
  const loaded = { exports: {} };
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(
    loaded.exports,
    specifier => {
      if (specifier === './styles.css') return {};
      if (specifier === './goal-input') return load(path.resolve(__dirname, '../modules/nutrition/goal-input.ts'));
      if (specifier === './index') return nutrition;
      if (specifier === 'lucide-react') return iconStubs;
      if (specifier.startsWith('@/components/ui/')) return stubs;
      return require(specifier);
    },
    loaded,
  );
  return loaded.exports;
}

test('body estimates retain the original formula, explicit eligibility and editable base goals', () => {
  const { targets, basis } = nutrition.estimateBodyTargets(profile);
  assert.equal(targets.calories, Math.round((650+6.25*170-150-161)*1.375));
  assert.match(basis,/20%/);
  assert.throws(()=>nutrition.estimateBodyTargets({...profile,eligible:false}));
  assert.throws(()=>nutrition.estimateBodyTargets({...profile,weight:'44',goal:'lose'}));
});

test('estimateBodyTargets enforces activity bounds and allowed sex/goal values across default and custom macro splits', () => {
  const customSplit = { proteinPct: 28, carbsPct: 42, fatPct: 30 };
  for (const activity of ['', '   ', '0', '-1.2', '0.99', '2.51', 'NaN', 'Infinity', 'abc']) {
    assert.throws(() => nutrition.estimateBodyTargets({ ...profile, activity }), /有效/, `should reject activity=${JSON.stringify(activity)}`);
    assert.throws(() => nutrition.estimateBodyTargets({ ...profile, activity }, customSplit), /有效/, `should reject activity=${JSON.stringify(activity)} with custom split`);
  }
  for (const sex of ['', 'other', 'MALE']) {
    assert.throws(() => nutrition.estimateBodyTargets({ ...profile, sex }), /有效/, `should reject sex=${JSON.stringify(sex)}`);
    assert.throws(() => nutrition.estimateBodyTargets({ ...profile, sex }, customSplit), /有效/, `should reject sex=${JSON.stringify(sex)} with custom split`);
  }
  for (const goal of ['', 'bulk', 'MAINTAIN']) {
    assert.throws(() => nutrition.estimateBodyTargets({ ...profile, goal }), /有效/, `should reject goal=${JSON.stringify(goal)}`);
    assert.throws(() => nutrition.estimateBodyTargets({ ...profile, goal }, customSplit), /有效/, `should reject goal=${JSON.stringify(goal)} with custom split`);
  }
  assert.throws(() => nutrition.estimateBodyTargets(profile, { proteinPct: 30, carbsPct: 30, fatPct: 30 }), /100%/);
  for (const activity of ['1', '1.55', '2.5']) {
    for (const sex of ['male', 'female']) {
      for (const goal of ['maintain', 'lose', 'gain']) {
        const defaultResult = nutrition.estimateBodyTargets({ ...profile, activity, sex, goal });
        assert.ok(defaultResult.targets.calories > 0 && defaultResult.targets.protein > 0 && defaultResult.targets.carbs > 0 && defaultResult.targets.fat > 0);
        const customResult = nutrition.estimateBodyTargets({ ...profile, activity, sex, goal }, customSplit);
        assert.equal(customResult.targets.calories, defaultResult.targets.calories);
        assert.equal(customResult.targets.protein, Math.round(customResult.targets.calories * 0.28 / 4));
        assert.equal(customResult.targets.carbs, Math.round(customResult.targets.calories * 0.42 / 4));
        assert.equal(customResult.targets.fat, Math.round(customResult.targets.calories * 0.30 / 9));
        assert.match(customResult.basis, /蛋白质 28%.*碳水 42%.*脂肪 30%/);
      }
    }
  }
  const presetResult = nutrition.estimateBodyTargets(profile, nutrition.MACRO_SPLIT_PRESETS.high_protein);
  assert.equal(presetResult.targets.protein, Math.round(presetResult.targets.calories * 0.30 / 4));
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

test('nutritionSuggestion does not adjust when activity is blank, non-positive, or non-finite', () => {
  const base = nutrition.defaultNutritionGoals;
  const qualifyingTraining = { qualifyingHighIntensity: true, dynamicNutrition: true, completed: 0, hasPlan: true, minutesUntilPlan: 45 };
  for (const activity of ['', '   ', '0', '-1.2', 'NaN', 'Infinity', 'abc']) {
    const result = nutrition.nutritionSuggestion(base, { ...profile, activity }, qualifyingTraining);
    assert.equal(result.adjusted, false, `activity=${JSON.stringify(activity)} should not adjust`);
    assert.equal(result.targets.calories, base.calories);
    assert.equal(result.targets.carbs, base.carbs);
  }
  const active = nutrition.nutritionSuggestion(base, { ...profile, activity: '1.375' }, qualifyingTraining);
  assert.equal(active.adjusted, true);
  assert.equal(active.targets.calories, base.calories + 100);
  assert.equal(active.targets.carbs, base.carbs + 25);

  const highActivity = nutrition.nutritionSuggestion(base, { ...profile, activity: '1.55' }, qualifyingTraining);
  assert.equal(highActivity.adjusted, false);
  assert.equal(highActivity.targets.calories, base.calories);
});

test('NutritionDialog guards progress bar widths against zero, negative, or non-finite goal denominators', () => {
  const { NutritionDialog } = loadNutritionRenderer();
  const renderWidths = (consumed, goals) => {
    const html = renderToStaticMarkup(React.createElement(NutritionDialog, {
      todayIso: '2026-12-02',
      initialDate: '2026-12-02',
      meals: [],
      commit: async () => {},
      nutritionGoals: goals,
      bodyProfile: profile,
      healthSummary: { nutrition: { targets: goals, reason: '基础目标' }, consumed, mealAdvice: '按正常餐次进食' },
      model: '',
      showNotice: () => {},
      openAiWithPrompt: () => {},
      createRecordId: () => 'meal-1',
      setNutritionGoals: () => {},
      setBodyProfile: () => {},
      saveMeals: async () => true,
      saveMessage: '',
      retry: () => {},
      todayMeals: [],
      dailyNutritionGoals: goals,
      nutritionTotal: consumed,
      nutritionAdvice: '今日建议',
      nutritionEstimate: null,
      nutritionBasis: '',
      setNutritionEstimate: () => {},
      calculateNutritionTarget: () => {},
      macroSplitDraft: { proteinPct: '20', carbsPct: '50', fatPct: '30' },
      macroPreset: 'balanced',
      macroSplitValidation: { valid: true, split: { proteinPct: 20, carbsPct: 50, fatPct: 30 }, sum: 100, error: '' },
      selectMacroPreset: () => {},
      updateMacroSplitField: () => {},
      trendWindow: 7,
      setTrendWindow: () => {},
      trendSummary: null,
      mealForm: { date: '2026-12-02', meal: '午餐', foods: '', protein: '', carbs: '', fat: '', calories: '' },
      setMealForm: () => {},
      nutritionBusy: false,
      nutritionEstimateNote: '',
      setNutritionEstimateNote: () => {},
      addMeal: async () => {},
      estimateMealNutrition: async () => {},
      aiReady: false,
    }));
    assert.doesNotMatch(html, /NaN%|Infinity%|width:-/);
    return [...html.matchAll(/style="width:([^"]+)"/g)].map(match => match[1]);
  };

  assert.deepEqual(
    renderWidths({ calories: 0, protein: 0, carbs: 0, fat: 0 }, { calories: 0, protein: 0, carbs: 0, fat: 0 }),
    ['0%', '0%', '0%', '0%'],
  );
  assert.deepEqual(
    renderWidths({ calories: 500, protein: 20, carbs: 50, fat: 10 }, { calories: 0, protein: -10, carbs: Number.NaN, fat: 0 }),
    ['0%', '0%', '0%', '0%'],
  );
  assert.deepEqual(
    renderWidths({ calories: 1000, protein: 150, carbs: -10, fat: 25 }, { calories: 2000, protein: 100, carbs: 200, fat: 50 }),
    ['50%', '100%', '0%', '50%'],
  );
});


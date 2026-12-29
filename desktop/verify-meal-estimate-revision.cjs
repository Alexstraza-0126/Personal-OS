const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

function dialogMock(options) {
  let cursor = 0;
  const slots = [];
  const hooks = {
    useLayoutEffect(sync) { sync(); },
    useRef(value) { const key = cursor++; return slots[key] ??= { current: value }; },
    useState(value) {
      const key = cursor++;
      if (!(key in slots)) slots[key] = value;
      return [slots[key], next => { slots[key] = typeof next === 'function' ? next(slots[key]) : next; }];
    },
  };
  const file = path.resolve(__dirname, '../modules/nutrition/renderer.tsx');
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const api = {};
  vm.runInNewContext(code, { exports: api, Error, require: spec => spec === 'react' ? hooks
    : spec.startsWith('./') && !spec.endsWith('.css') ? load(path.resolve(path.dirname(file), spec + '.ts')) : {} });
  return () => {
    cursor = 0;
    return api.useNutritionDialog({
      todayIso: '2026-12-20', initialDate: '2026-12-20', meals: [], createRecordId: () => 'new',
      healthSummary: { nutrition: { targets: {} }, consumed: { calories: 0 } },
      showNotice() {}, commit: async () => {}, ...options,
    });
  };
}
test('late estimates, local fallback and rejected estimates cannot replace an edit', async () => {
  for (const [foods, fail] of [['鸡蛋', false], ['鸡蛋', true], ['未知', true]]) {
    const pending = Promise.withResolvers();
    const render = dialogMock({ request: () => pending.promise });
    render().setMealForm({ ...render().mealForm, foods });
    const running = render().estimateMealNutrition();
    render().setMealForm({ ...render().mealForm, foods: '乙餐', calories: '78' });
    if (fail) pending.reject(new Error('离线'));
    else pending.resolve('{"calories":987,"protein":1,"carbs":2,"fat":3}');
    await running;
    assert.equal(render().mealForm.calories, '78');
    assert.equal(render().nutritionEstimateNote, '');
    assert.equal(render().nutritionBusy, false);
  }
});

test('submitting prevents a late reply from filling the next meal', async () => {
  const pending = Promise.withResolvers();
  const render = dialogMock({ request: () => pending.promise });
  render().setMealForm({ ...render().mealForm, foods: '鸡蛋' });
  const running = render().estimateMealNutrition();
  await render().addMeal({ preventDefault() {} });
  pending.reject(new Error('离线'));
  await running;
  assert.equal(render().mealForm.calories, '');
});

void test('editing during an estimate preserves the active trend window and macro draft', async () => {
  const pending = Promise.withResolvers();
  const render = dialogMock({ request: () => pending.promise });
  render().setMealForm({ ...render().mealForm, foods: '鸡蛋' });
  const running = render().estimateMealNutrition();
  render().setTrendWindow(14);
  render().updateMacroSplitField('proteinPct', '');
  render().setMealForm({ ...render().mealForm, foods: '午餐', calories: '78' });
  pending.resolve('{"calories":987,"protein":1,"carbs":2,"fat":3}');
  await running;
  const state = render();
  assert.equal(state.mealForm.calories, '78');
  assert.equal(state.trendSummary.windowDays, 14);
  assert.equal(state.macroSplitDraft.proteinPct, '');
  assert.equal(state.macroSplitValidation.valid, false);
});

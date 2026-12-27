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
test('the selected total and details change without moving today', () => {
  const render = dialogMock({
    meals: [{ id: 'one', date: '2026-12-20', calories: 11 }, { id: 'two', date: '2026-12-19', calories: 99 }],
    bodyProfile: { eligible: false }, nutritionGoals: { calories: 2000 },
  });
  assert.equal(render().selectedTotal.calories, 11);
  render().setMealForm({ ...render().mealForm, date: '2026-12-19' });
  assert.equal(render().selectedTotal.calories, 99);
  assert.equal(render().selectedMeals[0].id, 'two');
  assert.equal(render().todayMeals[0].id, 'one');
  render().setMealForm({ ...render().mealForm, date: '2026-12-18' });
  assert.equal(render().selectedMeals.length, 0);
  assert.equal(render().selectedTotal.calories, 0);
});

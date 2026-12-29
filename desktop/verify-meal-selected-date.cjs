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

void test('migrated partial days retain known totals and distinguish an unknown field from zero', async t => {
  const { PersonalOsStore } = require('./personal-os-store.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'partial-meal-'));
  const legacy = path.join(root, 'qishi-state.json');
  const date = '2026-12-19';
  const old = { id: 'partial', date, meal: '早餐', foods: '旧餐', calories: 99 };
  const full = { id: 'full', date, meal: '午餐', foods: '米饭', calories: 116, protein: 2.6, carbs: 25.9, fat: 0 };
  fs.writeFileSync(legacy, JSON.stringify({ meals: [old] }));
  const store = await new PersonalOsStore(path.join(root, 'test.sqlite')).open(legacy, {});
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const options = { initialDate: date, meals: store.readState().meals, bodyProfile: { eligible: false }, nutritionGoals: { calories: 2000 } };
  const render = dialogMock(options);
  assert.deepEqual({ ...render().selectedTotal }, { calories: 99, protein: null, carbs: null, fat: null });
  options.meals = [old, full];
  assert.deepEqual({ ...render().selectedTotal }, { calories: 215, protein: null, carbs: null, fat: null });
  options.meals = [{ ...old, protein: 0, fat: 0 }, full];
  assert.deepEqual({ ...render().selectedTotal }, { calories: 215, protein: 2.6, carbs: null, fat: 0 });
  assert.deepEqual(store.readState().meals, [old]);
  assert.deepEqual(JSON.parse(fs.readFileSync(legacy + '.pre-personal-os.bak', 'utf8')), { meals: [old] });
});

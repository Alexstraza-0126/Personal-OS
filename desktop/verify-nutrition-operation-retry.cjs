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
test('deletion failure survives goal success and duplicate retry clicks', async () => {
  const writes = [];
  const render = dialogMock({
    meals: [{ id: 'a' }],
    commit: async patch => { writes.push(patch); if (writes.length === 1) throw new Error('失败'); },
  });
  assert.equal(await render().saveMeals([], { kind: 'delete' }), false);
  render().setNutritionGoals({ calories: 2000 });
  await new Promise(setImmediate);
  assert.equal(render().failures.meals.label, '删除餐次');
  render().retry('meals');
  render().retry('meals');
  await new Promise(setImmediate);
  assert.equal(writes.length, 3);
  assert.equal(writes[2].meals.length, 0);
  assert.equal(render().failures.meals, undefined);
});
test('a failed correction is never replayed by the page after the row is cancelled', async () => {
  const attempts = [];
  const original = { id: 'a', foods: '鸡蛋' };
  const render = dialogMock({
    meals: [original],
    commit: async patch => { attempts.push(patch); throw new Error('离线'); },
  });
  const oldRetry = render().retry;
  const next = [{ ...original, foods: '已取消的更正' }];
  assert.equal(await render().saveMeals(next, { kind: 'correct' }), false);
  assert.equal(render().failures.meals, undefined);
  oldRetry('meals');
  render().retry('meals');
  await new Promise(setImmediate);
  assert.equal(attempts.length, 1);
});

test('a correction failure leaves an existing add retry and its original id intact', async () => {
  const attempts = [];
  const notices = [];
  const original = { id: 'a', foods: '鸡蛋' };
  let ids = 0;
  const render = dialogMock({
    meals: [original],
    createRecordId: () => 'new-' + ++ids,
    showNotice: text => notices.push(text),
    commit: async patch => { attempts.push(patch); if (attempts.length <= 2) throw new Error('离线'); },
  });
  render().setMealForm({ ...render().mealForm, foods: '豆浆' });
  await render().addMeal({ preventDefault() {} });
  assert.equal(render().failures.meals.label, '新增餐次');
  await render().saveMeals([{ ...original, foods: '已取消的更正' }], { kind: 'correct' });
  assert.equal(render().failures.meals.label, '新增餐次');
  render().retry('meals');
  render().retry('meals');
  await new Promise(setImmediate);
  assert.equal(attempts.length, 3);
  assert.deepEqual(attempts[2], attempts[0]);
  assert.equal(attempts[2].meals[0].foods, '鸡蛋');
  assert.equal(attempts[2].meals[1].id, 'new-1');
  assert.equal(ids, 1);
  assert.equal(render().mealForm.foods, '');
  assert.deepEqual(notices, ['这一餐已记录']);
  assert.equal(render().failures.meals, undefined);
});

test('retries target only the selected failed field', async () => {
  const keys = [];
  const render = dialogMock({ commit: async patch => {
    keys.push(Object.keys(patch)[0]);
    if (keys.length <= 2) throw new Error('离线');
  } });
  render().setNutritionGoals({ calories: 2100 });
  render().setBodyProfile({ age: '22' });
  await new Promise(setImmediate);
  render().retry('bodyProfile');
  render().retry('bodyProfile');
  await new Promise(setImmediate);
  assert.deepEqual(keys, ['nutritionGoals', 'bodyProfile', 'bodyProfile']);
  assert.ok(render().failures.nutritionGoals);
  assert.equal(render().failures.bodyProfile, undefined);
});

void test('retrying one field leaves the chosen macro preset, trends and other failures intact', async () => {
  const keys = [];
  const render = dialogMock({
    commit: async patch => {
      keys.push(Object.keys(patch)[0]);
      if (keys.length <= 2) throw new Error('离线');
    },
  });
  render().setNutritionGoals({ calories: 2000, protein: 90, carbs: 250, fat: 65 });
  render().setBodyProfile({ age: '21' });
  await new Promise(setImmediate);
  render().selectMacroPreset('high_protein');
  render().setTrendWindow(14);
  render().retry('bodyProfile');
  await new Promise(setImmediate);
  const state = render();
  assert.deepEqual(keys, ['nutritionGoals', 'bodyProfile', 'bodyProfile']);
  assert.equal(state.failures.bodyProfile, undefined);
  assert.equal(state.failures.nutritionGoals.label, '营养目标');
  assert.equal(state.macroPreset, 'high_protein');
  assert.equal(state.trendSummary.windowDays, 14);
});

void test('failed edits do not overwrite an imported snapshot when retried or edited again', async t => {
  const { PersonalOsStore } = require('./personal-os-store.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'nutrition-retry-'));
  const filename = path.join(root, 'test.sqlite');
  const open = () => new PersonalOsStore(filename).open(path.join(root, 'qishi-state.json'), {});
  let db = await open();
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const initial = {
    nutritionGoals: { calories: 2000, protein: 90, carbs: 250, fat: 60 },
    bodyProfile: { age: '22', weight: '65', height: '170', sex: 'male', goal: 'maintain', activity: '1.2', eligible: false },
    meals: [{ id: 'first', date: '2026-12-20', meal: '早餐', foods: '鸡蛋', calories: 70, protein: 6.3, carbs: 0.4, fat: 5.3 }],
  };
  db.savePatch(initial);
  const notices = [];
  let writes = 0;
  const options = { ...initial, showNotice: text => notices.push(text), commit: async patch => {
    if (++writes <= 3) throw new Error('离线');
    db.savePatch(patch);
  } };
  const render = dialogMock(options);
  render().setNutritionGoals({ ...initial.nutritionGoals, calories: 1900 });
  render().setBodyProfile({ ...initial.bodyProfile, weight: '66' });
  await render().saveMeals([], { kind: 'delete' });
  await new Promise(setImmediate);
  const next = {
    nutritionGoals: { ...initial.nutritionGoals, calories: 2300 },
    bodyProfile: { ...initial.bodyProfile, weight: '78' },
    meals: [{ ...initial.meals[0], id: 'imported' }],
  };
  const state = db.savePatch(next);
  for (const key of Object.keys(next)) options[key] = state[key];
  for (const key of Object.keys(next)) render().retry(key);
  await new Promise(setImmediate);
  assert.equal(writes, 3, 'no stale request may reach commit');
  assert.equal(render().nutritionGoals.calories, 1900);
  assert.equal(render().bodyProfile.weight, '66');
  render().setBodyProfile({ ...render().bodyProfile, age: '23' });
  await new Promise(setImmediate);
  assert.equal(writes, 3);
  render().adoptSaved('nutritionGoals');
  assert.equal(render().nutritionGoals.calories, 2300);
  assert.equal(render().bodyProfile.weight, '66');
  render().adoptSaved('bodyProfile');
  assert.equal(render().bodyProfile.weight, '78');
  assert.ok(render().failures.meals);
  assert.ok(notices.some(message => message.includes('变化')));
  db.close();
  db = await open();
  const reopened = db.readState();
  for (const [key, value] of Object.entries(next)) assert.deepEqual(reopened[key], value);
});

void test('recheck the original field when a retry waits behind another write', async () => {
  const writes = [];
  let unlock;
  const blocked = new Promise(resolve => { unlock = resolve; });
  const options = { nutritionGoals: { calories: 2000 }, bodyProfile: { weight: '65' },
    commit: async patch => {
      writes.push(Object.keys(patch)[0]);
      if (writes.length === 1) throw new Error('offline');
      if (writes.length === 2) await blocked;
    } };
  const render = dialogMock(options);
  render().setNutritionGoals({ calories: 1900 });
  await new Promise(setImmediate);
  render().setBodyProfile({ weight: '66' });
  render().retry('nutritionGoals');
  await new Promise(setImmediate);
  options.nutritionGoals = { calories: 2300 };
  render();
  unlock();
  await new Promise(setImmediate);
  assert.deepEqual(writes, ['nutritionGoals', 'bodyProfile']);
  assert.match(render().failures.nutritionGoals.message, /变化/);
});

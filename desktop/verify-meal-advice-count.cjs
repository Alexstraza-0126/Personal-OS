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
test('advice distinguishes an empty day, a zero entry and recorded energy', () => {
  const today = { date: '2026-12-20' };
  const earlier = { date: '2026-12-19' };
  assert.match(dialogMock({ meals: [earlier] })().nutritionAdvice, /还没有饮食记录/);
  assert.match(dialogMock({ meals: [earlier, today] })().nutritionAdvice, /已记录 1 餐.*热量/);
  const healthSummary = { nutrition: { targets: { protein: 90 } }, consumed: { calories: 200, protein: 5 } };
  assert.match(dialogMock({ meals: [today], healthSummary })().nutritionAdvice, /蛋白质进度/);
});

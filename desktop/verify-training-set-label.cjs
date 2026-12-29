const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { setLabel } = load(path.resolve(__dirname, '../modules/fitness/set-label.ts'));
test('show only observed RPE values in original set order', () => {
  const base = { reps: 8, weight: 40 };
  assert.deepEqual([{ ...base, rpe: 7 }, base, { ...base, rpe: 8.5 }].map(setLabel), [
    '8 次 × 40 kg · RPE 7', '8 次 × 40 kg', '8 次 × 40 kg · RPE 8.5',
  ]);
  assert.ok(!('rpe' in base));
});

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { hasWorkoutChanges, saveBeforeSwitch } = load(path.resolve(__dirname, '../modules/fitness/draft-switch.ts'));
test('switch only after a confirmed save of the current draft', async () => {
  const draft = { id: 'a', rawLog: '合成未提交' };
  assert.equal(hasWorkoutChanges(draft, JSON.stringify(draft)), false);
  assert.equal(hasWorkoutChanges(draft, '{}'), true);
  assert.equal(await saveBeforeSwitch(draft, () => draft, async () => false), false);
  await assert.rejects(saveBeforeSwitch(draft, () => draft, async () => { throw new Error('离线'); }), /离线/);
  assert.equal(await saveBeforeSwitch(draft, () => ({ ...draft, rawLog: '已更改' }), () => true), false);
  assert.equal(await saveBeforeSwitch(draft, () => draft, () => true), true);
});

test('the list and dashboard may refer to the same plan with different object snapshots', () => {
  const { openingCurrentPlan } = load(path.resolve(__dirname, '../modules/fitness/draft-switch.ts'));
  const listed = { id: 'a', title: '原计划', status: 'planned' };
  const current = { ...listed, title: '新标题' };
  const dashboard = { ...listed };
  assert.equal(openingCurrentPlan(current, dashboard), true);
  assert.equal(openingCurrentPlan(current, { ...listed, id: 'b' }), false);
  assert.equal(openingCurrentPlan(null, dashboard), false);
  assert.equal(hasWorkoutChanges(current, JSON.stringify(listed)), true);
});

void test('untouched generated plans and slot-prefilled plans recover even before their first save', () => {
  const mod = name => load(path.resolve(__dirname, '../modules/fitness', name + '.ts'));
  const { readWorkoutDraft, writeWorkoutDraft } = mod('workout-draft');
  const { persistedBaseline } = mod('draft-switch');
  const { slotPrefill } = mod('slot-prefill');
  const { exercise, normalizeWorkout } = mod('health');
  const values = new Map();
  const store = { setItem: (k, v) => values.set(k, v), getItem: k => values.get(k), removeItem: k => values.delete(k) };
  const suggested = normalizeWorkout({ id: 'new', title: '上肢 · 基础', date: '2026-12-22', startTime: '10:00',
    duration: 45, status: 'planned', exerciseEntries: ['卧推','划船','推举'].map((name, i) => exercise(name, i)) });
  for (const draft of [suggested, { ...suggested, ...slotPrefill({ date: '2026-12-23', startTime: '08:05', minutes: 30 }, 45) }]) {
    assert.equal(hasWorkoutChanges(draft, JSON.stringify(draft)), false);
    writeWorkoutDraft(draft, persistedBaseline(draft, []), store);
    const restored = readWorkoutDraft(undefined, [], store);
    assert.equal(restored.draft.title, draft.title);
    assert.equal(restored.draft.startTime, draft.startTime);
    assert.equal(restored.draft.exerciseEntries.length, 3);
    writeWorkoutDraft(draft, persistedBaseline(draft, [draft]), store);
    assert.equal(values.size, 0);
  }
});

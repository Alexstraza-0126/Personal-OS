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

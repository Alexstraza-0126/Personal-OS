const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { canSwitchMilestone } = load(path.resolve(__dirname, '../modules/personal-tools/milestone-switch.ts'));
test('a clean form needs no prompt, a changed form requires an explicit discard', () => {
  assert.equal(canSwitchMilestone(false, assert.fail), true);
  assert.equal(canSwitchMilestone(true, () => false), false);
  assert.equal(canSwitchMilestone(true, () => true), true);
});

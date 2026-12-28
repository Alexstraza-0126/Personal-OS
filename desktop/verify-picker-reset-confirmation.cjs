const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { confirmPickerReset } = load(path.resolve(__dirname, '../modules/personal-tools/confirm-reset.ts'));
test('cancel does not write and approval sends a single reset', () => {
  let writes = 0;
  const send = () => writes++;
  confirmPickerReset(4, message => {
    assert.match(message, /全部 4 个抽取项目及其候选项.*自建/);
    return false;
  }, send);
  assert.equal(writes, 0);
  confirmPickerReset(4, () => true, send);
  assert.equal(writes, 1);
});

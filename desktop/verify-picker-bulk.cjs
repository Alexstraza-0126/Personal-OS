const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { previewOptions } = load(path.resolve(__dirname, '../modules/personal-tools/bulk-options.ts'));
const { applyToolsCommand } = load(path.resolve(__dirname, '../modules/personal-tools/service.ts'));
test('bulk preview distinguishes duplicates and overflows, applies once without mutating the input', () => {
  const original = Array.from({ length: 48 }, (_, i) => String(i));
  const preview = previewOptions(original, '0\n甲\r\n 甲 \n\n乙\n丙');
  assert.deepEqual(Array.from(preview.rows, row => row.status), ['名单已有', '新增', '本批重复', '空行', '新增', '超限']);
  assert.equal(preview.additions.length, 2);
  const next = applyToolsCommand({ picker: [{ id: 'p', options: original }] },
    { type: 'setDrawOptions', id: 'p', options: preview.options }, assert.fail);
  assert.equal(next.picker[0].options.length, 50);
  assert.equal(original.length, 48);
  assert.equal(previewOptions([], 'a'.repeat(10001)).rows[0].status, '超限');
});

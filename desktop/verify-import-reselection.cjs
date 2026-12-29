const assert = require('node:assert/strict');
const test = require('node:test');
const file = require('node:fs').readFileSync(require.resolve('../app/page.tsx'), 'utf8');

test('selecting another backup revokes the previous preview, including cancel', async () => {
  let pending, busy, next;
  const basis = { current: null };
  const context = {
    window: { qishiDesktop: { importData: async () => {
      assert.equal(pending, null);
      assert.equal(basis.current, null);
      if (next instanceof Error) throw next;
      return next;
    } } },
    choosingBackup: false, backupImportLock: { current: false },
    backupToolsBasis: basis, setPendingImport: x => pending = x,
    setChoosingBackup: x => busy = x, showNotice() {},
    prepareBackup(data) {
      if (data === 'other course') throw Error('课程不一致');
      pending = data;
      basis.current = data;
    },
  };
  const choose = require('node:vm').runInNewContext(
    file.slice(file.indexOf('const importScheduleFile ='), file.indexOf('const backupSchedule =')) +
    '\nimportScheduleFile', context);
  for (const invalid of [new Error('bad JSON'), { ok: true, data: 'other course' }, { ok: false, canceled: true }]) {
    next = { ok: true, data: 'A' };
    await choose();
    assert.equal(pending, 'A');
    next = invalid;
    await choose();
    assert.equal(pending, null);
    assert.equal(basis.current, null);
    assert.equal(busy, false);
    next = { ok: true, data: 'C' };
    await choose();
    assert.equal(pending, 'C');
  }
});

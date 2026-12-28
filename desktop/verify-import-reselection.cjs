const assert = require('node:assert/strict');
const test = require('node:test');
const file = require('node:fs').readFileSync(require.resolve('../app/page.tsx'), 'utf8');

test('search uses the same leave guard for backup work and unsaved task edits', () => {
  const state = {
    modal: 'data', choosingBackup: true, importBusy: false, taskDraftDirty: true,
    useEffectEvent: callback => callback,
    setModal: modal => { state.modal = modal; },
    setTaskDraftDirty: dirty => { state.taskDraftDirty = dirty; },
    window: { confirm: assert.fail },
  };
  const guard = file.indexOf('const canLeaveDialog =');
  const search = file.indexOf('const openSearch =');
  const openSearch = require('node:vm').runInNewContext(
    file.slice(guard, file.indexOf('\n  };', guard) + 5) +
    file.slice(search, file.indexOf('\n  });', search) + 6) + '\nopenSearch', state);
  openSearch();
  assert.equal(state.modal, 'data');
  state.choosingBackup = false;
  state.importBusy = true;
  openSearch();
  assert.equal(state.modal, 'data');
  state.importBusy = false;
  openSearch();
  assert.equal(state.modal, 'search');
  state.modal = 'todos';
  state.window.confirm = () => false;
  openSearch();
  assert.equal(state.modal, 'todos');
  assert.equal(state.taskDraftDirty, true);
  state.window.confirm = () => true;
  openSearch();
  assert.equal(state.modal, 'search');
  assert.equal(state.taskDraftDirty, false);
});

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

const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PersonalOsStore } = require('./personal-os-store.cjs');

test('only a committed change invalidates the other window, never a stale write or receipt replay', async t => {
  const root = path.resolve(__dirname, '../work/agenda-windows', randomUUID());
  await fs.mkdir(root, { recursive: true });
  const handlers = new Map();
  const stores = [];
  t.after(async () => {
    for (const store of stores) store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  class TrackedStore extends PersonalOsStore {
    constructor(...args) { super(...args); stores.push(this); }
  }
  const windows = [1, 2].map(id => {
    const url = 'app://synthetic/';
    const messages = [];
    const webContents = {
      mainFrame: { url }, getURL: () => url, isDestroyed: () => false,
      send: (...args) => messages.push(args),
    };
    return { id, messages, webContents, isDestroyed: () => false };
  });
  const electron = {
    app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: {
      getAllWindows: () => windows,
      fromWebContents: sender => windows.find(item => item.webContents === sender),
    },
  };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron :
      name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name),
    __dirname, Error, process, Buffer, structuredClone, setTimeout, clearTimeout, URL, AbortController,
  });
  const read = handlers.get('qishi:state:load');
  const before = await read();
  const command = {
    id: randomUUID(), generation: before.profileGeneration, scope: 'tasks', issuedAt: Date.now(),
    expectedCalendarRevision: before.calendarRevision, baseTasks: before.tasks,
    patch: { tasks: [{ id: 'a', title: '合成任务', status: 'inbox' }] },
  };
  const commit = (index, value) => {
    const sender = windows[index].webContents;
    return handlers.get('qishi:agenda:commit')({ sender, senderFrame: sender.mainFrame }, value);
  };
  assert.equal((await commit(0, command)).ok, true);
  assert.equal(windows[0].messages.length, 0);
  assert.deepEqual(windows[1].messages, [['qishi:agenda:invalidated']]);
  assert.equal((await read()).tasks[0].title, '合成任务');
  assert.equal((await commit(0, command)).ok, true);
  const stale = await commit(1, { ...command, id: randomUUID(), patch: { tasks: [] } });
  assert.equal(stale.ok, false);
  assert.match(stale.message, /VERSION_CONFLICT/);
  assert.equal(windows[0].messages.length, 0);
  assert.equal(windows[1].messages.length, 1);
  assert.equal((await read()).tasks.length, 1);
});

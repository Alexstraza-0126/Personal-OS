const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { PersonalOsStore } = require('./personal-os-store.cjs');

void test('only a committed change invalidates the other window, never a stale write or receipt replay', async t => {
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
  const render = await taskBoardRenderer();
  const other = await openReceiver(before, read);
  t.after(other.close);
  assert.equal(other.receiver.studyTasks.length, 0);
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
  const created = await read();
  assert.equal(created.tasks[0].title, '合成任务');
  assert.equal(created.calendarRevision, before.calendarRevision);
  await other.fire('invalidated');
  assert.equal(other.receiver.studyTasks[0]?.title, '合成任务');
  assert.match(render(other.receiver.studyTasks), /<h3>合成任务<\/h3>/);
  const editing = other.receiver.studyTasks;
  assert.equal((await commit(0, command)).ok, true);
  const stale = await commit(1, { ...command, id: randomUUID(), patch: { tasks: [] } });
  assert.equal(stale.ok, false);
  assert.match(stale.message, /VERSION_CONFLICT/);
  assert.equal(windows[0].messages.length, 0);
  assert.equal(windows[1].messages.length, 1);
  assert.equal((await read()).tasks.length, 1);
  const update = { ...command, id: randomUUID(), baseTasks: created.tasks,
    patch: { tasks: [{ ...created.tasks[0], title: '合成任务已编辑' }] } };
  assert.equal((await commit(0, update)).ok, true);
  assert.equal((await read()).calendarRevision, before.calendarRevision);
  assert.equal(windows[1].messages.length, 2);
  other.receiver.modal = 'add';
  await other.fire('invalidated');
  assert.equal(other.receiver.studyTasks, editing);
  assert.match(other.receiver.notices.at(-1), /草稿已保留/);
  other.receiver.modal = null;
  await other.fire('focus');
  assert.equal(other.receiver.studyTasks[0]?.title, '合成任务已编辑');
  assert.match(render(other.receiver.studyTasks), /<h3>合成任务已编辑<\/h3>/);
  assert.equal(editing[0].title, '合成任务');
  const epoch = other.receiver.dataEpoch.current;
  await other.fire('focus');
  assert.equal(other.receiver.dataEpoch.current, epoch);
  assert.equal(other.receiver.notices.length, 1);
});

// Exercise the Home subscription and callback against the same isolated SQLite-backed bridge.
async function openReceiver(initial, loadState) {
  const ts = require('typescript');
  const page = await fs.readFile(path.join(__dirname, '../app/page.tsx'), 'utf8');
  const start = page.indexOf('const acceptWindowFacts = useEffectEvent(');
  const end = page.indexOf('const persistCore = async', start);
  assert.ok(start >= 0 && end > start);
  const { outputText } = ts.transpileModule(page.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const listeners = new Map();
  const ref = current => ({ current });
  const idle = ref(false);
  const events = {
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
  };
  let dispose;
  const receiver = {
    useEffectEvent: fn => fn, useEffect(fn) { dispose = fn(); },
    window: { ...events, clearTimeout, setTimeout, qishiDesktop: {
      loadState, agenda: { subscribe(fn) { listeners.set('invalidated', fn); return () => listeners.delete('invalidated'); } },
    } },
    document: { ...events, hidden: false }, hydrated: true, modal: null, view: 'tasks',
    importBusy: false, proposalBusy: false, chatBusy: false, taskCapture: null, pendingTaskAction: null,
    saveQueue: ref(Promise.resolve()), completionSaveLock: idle, courseMetadataLock: idle, courseImportLock: idle,
    profileGeneration: ref(initial.profileGeneration), calendarRevision: ref(initial.calendarRevision),
    unresolvedAgenda: idle, backupImportLock: idle, saveError: '', healthBasis: ref(initial.baseWellness),
    dataEpoch: ref(0), reviews: initial.reviews ?? [], studyTasks: initial.tasks ?? [],
    savedChat: ref({ basis: initial.baseChat }), notices: [],
    showNotice(message) { receiver.notices.push(message); },
    setStudyTasks(next) { receiver.studyTasks = next; },
  };
  vm.runInNewContext(outputText, receiver);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  return {
    receiver, close: () => dispose(),
    async fire(event) { listeners.get(event)(); await settle(); },
  };
}

async function taskBoardRenderer() {
  const ts = require('typescript');
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { load } = require('../tooling/module-dev/load-test-module.cjs');
  const root = path.resolve(__dirname, '../modules/tasks/components');
  const source = await fs.readFile(path.join(root, 'TaskBoard.tsx'), 'utf8');
  const scope = { exports: {}, require(name) {
    if (name === '@/components/ui/button') return { Button: 'button' };
    if (name === './TaskKnowledgeSource') return { TaskKnowledgeSource: () => null };
    if (name.endsWith('.mjs')) return require(path.resolve(root, name));
    if (name.startsWith('.')) return load(path.resolve(root, name + '.ts'));
    return require(name);
  } };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, scope);
  return tasks => renderToStaticMarkup(React.createElement(scope.exports.TaskBoard,
    { tasks, courses: [], events: [], filter: 'all', onDirty() {} }));
}

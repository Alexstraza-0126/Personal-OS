/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} }; modules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loaded);
  return loaded.exports;
}
const core = process.env.MEMORY_RUNTIME_PATH ? require(path.resolve(process.env.MEMORY_RUNTIME_PATH)) : loadTs(path.join(__dirname, '../lib/memory/index.ts'));
const { readMemoryContext } = loadTs(path.join(__dirname, '../lib/memory/context/index.ts'));
const { createMemoryClient } = loadTs(path.join(__dirname, '../lib/memory/memory-client.ts'));
const task = { category: 'task_preference', key: 'preferred_focus_minutes', value: 45, source: 'user_confirmed' };
const interaction = { category: 'interaction_preference', key: 'response_detail', value: 'standard', source: 'user_confirmed' };
const now = new Date().toISOString();
const options = snapshot => ({ userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });
async function fixture(t, packaged = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-memory-ui-'));
  const stores = [], handlers = new Map(), runtimePaths = [];
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { isPackaged: packaged, getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => false } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => {
      if (name === 'electron') return electron;
      if (name === './personal-os-store.cjs') return { PersonalOsStore: TrackedStore };
      if (name.endsWith('memory-core.cjs')) { runtimePaths.push(name); return core; }
      return require(name);
    }, __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  t.after(() => {
    stores.forEach(store => store.close());
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith('qishi-memory-ui-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const call = (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args);
  let bridge;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), {
    require: name => name === 'electron' ? { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { invoke: (name, ...args) => handlers.get(name)(null, ...args) }, webUtils: {} } : require(name),
  });
  await call('state:load');
  return { call, bridge, client: createMemoryClient(bridge.memory), store: stores[0], runtimePaths };
}

test('settings IPC returns empty disabled Memory without automatic saving or general-state exposure', async t => {
  const { client, store, call } = await fixture(t);
  const snapshot = await client.getSnapshot(); assert.equal(snapshot.enabled, false); assert.deepEqual(snapshot.memories, []);
  assert.equal(store.db.prepare('SELECT value FROM documents WHERE key=?').get(core.MEMORY_DOCUMENT_KEY), undefined);
  assert.equal('preferenceMemory' in await call('state:load'), false);
});
test('actual preload delegates confirmed create/edit/delete to the Core and preserves switches', async t => {
  const { client } = await fixture(t);
  let data = await client.getSnapshot(); data = await client.createMemory(task, options(data));
  const record = data.memories[0]; assert.equal(data.enabled, false); assert.equal(record.source, 'user_confirmed');
  data = await client.updateMemory(record.id, { source: 'user_confirmed', value: 60 }, options(data));
  assert.equal(data.memories[0].value, 60); assert.equal(data.memories[0].createdAt, record.createdAt);
  data = await client.deleteMemory(record.id, options(data)); assert.deepEqual(data.memories, []);
});
test('global and item disable affect Context reads while records stay visible to management', async t => {
  const { client } = await fixture(t);
  let data = await client.getSnapshot(); data = await client.createMemory(task, options(data));
  data = await client.setMemoryEnabled(true, options(data));
  assert.equal(readMemoryContext(data, { intent: 'schedule_planning', now }).preferences.length, 1);
  data = await client.disableMemory(data.memories[0].id, options(data));
  assert.equal(data.memories.length, 1); assert.equal(data.memories[0].enabled, false);
  assert.deepEqual(readMemoryContext(data, { intent: 'schedule_planning', now }).preferences, []);
  data = await client.updateMemory(data.memories[0].id, { source: 'user_confirmed', enabled: true }, options(data));
  data = await client.setMemoryEnabled(false, options(data)); assert.equal(data.memories[0].enabled, true);
  assert.deepEqual(readMemoryContext(data, { intent: 'schedule_planning', now }).preferences, []);
});
test('IPC rejects unconfirmed mutations and invalid data without changing saved state', async t => {
  const { client, bridge } = await fixture(t); const before = await client.getSnapshot();
  const refused = await bridge.memory.createMemory(task, { ...options(before), userConfirmed: false });
  assert.equal(refused.ok, false); assert.equal(refused.error.code, 'CONFIRMATION_REQUIRED');
  await assert.rejects(client.createMemory({ ...task, source: 'inferred' }, options(before)), error => error.code === 'INVALID_INPUT');
  await assert.rejects(client.createMemory({ ...task, value: 0 }, options(before)), error => error.code === 'INVALID_INPUT');
  assert.deepEqual(await client.getSnapshot(), before);
});
test('reviewed stale versions cannot be silently updated by the UI client or IPC', async t => {
  const { client } = await fixture(t);
  const initial = await client.getSnapshot(), created = await client.createMemory(task, options(initial));
  await assert.rejects(client.createMemory(interaction, options(initial)), error => error.code === 'VERSION_CONFLICT');
  const latest = await client.updateMemory(created.memories[0].id, { source: 'user_confirmed', value: 90 }, options(created));
  await assert.rejects(client.deleteMemory(created.memories[0].id, options(created)), error => error.code === 'VERSION_CONFLICT');
  assert.deepEqual(await client.getSnapshot(), latest);
});
test('concurrent IPC mutations serialize and one stale confirmation is rejected', async t => {
  const { bridge, client } = await fixture(t), initial = await client.getSnapshot();
  const results = await Promise.all([bridge.memory.createMemory(task, options(initial)), bridge.memory.createMemory(interaction, options(initial))]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(results.find(result => !result.ok).error.code, 'VERSION_CONFLICT');
  assert.equal((await client.getSnapshot()).memories.length, 1);
});
test('actual SQL failure returns a typed failure and preserves the last saved value', async t => {
  const { client, store } = await fixture(t), initial = await client.getSnapshot();
  const created = await client.createMemory(task, options(initial));
  const prepare = store.db.prepare;
  store.db.prepare = function (sql) { if (sql.startsWith('INSERT INTO documents')) throw new Error('injected disk failure'); return prepare.call(this, sql); };
  try { await assert.rejects(client.updateMemory(created.memories[0].id, { source: 'user_confirmed', value: 120 }, options(created)), error => error.code === 'STORAGE_ERROR'); }
  finally { store.db.prepare = prepare; }
  assert.deepEqual(await client.getSnapshot(), created);
});
test('Memory IPC does not change business records, Proposal state or Calendar revision', async t => {
  const { client, store, call } = await fixture(t);
  await call('state:save', { courses: [], chatHistory: [{ role: 'user', text: '不转为记忆' }], tasks: [{ id: 't1', title: '任务', status: 'inbox' }] });
  const before = store.readState(), models = store.listModels(), proposals = store.listProposals();
  let data = await client.getSnapshot(); data = await client.createMemory(task, options(data));
  data = await client.setMemoryEnabled(true, options(data)); data = await client.disableMemory(data.memories[0].id, options(data));
  await client.deleteMemory(data.memories[0].id, options(data));
  const after = store.readState(); delete after[core.MEMORY_DOCUMENT_KEY];
  assert.deepEqual(after, before); assert.deepEqual(store.listModels(), models); assert.deepEqual(store.listProposals(), proposals);
  assert.equal('preferenceMemory' in await call('state:load'), false);
});
test('preload exposes only the six management operations, with no SQL or restore capability', async t => {
  const { bridge } = await fixture(t);
  assert.deepEqual(Object.keys(bridge.memory).sort(), ['createMemory', 'deleteMemory', 'disableMemory', 'getSnapshot', 'setMemoryEnabled', 'updateMemory']);
});
test('packaged and development runtime paths use the build artifact without a compiler dependency', async t => {
  for (const packaged of [false, true]) {
    const { client, runtimePaths } = await fixture(t, packaged); await client.getSnapshot();
    assert.equal(runtimePaths.length, 1);
    assert.equal(runtimePaths[0], path.join(__dirname, '..', 'desktop-dist', 'memory-core.cjs'));
  }
});

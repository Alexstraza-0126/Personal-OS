/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const ts = require('typescript');
const { createRestartManager } = require('./dev-restart/restart-manager.cjs');
const { createDeveloperRestart } = require('./dev-restart/main-bridge.cjs');
const { attachRestartProtocol } = require('./dev-restart/supervisor.cjs');
const { PersonalOsStore } = require('./personal-os-store.cjs');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function fixture(options = {}, timeout = 1000) {
  const calls = [], packets = [];
  const manager = createRestartManager({
    publish: state => packets.push(state), check: packet => calls.push(['check', packet]),
    queues: () => [], hasPendingProposal: () => false,
    prepare: async () => { calls.push(['prepare']); }, closeStore: () => calls.push(['close']),
    closed: async () => { calls.push(['closed']); }, quit: () => calls.push(['quit']), ...options,
  }, { timeout });
  return { manager, calls, packets, ready: () => manager.respond({ requestId: manager.getState().requestId, status: 'ready', reasons: [] }) };
}

async function verify() {
  let test = fixture(); test.manager.request(); await test.ready();
  assert.deepEqual(test.calls.map(call => call[0]), ['check', 'prepare', 'close', 'closed', 'quit']);
  assert.deepEqual(test.packets.map(packet => packet.phase), ['checking', 'ready', 'closing', 'restarting']);
  console.log('PASS: idle restart handshake closes SQLite before authorizing relaunch');

  test = fixture(); const ai = deferred();
  const request = test.manager.run('qishi:ai-chat', () => ai.promise);
  test.manager.request(); await test.ready();
  assert.deepEqual(test.manager.getState().reasons, ['ai_request']); assert.equal(test.calls.length, 1);
  ai.resolve(); await request;
  assert.equal(test.manager.getState().phase, 'waiting'); // No automatic retry.
  test.manager.request(); await test.ready();
  console.log('PASS: active AI blocks restart and requires a fresh user request');

  test = fixture({ hasPendingProposal: () => true }); test.manager.request(); await test.ready();
  assert.deepEqual(test.manager.getState().reasons, ['proposal_pending']); assert.equal(test.calls.length, 1);
  const saved = deferred(); test = fixture({ queues: () => [saved.promise] });
  test.manager.request(); const closing = test.ready();
  await assert.rejects(test.manager.run('qishi:state:save', () => {}), /开发重启/);
  let backgroundRan = false;
  await test.manager.run('daily-review', () => { backgroundRan = true; }, true);
  assert.equal(backgroundRan, false);
  assert.equal(test.calls.length, 1); saved.resolve(); await closing;
  console.log('PASS: persisted pending Proposal blocks; saves drain and new IPC writes are gated');

  const failure = Promise.reject(new Error('disk full')); void failure.catch(() => {});
  test = fixture({ queues: () => [failure] }); test.manager.request(); await test.ready();
  assert.deepEqual(test.manager.getState().reasons, ['save_failed']); assert.equal(test.manager.isLocked(), false);
  test = fixture({ prepare: async () => { throw new Error('lost parent'); } }); test.manager.request(); await test.ready();
  assert.deepEqual(test.manager.getState().reasons, ['supervisor_unavailable']); assert.equal(test.calls.length, 1);
  test = fixture({ closeStore: () => { throw new Error('close failed'); } }); test.manager.request(); await test.ready();
  assert.deepEqual(test.manager.getState().reasons, ['storage_error']); assert.equal(test.calls.some(call => call[0] === 'quit'), false);
  console.log('PASS: save/parent/SQLite failures preserve waiting state without restarting');

  test = fixture({}, 10); test.manager.request(); await pause(25);
  assert.deepEqual(test.manager.getState().reasons, ['renderer_unavailable']); await test.ready(); assert.equal(test.calls.length, 1);
  const draining = deferred(); test = fixture({ queues: () => [draining.promise] }, 10);
  test.manager.request(); const late = test.ready(); await pause(25); draining.resolve(); await late;
  assert.equal(test.calls.length, 1); assert.equal(test.manager.isLocked(), false);
  const reloaded = deferred(); test = fixture({ queues: () => [reloaded.promise] });
  test.manager.request(); const revoked = test.ready();
  await test.manager.respond({ requestId: test.manager.getState().requestId, status: 'waiting', reasons: ['renderer_unavailable'] });
  reloaded.resolve(); await revoked; assert.equal(test.calls.length, 1);
  test = fixture(); test.manager.request(); const stale = test.manager.getState().requestId;
  test.manager.cancel(); test.manager.request();
  await test.manager.respond({ requestId: stale, status: 'ready', reasons: [] });
  await test.manager.respond({ requestId: test.manager.getState().requestId, status: 'ready', reasons: ['chat_draft'] });
  assert.equal(test.manager.getState().phase, 'checking'); test.manager.cancel();
  console.log('PASS: deadlines/cancel/stale or malformed reports cannot close the store');

  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync(path.join(__dirname, 'dev-restart/renderer-readiness.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(compiled, { exports });
  const value = { aiBusy: false, proposalPending: false, editorOpen: false, unsavedInput: false,
    operationBusy: false, loaded: true, saveFailed: false, chatDraft: '', queues: [Promise.resolve()] };
  const check = (changes, preserveChatDraft = false, deps = {}) => exports.checkRendererReadiness({ requestId: 'test', preserveChatDraft },
    { read: () => ({ ...value, ...changes }), settleEffects: async () => {}, preserveDraft: () => {}, active: () => true, ...deps });
  assert.equal((await check({})).status, 'ready');
  for (const [field, reason] of [['aiBusy', 'ai_request'], ['proposalPending', 'proposal_pending'], ['editorOpen', 'editor_open'],
    ['unsavedInput', 'unsaved_input'], ['operationBusy', 'operation_busy'], ['saveFailed', 'save_failed']]) {
    assert.equal((await check({ [field]: true })).reasons[0], reason);
  }
  assert.equal((await check({ chatDraft: 'unsent' })).reasons[0], 'chat_draft');
  let draft;
  assert.equal((await check({ chatDraft: 'keep' }, true, { preserveDraft: text => { draft = text; } })).status, 'ready');
  assert.equal(draft, 'keep');
  assert.equal((await check({ chatDraft: 'keep' }, true, { preserveDraft: () => { throw new Error('quota'); } })).reasons[0], 'save_failed');
  assert.equal((await check({}, false, { active: () => false })).status, 'waiting');
  let reads = 0; const newer = Promise.resolve();
  assert.equal((await check({}, false, { read: () => ({ ...value, queues: [++reads > 1 ? newer : value.queues[0]] }) })).status, 'ready');
  assert.ok(reads >= 4);
  console.log('PASS: renderer protects drafts/editors/AI/Proposal, verifies explicit draft save and drains changing queues');

  const parent = new EventEmitter(); parent.env = { QISHI_DEV_RESTART_SESSION: 'session' }; parent.connected = true;
  parent.send = (packet, callback) => { callback(); if (packet.kind === 'dev-restart:prepare') queueMicrotask(() => parent.emit('message', { ...packet, kind: 'dev-restart:prepared' })); };
  const handlers = new Map(), frame = { url: 'http://localhost:5173/' };
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false, send() {} });
  const bridge = createDeveloperRestart({ app: { quit() {} }, ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    process: parent, url: frame.url, queues: () => [], hasPendingProposal: () => false, closeStore() {} });
  bridge.attach({ webContents: contents, isDestroyed: () => false });
  const handler = handlers.get('qishi:dev-restart:request');
  assert.throws(() => handler({ sender: {}, senderFrame: frame }), /main frame/);
  assert.throws(() => handler({ sender: contents, senderFrame: { url: frame.url } }), /main frame/);
  handler({ sender: contents, senderFrame: frame }); await bridge.respond({ requestId: bridge.getState().requestId, status: 'ready', reasons: [] });
  const reloadBridge = createDeveloperRestart({ app: { quit() {} }, ipcMain: { handle() {} },
    process: parent, url: frame.url, queues: () => [], hasPendingProposal: () => false, closeStore() {} });
  reloadBridge.attach({ webContents: contents, isDestroyed: () => false }); reloadBridge.request();
  contents.emit('did-start-loading'); assert.equal(reloadBridge.getState().phase, 'waiting');
  console.log('PASS: developer bridge validates owning window, main frame and exact localhost URL');

  for (const developer of [false, true]) {
    let api;
    const listeners = new Map(), invoke = channel => channel;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), {
      process: { argv: developer ? ['--qishi-dev-restart'] : [] },
      require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, webUtils: {},
        ipcRenderer: { invoke, on: (name, callback) => listeners.set(name, callback), removeListener: name => listeners.delete(name) } }),
    });
    assert.equal(Boolean(api.devRestart), developer);
    if (developer) {
      assert.equal(api.devRestart.getState(), 'qishi:dev-restart:state');
      let received; const unsubscribe = api.devRestart.onCheck(packet => { received = packet; });
      const packet = { requestId: 'x' }; listeners.get('qishi:dev-restart:check')({ sender: 'private-event' }, packet);
      assert.equal(received, packet); unsubscribe(); assert.equal(listeners.size, 0);
    }
  }
  console.log('PASS: production preload omits restart API; dev subscriptions expose packets only and unsubscribe');

  const child = new EventEmitter(); child.connected = true; child.send = () => {};
  let protocol = attachRestartProtocol(child, 'session');
  child.emit('message', { kind: 'dev-restart:closed', session: 'session', requestId: 'x' });
  assert.equal(protocol.consume(0), false);
  protocol = attachRestartProtocol(child, 'session');
  for (const kind of ['dev-restart:prepare', 'dev-restart:closed']) child.emit('message', { kind, session: 'bad', requestId: 'x' });
  assert.equal(protocol.consume(0), false);
  protocol = attachRestartProtocol(child, 'session');
  for (const kind of ['dev-restart:prepare', 'dev-restart:closed']) child.emit('message', { kind, session: 'session', requestId: 'x' });
  assert.equal(protocol.consume(1), false);
  protocol = attachRestartProtocol(child, 'session');
  for (const kind of ['dev-restart:prepare', 'dev-restart:closed']) child.emit('message', { kind, session: 'session', requestId: 'y' });
  assert.equal(protocol.consume(0), true); assert.equal(child.listenerCount('message'), 0);
  console.log('PASS: only matched session/token and clean exit permit one supervised restart');

  const root = path.join(__dirname, '../work/phase-r2'); fs.mkdirSync(root, { recursive: true });
  const data = fs.mkdtempSync(path.join(root, 'sqlite-unit-'));
  const store = new PersonalOsStore(path.join(data, 'qishi-personal-os.sqlite'));
  await store.open(path.join(data, 'legacy.json'), { events: [], tasks: [], courses: [] });
  store.savePatch({ chatHistory: [{ role: 'user', text: 'R.2 saved' }] });
  test = fixture({ closeStore: () => store.close() }); test.manager.request(); await test.ready();
  assert.equal(store.db, null);
  await store.open(path.join(data, 'legacy.json'), {});
  assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  assert.equal(store.readState().chatHistory[0].text, 'R.2 saved'); store.close();
  console.log('PASS: real SQLite close/reopen preserves saved data and passes quick_check');
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

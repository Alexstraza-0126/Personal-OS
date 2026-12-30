/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createDiagnosticsService } = require('./dev-diagnostics/diagnostics-service.cjs');
const { registerDiagnosticsBridge } = require('./dev-diagnostics/ipc-bridge.cjs');
const { PersonalOsStore } = require('./personal-os-store.cjs');

function loadTs(name) {
  const exports = {}, code = ts.transpileModule(fs.readFileSync(path.join(__dirname, name), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports }); return exports;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

async function verify() {
  const root = path.join(__dirname, '../work/phase-r3'); fs.mkdirSync(root, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(root, 'diagnostics-fixture-'));
  const store = new PersonalOsStore(path.join(fixture, 'data.sqlite'));
  let initialized = false, paused = false, saved = 0, memory, proactive, clock = '2026-10-13T01:00:00.000Z';
  const processFixture = { pid: 42, versions: { electron: '43.3.0' }, connected: true, env: {} };
  const service = createDiagnosticsService({ now: () => clock, process: processFixture, runtimeDirectory: fixture,
    store: () => initialized ? store : undefined, paused: () => paused, resources: () => ({ memory, proactive, memoryLoaded: Boolean(memory), proactiveLoaded: Boolean(proactive) }),
    restart: () => ({ phase: 'idle', status: 'waiting', requestId: null, reasons: [] }), notify: () => { saved++; },
  });
  assert.equal(service.getSnapshot().data.sqlite, 'not_initialized');
  assert.equal(service.getSnapshot().services.memory.state, 'not_initialized');
  await store.open(path.join(fixture, 'legacy.json'), { events: [], tasks: [], courses: [] }); initialized = true;
  try {
    const before = store.db.prepare('SELECT total_changes() AS changes').get().changes;
    const records = store.db.prepare('SELECT * FROM documents ORDER BY key').all();
    memory = { getSnapshot: () => ({ enabled: true, memories: [{ value: 'private-memory-value' }] }) };
    proactive = { getSnapshot: () => ({ policy: { enabled: false }, suggestions: [{ title: 'private-suggestion-title' }] }) };
    fs.writeFileSync(path.join(fixture, 'memory-core.cjs'), 'fixture');
    const snapshot = service.getSnapshot();
    assert.equal(snapshot.data.mode, 'dev'); assert.equal(snapshot.data.database.source, 'explicit_directory');
    assert.equal(snapshot.data.database.path, fs.realpathSync(store.filename));
    assert.match(snapshot.data.database.identity, /^[a-f0-9]{16}$/);
    assert.equal(snapshot.data.database.schemaVersion, '5');
    const databaseIdentity = snapshot.data.database.identity;
    assert.equal(service.getSnapshot().data.database.identity, databaseIdentity);
    assert.equal(snapshot.data.sqlite, 'open'); assert.equal(snapshot.services.memory.enabled, true);
    assert.equal(snapshot.services.proactive.enabled, false); assert.equal(snapshot.services.memory.bundle, 'prepared');
    assert.equal(snapshot.services.proactive.bundle, 'missing');
    assert.equal(JSON.stringify(snapshot).includes('private-'), false);
    assert.equal(store.db.prepare('SELECT total_changes() AS changes').get().changes, before);
    assert.deepEqual(store.db.prepare('SELECT * FROM documents ORDER BY key').all(), records);
    paused = true; memory.getSnapshot = () => { throw new Error('Must not read during restart'); };
    assert.equal(service.getSnapshot().data.sqlite, 'paused'); assert.equal(service.getSnapshot().services.memory.state, 'paused');
    paused = false; assert.equal(service.getSnapshot().services.memory.state, 'error');
    service.observe('qishi:memory:snapshot', Promise.resolve({ ok: true })); await tick();
    assert.equal(service.getSnapshot().data.lastSavedAt, null);
    service.observe('qishi:state:save', Promise.resolve({ ok: true })); await tick();
    assert.equal(service.getSnapshot().data.lastSavedAt, clock); assert.equal(saved, 1);
    clock = '2026-10-13T01:01:00.000Z';
    service.observe('qishi:state:save', Promise.reject(new Error('disk full'))); await tick();
    assert.equal(service.getSnapshot().data.lastSaveStatus, 'failed'); assert.equal(service.getSnapshot().data.lastSavedAt, snapshot.capturedAt);
    service.observe('qishi:memory:create', Promise.resolve({ ok: false })); await tick();
    assert.equal(service.getSnapshot().data.lastSaveStatus, 'failed');
    processFixture.env = { QISHI_DEV_LAST_RESTART_AT: clock, QISHI_DEV_LAST_RESTART_REASON: 'user_requested' };
    assert.equal(service.getSnapshot().restart.lastRestartAt, clock);
    processFixture.env.QISHI_DEV_LAST_RESTART_AT = 'invalid'; assert.equal(service.getSnapshot().restart.lastRestartAt, null);
    store.close(); assert.equal(service.getSnapshot().data.sqlite, 'closed');
  } finally { store.close(); }
  console.log('PASS: real SQLite path/file identity is read-only and stable; business contents not exposed; paused reads skipped');
  console.log('PASS: only successful save confirmations update time; failures preserve last success; restart metadata validates session scope');

  let handler, notices = 0;
  const frame = { url: 'http://localhost:5173/' }, webContents = { mainFrame: frame, isDestroyed: () => false, send: () => { notices++; } };
  const bridge = registerDiagnosticsBridge({ ipcMain: { handle: (_name, callback) => { handler = callback; } }, url: frame.url,
    getSnapshot: () => ({ readonly: true }) });
  bridge.attach({ isDestroyed: () => false, webContents });
  assert.throws(() => handler({ sender: {}, senderFrame: frame }), /main frame/);
  assert.throws(() => handler({ sender: webContents, senderFrame: { url: frame.url } }), /main frame/);
  assert.deepEqual(handler({ sender: webContents, senderFrame: frame }), { readonly: true }); bridge.notify(); assert.equal(notices, 1);
  for (const developer of [false, true]) {
    let api; const listeners = new Map();
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), {
      process: { argv: developer ? ['--qishi-dev-diagnostics'] : [] },
      require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, webUtils: {}, ipcRenderer: {
        invoke: name => name, on: (name, listener) => listeners.set(name, listener), removeListener: name => listeners.delete(name),
      } }),
    });
    assert.equal(Boolean(api.devDiagnostics), developer);
    if (developer) {
      assert.equal(api.devDiagnostics.getSnapshot(), 'qishi:dev-diagnostics:snapshot');
      assert.equal(api.devDiagnostics.exportSummary({}), 'qishi:dev-diagnostics:export');
      let args; const off = api.devDiagnostics.onChanged((...values) => { args = values; });
      listeners.get('qishi:dev-diagnostics:changed')({ secret: 'IPC event' }); assert.deepEqual(args, []); off(); assert.equal(listeners.size, 0);
    }
  }
  console.log('PASS: owning main frame only; production preload hides API; event subscriptions expose no raw event and unsubscribe');

  const { createHmrObserver } = loadTs('dev-diagnostics/hmr-observer.ts');
  const events = new Map(), sent = [];
  const hot = { on: (name, callback) => events.set(name, callback), off: name => events.delete(name), send: (name, packet) => sent.push([name, packet]) };
  const observer = createHmrObserver(hot, () => clock);
  assert.equal(observer.getSnapshot().vite, 'connecting');
  events.get('qishi:diagnostics:pong')({ requestId: 'wrong' }); assert.equal(observer.getSnapshot().vite, 'connecting');
  events.get('qishi:diagnostics:pong')(sent[0][1]); assert.equal(observer.getSnapshot().vite, 'connected');
  const off = observer.subscribe(() => { throw new Error('subscriber failure'); });
  events.get('vite:beforeUpdate')(); assert.equal(observer.getSnapshot().hmr, 'updating');
  events.get('vite:afterUpdate')(); assert.equal(observer.getSnapshot().hmr, 'idle'); assert.equal(observer.getSnapshot().updateCount, 1);
  events.get('vite:error')(); assert.equal(observer.getSnapshot().hmr, 'error');
  events.get('vite:ws:disconnect')(); assert.equal(observer.getSnapshot().vite, 'disconnected');
  events.get('vite:ws:connect')(); assert.equal(observer.getSnapshot().vite, 'connected');
  events.get('vite:beforeFullReload')(); assert.equal(observer.getSnapshot().hmr, 'reloading');
  off(); observer.dispose(); assert.equal(events.size, 0);
  const plugin = loadTs('dev-diagnostics/vite-plugin.ts').developerDiagnosticsPlugin();
  let ping, pong = 0; plugin.configureServer({ ws: { on: (_name, callback) => { ping = callback; } } });
  const client = { send: () => { pong++; } }; ping({ requestId: 'valid' }, client); ping({ requestId: {} }, client); ping({ requestId: 'x'.repeat(81) }, client);
  assert.equal(pong, 1); assert.equal(plugin.apply, 'serve');
  console.log('PASS: existing HMR events and late connection handshake observed; errors/disconnect/reload tracked; observers cleaned; serve-only plugin');

  const handlers = new Map(), windows = [], required = [];
  class Window {
    constructor(options) { windows.push(options); this.webContents = { setWindowOpenHandler() {}, on() {} }; }
    once() {} loadFile() { return Promise.resolve(); }
  }
  const app = { isPackaged: true, requestSingleInstanceLock: () => true, setAppUserModelId() {}, on() {}, whenReady: () => Promise.resolve() };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => {
      if (name === 'electron') return { app, BrowserWindow: Window, ipcMain: { handle: (name, callback) => handlers.set(name, callback) } };
      if (name.startsWith('./dev-')) required.push(name);
      return require(name);
    }, __dirname, process: { connected: true, env: { QISHI_DESKTOP_DEV_URL: frame.url, QISHI_DEV_RESTART_SESSION: 'spoofed' } },
    URL, setTimeout() {}, setInterval: () => ({ unref() {} }),
  });
  await tick();
  assert.deepEqual(required, []); assert.equal([...handlers.keys()].some(name => name.startsWith('qishi:dev-')), false);
  assert.equal(windows[0].webPreferences.additionalArguments, undefined);
  console.log('PASS: packaged production ignores developer environment and never loads diagnostic/restart code or adds developer flags');

  const readOnlyChannels = [
    'qishi:state:load',
    'qishi:personal-tools:read',
    'qishi:calendar:planning-facts',
    'qishi:personal:models',
    'qishi:course-import:preview',
    'qishi:course-import:status',
    'qishi:personal:assignment-task:prepare',
    'qishi:personal:assignment-task:resolve',
    'qishi:memory:snapshot',
    'qishi:proactive:snapshot',
  ];
  const migratedWriteCases = [
    {
      channel: 'qishi:agenda:commit',
      success: () => Promise.resolve({ ok: true, calendarRevision: 2 }),
      failure: () => Promise.resolve({ ok: false, message: 'VERSION_CONFLICT' }),
    },
    {
      channel: 'qishi:personal-tools:execute',
      success: () => Promise.resolve({ ok: true, snapshot: {} }),
      failure: () => Promise.resolve({ ok: false, error: { code: 'VERSION_CONFLICT' } }),
    },
    {
      channel: 'qishi:personal-tools:import-backup',
      success: () => Promise.resolve({ result: { ok: true, snapshot: {} }, calendarRevision: 2, wellness: {} }),
      failure: () => Promise.resolve({ result: { ok: false, error: { code: 'VERSION_CONFLICT' } }, calendarRevision: 2, wellness: {} }),
    },
    {
      channel: 'qishi:course-import:apply',
      success: () => Promise.resolve({ courses: [], calendarRevision: 2, count: 1 }),
      failure: () => Promise.reject(new Error('conflict')),
    },
    {
      channel: 'qishi:personal:assignment-task:create',
      success: () => Promise.resolve({ created: true, task: { id: 'task_1' }, tasks: [], calendarRevision: 2 }),
      failure: () => Promise.reject(new Error('expired')),
    },
  ];
  for (const { channel, success, failure } of migratedWriteCases) {
    let channelClock = '2026-10-13T02:00:00.000Z', channelNotified = 0;
    const channelService = createDiagnosticsService({
      now: () => channelClock,
      process: processFixture,
      runtimeDirectory: fixture,
      store: () => undefined,
      paused: () => false,
      resources: () => ({ memory: undefined, proactive: undefined, memoryLoaded: false, proactiveLoaded: false }),
      restart: () => ({ phase: 'idle', status: 'waiting', requestId: null, reasons: [] }),
      notify: () => { channelNotified++; },
    });
    assert.equal(channelService.getSnapshot().data.lastSaveStatus, 'unobserved');
    assert.equal(channelService.getSnapshot().data.lastSavedAt, null);
    for (const readChannel of readOnlyChannels) {
      channelService.observe(readChannel, Promise.resolve({ ok: true }));
    }
    await tick();
    assert.equal(channelService.getSnapshot().data.lastSaveStatus, 'unobserved');
    assert.equal(channelService.getSnapshot().data.lastSavedAt, null);
    assert.equal(channelNotified, 0);

    channelService.observe(channel, success());
    await tick();
    assert.equal(channelService.getSnapshot().data.lastSaveStatus, 'confirmed', `${channel} should confirm save`);
    assert.equal(channelService.getSnapshot().data.lastSavedAt, '2026-10-13T02:00:00.000Z', `${channel} should update lastSavedAt`);
    assert.equal(channelNotified, 1, `${channel} should notify on confirmed save`);

    channelClock = '2026-10-13T02:05:00.000Z';
    channelService.observe(channel, failure());
    await tick();
    assert.equal(channelService.getSnapshot().data.lastSaveStatus, 'failed', `${channel} should mark failed save`);
    assert.equal(channelService.getSnapshot().data.lastSavedAt, '2026-10-13T02:00:00.000Z', `${channel} failure should preserve prior lastSavedAt`);
    assert.equal(channelNotified, 2, `${channel} should notify on failed save`);
  }
  console.log('PASS: migrated authoritative write channels update save diagnostics on success/failure while read-only channels stay ignored');

  const devHandlers = new Map(), devWindows = [], observedInMain = [];
  const devFrame = { url: frame.url };
  class DevWindow {
    static fromWebContents() { return null; }
    static getAllWindows() { return devWindows; }
    constructor(options) {
      devWindows.push(this);
      this.id = devWindows.length;
      this.options = options;
      this.webContents = {
        mainFrame: devFrame,
        getURL: () => devFrame.url,
        isDestroyed: () => false,
        setWindowOpenHandler() {},
        on() {},
        send() {},
      };
    }
    isDestroyed() { return false; }
    once() {}
    loadURL() { return Promise.resolve(); }
    loadFile() { return Promise.resolve(); }
  }
  const devApp = {
    isPackaged: false,
    getPath: () => fixture,
    requestSingleInstanceLock: () => true,
    setAppUserModelId() {},
    on() {},
    whenReady: () => Promise.resolve(),
    quit() {},
    exit() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => {
      if (name === 'electron') {
        return {
          app: devApp,
          BrowserWindow: DevWindow,
          dialog: {},
          ipcMain: { handle: (channel, callback) => devHandlers.set(channel, callback) },
          net: {},
          Notification: { isSupported: () => false },
          safeStorage: { isEncryptionAvailable: () => false },
          shell: {},
        };
      }
      if (name === './dev-diagnostics/diagnostics-service.cjs') {
        return {
          createDiagnosticsService: deps => {
            const inner = createDiagnosticsService(deps);
            return {
              ...inner,
              observe: (channel, promise) => {
                observedInMain.push(channel);
                return inner.observe(channel, promise);
              },
            };
          },
        };
      }
      return require(name);
    },
    __dirname,
    process: {
      pid: 42,
      platform: process.platform,
      versions: { node: process.versions.node },
      connected: true,
      env: { QISHI_DESKTOP_DEV_URL: devFrame.url, QISHI_DEV_RESTART_SESSION: 'synthetic-session' },
      on() {},
      removeListener() {},
    },
    URL,
    setTimeout() {},
    setInterval: () => ({ unref() {} }),
  });
  await tick();
  const readDevSnapshot = () => devHandlers.get('qishi:dev-diagnostics:snapshot')({ sender: devWindows[0].webContents, senderFrame: devFrame });
  assert.equal(readDevSnapshot().data.lastSaveStatus, 'unobserved');
  for (const readChannel of ['qishi:personal-tools:read', 'qishi:course-import:preview']) {
    await assert.rejects(() => devHandlers.get(readChannel)({}));
    await tick();
    assert.equal(observedInMain.includes(readChannel), true, `${readChannel} should route through handleApplicationIpc`);
    assert.equal(readDevSnapshot().data.lastSaveStatus, 'unobserved', `${readChannel} must remain ignored`);
  }
  for (const { channel } of migratedWriteCases) {
    assert.equal(devHandlers.has(channel), true, `${channel} must be registered in main.cjs`);
    await assert.rejects(() => devHandlers.get(channel)({}));
    await tick();
    assert.equal(observedInMain.includes(channel), true, `${channel} should route through handleApplicationIpc to diagnosticsService.observe`);
  }
  assert.equal(readDevSnapshot().data.lastSaveStatus, 'failed', 'migrated write channels routed via main.cjs must transition diagnostics away from unobserved');
  console.log('PASS: desktop/main.cjs routes all migrated authoritative write channels through handleApplicationIpc to diagnostics observer');
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

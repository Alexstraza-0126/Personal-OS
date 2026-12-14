/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { captureRuntimeIdentity } = require('./dev-diagnostics/build-identity.cjs');
const { formatDiagnosticSummary, createDiagnosticExporter } = require('./dev-diagnostics/diagnostic-export.cjs');
const { registerDiagnosticsBridge } = require('./dev-diagnostics/ipc-bridge.cjs');
const { createRestartManager } = require('./dev-restart/restart-manager.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function verify() {
  const output = path.join(__dirname, '../work/phase-r4'); fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'export-fixture-'));
  fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ version: '1.24.0' }));
  const files = ['main.cjs', 'preload.cjs', 'personal-os-store.cjs', 'calendar-domain.mjs', 'memory-core.cjs', 'proactive-core.cjs'];
  for (const file of files) fs.writeFileSync(path.join(fixture, file), `original ${file}`);
  const time = '2026-10-13T01:00:00.000Z', before = captureRuntimeIdentity(fixture, fixture, time);
  assert.equal(before.version, '1.24.0'); assert.match(before.fingerprint, /^[a-f0-9]{16}$/);
  assert.ok(Object.isFrozen(before));
  const fingerprint = before.fingerprint;
  fs.appendFileSync(path.join(fixture, 'preload.cjs'), 'changed');
  assert.equal(before.fingerprint, fingerprint); assert.notEqual(captureRuntimeIdentity(fixture, fixture).fingerprint, fingerprint);
  assert.equal(captureRuntimeIdentity(fixture, path.join(fixture, 'missing')).fingerprint, null);
  console.log('PASS: runtime identity labels startup files; immutable capture, changed files change next identity, missing bundle reported unknown');

  const privateText = 'PRIVATE-calendar-task-chat-memory', privatePath = 'X:\\synthetic\\PRIVATE-user\\qishi.sqlite';
  const snapshot = { capturedAt: time, build: { mode: 'dev', runtime: before },
    runtime: { version: '43.3.0', nodeVersion: '24.19.0', platform: 'win32', supervisorConnected: true, env: privateText },
    data: { mode: 'dev', database: { source: 'isolated_workspace', path: privatePath, identity: '1234567890abcdef', identityBasis: 'filesystem_file_id' }, sqlite: 'open', lastSaveStatus: 'confirmed', lastSavedAt: time, path: privatePath },
    services: { memory: { state: 'ready', enabled: true, bundle: 'prepared', loaded: true, contents: privateText }, proactive: { state: 'not_initialized' } },
    restart: { current: { phase: 'waiting', reasons: [privateText], requestId: privateText }, lastReason: 'user_requested', lastRestartAt: time },
    events: [privateText], tasks: [privateText], chat: [privateText] };
  const input = { renderer: { version: '1.24.0', mode: 'dev', sessionId: 'a123456789abcdef', startedAt: time },
    agentAvailable: true, hmr: { vite: 'connected', hmr: 'idle', updateCount: 4, lastUpdatedAt: time },
    path: privatePath, report: privateText };
  const report = formatDiagnosticSummary(snapshot, input);
  assert.match(report, /Node: 24.19.0/); assert.match(report, /Runtime version: 1.24.0/);
  assert.match(report, /HMR update count: 4/); assert.match(report, /Last reason: user_requested/);
  assert.equal(report.includes('PRIVATE'), false); assert.equal(report.includes(fixture), false);
  // Poison every allowed field, not just unknown keys: no arbitrary strings can reach the document.
  const poison = value => value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, poison(item)])) : privatePath + '\n' + privateText;
  const poisoned = formatDiagnosticSummary(poison(snapshot), poison(input));
  assert.equal(poisoned.includes('PRIVATE'), false); assert.equal(poisoned.includes('C:'), false);
  for (const malformed of [undefined, null, false, [], 'arbitrary', { hmr: { updateCount: Infinity } }]) {
    assert.equal(formatDiagnosticSummary(malformed, malformed).includes('undefined'), false);
  }
  console.log('PASS: explicit field/value allowlist excludes all business contents, paths, env, raw errors and arbitrary renderer text');

  const destination = path.join(fixture, 'summary.md'); let dialogCalls = 0, paused = false, fail = false, cancel = false;
  const exporter = createDiagnosticExporter({ getSnapshot: () => snapshot, paused: () => paused, run: callback => callback(),
    showSaveDialog: async (owner, options) => { assert.equal(owner, 'owned-window'); assert.equal(options.defaultPath, 'Personal-OS-diagnostics.md'); dialogCalls++; return { canceled: cancel, filePath: destination }; },
    writeFile: async (...args) => { if (fail) throw new Error(privatePath); await fs.promises.writeFile(...args); },
  });
  assert.deepEqual(await exporter('owned-window', input), { status: 'saved' });
  assert.equal(fs.readFileSync(destination, 'utf8'), report);
  cancel = true; assert.deepEqual(await exporter('owned-window', input), { status: 'cancelled' });
  cancel = false; fail = true; assert.deepEqual(await exporter('owned-window', input), { status: 'failed' });
  fail = false; assert.deepEqual(await exporter('owned-window', input), { status: 'saved' });
  paused = true; assert.deepEqual(await exporter('owned-window', input), { status: 'busy' }); assert.equal(dialogCalls, 4);
  console.log('PASS: local UTF-8 Markdown export, cancel, disk failure without leaked path, retry and restart lock gate');

  let completeDialog, completeWrite, closed = false;
  const manager = createRestartManager({ publish() {}, check() {}, queues: () => [], hasPendingProposal: () => false,
    prepare: async () => {}, closeStore: () => { closed = true; }, closed: async () => {}, quit() {} });
  const pendingExporter = createDiagnosticExporter({ getSnapshot: () => snapshot, paused: manager.isLocked,
    run: callback => manager.run('qishi:dev-diagnostics:export', callback),
    showSaveDialog: () => new Promise(resolve => { completeDialog = resolve; }),
    writeFile: () => new Promise(resolve => { completeWrite = resolve; }),
  });
  const exporting = pendingExporter('owned-window', input); await tick();
  assert.deepEqual(await pendingExporter('owned-window', input), { status: 'busy' });
  const request = manager.request(), restarting = manager.respond({ requestId: request.requestId, status: 'ready', reasons: [] });
  await tick(); assert.equal(manager.getState().phase, 'ready'); assert.equal(closed, false);
  completeDialog({ canceled: false, filePath: destination }); await tick(); assert.equal(closed, false);
  completeWrite(); assert.deepEqual(await exporting, { status: 'saved' }); await restarting; assert.equal(closed, true);
  console.log('PASS: duplicate export does not open another dialog; existing restart waits for dialog AND file write before SQLite close');

  const handlers = new Map(), frame = { url: 'http://localhost:5173/' }, webContents = { mainFrame: frame };
  const owner = { isDestroyed: () => false, webContents }; let calls = 0;
  const bridge = registerDiagnosticsBridge({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, url: frame.url,
    getSnapshot: () => snapshot, exportSummary: (window, argument) => { assert.equal(window, owner); assert.equal(argument, input); calls++; return 'result'; } });
  bridge.attach(owner); const handler = handlers.get('qishi:dev-diagnostics:export');
  assert.throws(() => handler({ sender: {}, senderFrame: frame }, input), /main frame/);
  assert.throws(() => handler({ sender: webContents, senderFrame: { url: frame.url } }, input), /main frame/);
  frame.url = 'http://localhost:5173/elsewhere'; assert.throws(() => handler({ sender: webContents, senderFrame: frame }, input), /main frame/);
  frame.url = 'http://localhost:5173/'; assert.equal(handler({ sender: webContents, senderFrame: frame }, input), 'result'); assert.equal(calls, 1);
  console.log('PASS: export IPC only accepts owning dev main frame at exact URL; selected destination never supplied by renderer');
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

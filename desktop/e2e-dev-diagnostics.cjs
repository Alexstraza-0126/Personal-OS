/* oxlint-disable typescript/no-require-imports */
// Real Electron with isolated userData, original preload/IPC, dev HMR and static user mode.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { electronExecutable, stopElectron } = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'work/phase-r4');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch { /* Process / page starting. */ }
    await pause(100);
  }
  throw new Error('Diagnostics acceptance timed out');
}

async function verify() {
  fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'electron-fixture-')), data = path.join(fixture, 'dev-data');
  fs.mkdirSync(data);
  const bootstrap = path.join(fixture, 'bootstrap.cjs'), pidFile = path.join(fixture, 'electron.pid');
  const windowFile = path.join(fixture, 'window-lifecycle.json');
  const exportFile = path.join(fixture, 'diagnostic-summary.md'), dialogMode = path.join(fixture, 'dialog-mode');
  fs.writeFileSync(dialogMode, 'save');
  // Native chooser selection is stubbed; preload, authorization, formatting and disk writes are real.
  const bootstrapFor = directory => `const {app,dialog}=require('electron');app.setPath('userData',${JSON.stringify(directory)});app.setPath('sessionData',${JSON.stringify(directory)});
const windowEvents=[];app.on('browser-window-created',(_event,window)=>{
  const record=event=>{if(window.isDestroyed())return;const bounds=window.getBounds();
    windowEvents.push({event,pid:process.pid,visible:window.isVisible(),minimized:window.isMinimized(),bounds,
      workArea:require('electron').screen.getDisplayMatching(bounds).workArea,url:window.webContents.getURL()});
    require('node:fs').writeFileSync(${JSON.stringify(windowFile)},JSON.stringify(windowEvents));};
  record('created');for(const event of ['ready-to-show','show','hide'])window.on(event,()=>record(event));
  window.webContents.on('did-finish-load',()=>record('did-finish-load'));
});
const originalSave=dialog.showSaveDialog.bind(dialog);dialog.showSaveDialog=(owner,options)=>options?.title==='导出诊断摘要'
?Promise.resolve({canceled:require('node:fs').readFileSync(${JSON.stringify(dialogMode)},'utf8')==='cancel',filePath:${JSON.stringify(exportFile)}}):originalSave(owner,options);
require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});\n`;
  fs.writeFileSync(bootstrap, bootstrapFor(data));
  const store = await new PersonalOsStore(path.join(data, 'qishi-personal-os.sqlite')).open(path.join(data, 'legacy.json'), { events: [], tasks: [], courses: [], chatHistory: [] });
  store.savePatch({ events: [{ id: 'r3-calendar', title: 'R.3 保留日程', date: '2026-10-15', week: 7, day: 4, row: 3, startTime: '14:00', endTime: '15:00', note: '', completed: false }], chatHistory: [] }); store.close();
  assert.ok(process.env.PNPM_CLI, 'Installed pnpm CLI required; never install dependencies');
  const port = 15494, debugPort = 15495;
  let child = spawn(process.execPath, [process.env.PNPM_CLI, 'desktop:dev', `--remote-debugging-port=${debugPort}`, bootstrap], {
    cwd: root, env: { ...process.env, QISHI_DESKTOP_DEV_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let logs = '', browser, page, completed = false;
  const observe = process => { process.stdout.on('data', chunk => { logs += chunk; }); process.stderr.on('data', chunk => { logs += chunk; }); };
  observe(child);
  const reactFile = path.join(root, 'components/ai/AiEmptyState.tsx'), cssFile = path.join(root, 'app/globals.css');
  const originals = new Map([reactFile, cssFile].map(file => [file, fs.readFileSync(file)])), mutations = new Map();
  const write = (file, text) => { assert.ok(fs.readFileSync(file).equals(mutations.get(file) ?? originals.get(file)), 'Concurrent edit; stop acceptance'); fs.writeFileSync(file, text); mutations.set(file, fs.readFileSync(file)); };
  const restore = file => { if (!mutations.has(file)) return; assert.ok(fs.readFileSync(file).equals(mutations.get(file)), 'Concurrent edit; will not overwrite'); fs.writeFileSync(file, originals.get(file)); mutations.delete(file); };
  const errors = [];
  const attach = async developer => {
    await until(async () => (await fetch(`http://localhost:${debugPort}/json/version`, { signal: AbortSignal.timeout(1000) })).ok);
    browser = await chromium.connectOverCDP(`http://localhost:${debugPort}`); page = browser.contexts()[0].pages()[0];
    page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.qishiDesktop));
    // A working renderer/CDP screenshot does not prove that Windows displayed the native window.
    // First paint and did-finish-load may arrive in either order; wait for both.
    const windowEvents = await until(() => {
      const events = JSON.parse(fs.readFileSync(windowFile, 'utf8'));
      return events[0]?.pid === Number(fs.readFileSync(pidFile, 'utf8')) &&
        ['ready-to-show', 'show', 'did-finish-load'].every(name => events.some(event => event.event === name)) && events;
    });
    assert.ok(windowEvents.some(event => event.event === 'created' && !event.visible));
    assert.ok(windowEvents.some(event => event.event === 'ready-to-show'));
    assert.ok(windowEvents.some(event => event.event === 'show' && event.visible), 'Native Electron window must become visible');
    const loaded = windowEvents.at(-1);
    assert.ok(loaded?.visible && !loaded.minimized, 'Loaded renderer must have a visible, non-minimized native window');
    assert.equal(loaded.pid, Number(fs.readFileSync(pidFile, 'utf8')));
    const { bounds: b, workArea: d } = loaded;
    assert.ok(b.width > 0 && b.height > 0 && b.x < d.x + d.width && b.y < d.y + d.height && b.x + b.width > d.x && b.y + b.height > d.y, 'Window must intersect an attached display');
    console.log(`PASS: native ${developer ? 'development' : 'static'} window created, ready-to-show, visible and on-screen (pid ${loaded.pid})`);
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.locator('#ai-empty-title').waitFor();
    if (developer) {
      await page.getByRole('button', { name: '开发诊断', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-diagnostic="sqlite"]')?.textContent === '已连接' && document.querySelector('[data-diagnostic="vite"]')?.textContent === '已连接');
    }
  };
  const row = id => page.locator(`[data-diagnostic="${id}"]`);
  const closeWindow = async () => {
    if (browser?.isConnected()) { const session = await browser.newBrowserCDPSession(); void session.send('Browser.close').catch(() => {}); }
    await until(() => child.exitCode !== null, 15000); assert.equal(child.exitCode, 0);
  };
  try {
    await attach(true);
    await page.setViewportSize({ width: 1440, height: 920 });
    const initial = await page.evaluate(() => window.qishiDesktop.devDiagnostics.getSnapshot());
    assert.equal(initial.data.sqlite, 'open'); assert.equal(initial.data.database.source, 'explicit_directory');
    assert.equal(initial.data.database.path, fs.realpathSync(path.join(data, 'qishi-personal-os.sqlite')));
    assert.match(initial.data.database.identity, /^[a-f0-9]{16}$/);
    assert.equal(await row('database-path').textContent(), initial.data.database.path);
    assert.equal(await row('database-identity').textContent(), initial.data.database.identity);
    assert.equal(initial.services.memory.state, 'not_initialized');
    // E.8.1 AI Home reads the existing suggestion service when its preview mounts.
    await until(async () => (await page.evaluate(() => window.qishiDesktop.devDiagnostics.getSnapshot())).services.proactive.state === 'ready');
    assert.equal(initial.restart.lastRestartAt, null);
    assert.equal(initial.build.mode, 'dev'); assert.equal(initial.build.runtime.version, '1.24.0');
    assert.match(initial.build.runtime.fingerprint, /^[a-f0-9]{16}$/); assert.match(initial.runtime.nodeVersion, /^\d+\.\d+\.\d+$/);
    assert.equal(initial.runtime.platform, process.platform);
    assert.equal(await row('renderer-version').textContent(), '1.24.0');
    const rendererSession = await row('renderer-session').textContent(); assert.match(rendererSession, /^[a-f0-9]{16}$/);
    assert.equal(await row('agent').textContent(), 'Renderer 确定性模块可用');
    await page.screenshot({ path: path.join(output, 'diagnostics-1440x920.png') });
    await page.setViewportSize({ width: 1060, height: 700 });
    const panel = page.getByRole('region', { name: 'Developer Diagnostics', exact: true });
    const bounds = await panel.boundingBox(); assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1060 && bounds.y + bounds.height <= 700);
    await page.screenshot({ path: path.join(output, 'diagnostics-1060x700.png') });
    await page.setViewportSize({ width: 1440, height: 920 });
    console.log('PASS: real developer panel, Vite WebSocket, SQLite open, Memory lazy / AI Home suggestions ready; 1440/1060 layout fits');

    await page.getByRole('button', { name: '导出诊断摘要', exact: true }).click();
    await page.getByText('诊断摘要已保存到你选择的位置。', { exact: true }).waitFor();
    const exported = fs.readFileSync(exportFile, 'utf8');
    assert.match(exported, /# Personal OS/); assert.match(exported, /Runtime version: 1.24.0/);
    assert.ok(exported.includes(`Electron: ${initial.runtime.version}`)); assert.ok(exported.includes(`Renderer Vite session: ${rendererSession}`));
    for (const secret of [fixture, data, 'R.3 保留日程', 'r3-calendar', 'R.3 HMR 保留草稿']) assert.equal(exported.includes(secret), false);
    fs.copyFileSync(exportFile, path.join(output, 'diagnostic-summary.md'));
    fs.writeFileSync(dialogMode, 'cancel');
    await page.getByRole('button', { name: '导出诊断摘要', exact: true }).click();
    await page.getByText('已取消导出。', { exact: true }).waitFor();
    assert.equal(fs.readFileSync(exportFile, 'utf8'), exported); fs.writeFileSync(dialogMode, 'save');
    await page.screenshot({ path: path.join(output, 'diagnostics-export.png') });
    console.log('PASS: build/runtime fields and real local UTF-8 export through UI/IPC; native destination selection stubbed; redacted contents; cancel leaves file intact');

    await page.evaluate(async () => { await window.qishiDesktop.memory.getSnapshot(); await window.qishiDesktop.proactive.getSnapshot(); });
    await page.getByRole('button', { name: '刷新诊断', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-diagnostic="memory"]')?.textContent.includes('已初始化') && document.querySelector('[data-diagnostic="proactive"]')?.textContent.includes('总开关关闭'));
    assert.equal((await page.evaluate(() => window.qishiDesktop.devDiagnostics.getSnapshot())).services.proactive.enabled, false);
    const stateBefore = await page.evaluate(() => window.qishiDesktop.loadState());
    const beforeSave = (await page.evaluate(() => window.qishiDesktop.devDiagnostics.getSnapshot())).data.lastSavedAt;
    await pause(20);
    await page.evaluate(async () => {
      const current = await window.qishiDesktop.loadState();
      await window.qishiDesktop.saveState({ chatHistory: current.chatHistory, expectedCalendarRevision: current.calendarRevision });
    });
    await until(async () => (await page.evaluate(() => window.qishiDesktop.devDiagnostics.getSnapshot())).data.lastSavedAt !== beforeSave);
    await page.waitForFunction(() => document.querySelector('[data-diagnostic="save-status"]')?.textContent === '已确认成功');
    console.log('PASS: initialized Memory/Proactive enabled state is read-only; successful save confirmation updates panel');

    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill('R.3 HMR 保留草稿');
    await page.evaluate(() => { window.__r3Document = 'same-document'; });
    const countBefore = Number((await row('hmr').textContent()).match(/(\d+) 次更新/)[1]);
    write(reactFile, originals.get(reactFile).toString().replace('你好，今天想安排些什么？', '你好，开发诊断 HMR 验收。'));
    await page.getByRole('heading', { name: '你好，开发诊断 HMR 验收。', exact: true }).waitFor();
    write(cssFile, originals.get(cssFile).toString() + '\n/* R.3 temporary HMR acceptance probe */\n#ai-empty-title { color: rgb(21, 43, 65) !important; }\n');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#ai-empty-title')).color === 'rgb(21, 43, 65)');
    await until(async () => Number((await row('hmr').textContent()).match(/(\d+) 次更新/)[1]) >= countBefore + 2);
    assert.equal(await page.evaluate(() => window.__r3Document), 'same-document');
    assert.equal(await page.getByRole('textbox', { name: 'AI 消息', exact: true }).inputValue(), 'R.3 HMR 保留草稿');
    assert.notEqual(await row('hmr-updated').textContent(), '尚无记录');
    assert.equal(await row('renderer-session').textContent(), rendererSession);
    assert.deepEqual((await page.evaluate(() => window.qishiDesktop.devDiagnostics.getSnapshot())).build, initial.build);
    await page.screenshot({ path: path.join(output, 'diagnostics-hmr.png') });
    restore(cssFile); restore(reactFile);
    await page.getByRole('heading', { name: '你好，今天想安排些什么？', exact: true }).waitFor();
    console.log('PASS: React/CSS HMR works without navigation or draft loss; diagnostic update count/time are observed');

    await page.getByRole('button', { name: '开发 · 安全重启', exact: true }).click();
    await page.getByRole('button', { name: '检查并重启', exact: true }).click();
    await until(async () => (await page.evaluate(() => window.qishiDesktop.devRestart.getState())).phase === 'waiting');
    assert.equal(await row('restart-state').textContent(), '等待用户处理');
    assert.ok((await row('restart-blockers').textContent()).includes('chat_draft'));
    await page.getByRole('checkbox', { name: '保留聊天草稿并重启', exact: true }).check();
    const pidBefore = fs.readFileSync(pidFile, 'utf8');
    await page.getByRole('button', { name: '再次检查并重启', exact: true }).click();
    await until(() => fs.readFileSync(pidFile, 'utf8') !== pidBefore); await attach(true);
    const after = await page.evaluate(() => window.qishiDesktop.devDiagnostics.getSnapshot());
    assert.ok(after.restart.lastRestartAt); assert.equal(after.restart.lastReason, 'user_requested'); assert.equal(after.restart.current.phase, 'idle');
    assert.equal(after.data.sqlite, 'open');
    assert.deepEqual(after.data.database, initial.data.database);
    assert.notEqual(after.build.runtime.capturedAt, initial.build.runtime.capturedAt);
    assert.equal(await row('renderer-session').textContent(), rendererSession);
    assert.equal(await row('restart-reason').textContent(), '用户手动安全重启');
    assert.equal(await page.getByRole('textbox', { name: 'AI 消息', exact: true }).inputValue(), 'R.3 HMR 保留草稿');
    assert.deepEqual((await page.evaluate(() => window.qishiDesktop.loadState())).events, stateBefore.events);
    await page.getByRole('button', { name: '导出诊断摘要', exact: true }).click();
    await page.getByText('诊断摘要已保存到你选择的位置。', { exact: true }).waitFor();
    const afterReport = fs.readFileSync(exportFile, 'utf8');
    assert.match(afterReport, /Last reason: user_requested/); assert.equal(afterReport.includes('R.3 HMR 保留草稿'), false);
    fs.copyFileSync(exportFile, path.join(output, 'diagnostic-summary-after-restart.md'));
    await page.screenshot({ path: path.join(output, 'diagnostics-after-restart.png') });
    await closeWindow();
    await assert.rejects(fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(1000) }));
    console.log('PASS: diagnostics does not block controlled restart; last restart time/reason survive within launcher session; data/draft preserved');

    const userData = path.join(fixture, 'user-mode-data'); fs.mkdirSync(userData);
    // Keep clock-dependent demo course reminders out of this isolated window test.
    const staticStore = await new PersonalOsStore(path.join(userData, 'qishi-personal-os.sqlite')).open(path.join(userData, 'legacy.json'), { events: [], tasks: [], courses: [], chatHistory: [] });
    staticStore.close();
    fs.writeFileSync(bootstrap, bootstrapFor(userData));
    const env = { ...process.env }; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION; delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(electronExecutable(), [`--remote-debugging-port=${debugPort}`, bootstrap], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false, detached: process.platform === 'win32' }); observe(child);
    await attach(false);
    assert.equal(new URL(page.url()).protocol, 'file:');
    assert.equal(await page.evaluate(() => window.qishiDesktop.devDiagnostics), undefined);
    assert.equal(await page.getByRole('button', { name: '开发诊断', exact: true }).count(), 0);
    assert.equal(await page.getByRole('region', { name: 'Developer Diagnostics', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '导出诊断摘要', exact: true }).count(), 0);
    await page.screenshot({ path: path.join(output, 'static-user-mode.png') }); await closeWindow();
    assert.deepEqual(errors, []); completed = true;
    fs.writeFileSync(path.join(output, 'e2e-result.json'), JSON.stringify({ passed: true, errors, database: 'isolated fixtures only',
      devPanelVisible: true, staticUserModeHidden: true, hmrObserved: true, controlledRestartPreserved: true,
      nativeWindowVisibleAtStartup: true, nativeWindowVisibleAfterRestart: true, nativeStaticWindowVisible: true,
      buildIdentity: true, localExportRedacted: true, cancelPreservedFile: true, nativeDialogSelection: 'stubbed' }, null, 2));
    console.log('PASS: real static file/user mode has no diagnostics API/button/panel; no page errors');
  } finally {
    if (!completed) process.exitCode = 1;
    for (const file of originals.keys()) restore(file);
    if (child.exitCode === null) {
      if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
      if (browser?.isConnected()) { const session = await browser.newBrowserCDPSession(); void session.send('Browser.close').catch(() => {}); }
      await until(() => child.exitCode !== null, 5000).catch(() => {});
      if (child.exitCode === null) await stopElectron(child);
    }
    if (browser?.isConnected()) await browser.close().catch(() => {});
    fs.writeFileSync(path.join(output, 'desktop-runtime.log'), logs);
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

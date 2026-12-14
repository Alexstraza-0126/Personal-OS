/* oxlint-disable typescript/no-require-imports */
// Built UI + real preload/IPC/Core with a disposable SQLite fixture, no production data.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm'), http = require('node:http');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const buildRoot = path.resolve(process.env.PROACTIVE_UI_BUILD_ROOT || path.join(__dirname, '../desktop-dist'));
const core = require(path.join(buildRoot, 'proactive-core.cjs')), memory = require(path.join(buildRoot, 'memory-core.cjs'));
const checked = service => { const snapshot = service.getSnapshot(); return { userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } }; };
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-proactive-page-')), stores = [], handlers = new Map(), calls = {}, errors = [];
  let browser, server, failPolicy = false;
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} }, ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => false } }
      : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : name.endsWith('proactive-core.cjs') ? core : name.endsWith('memory-core.cjs') ? memory : require(name),
    __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  let bridge;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), {
    require: name => name === 'electron' ? { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } }, ipcRenderer: { invoke: (name, ...args) => handlers.get(name)(null, ...args) }, webUtils: {} } : require(name),
  });
  try {
    await bridge.loadState(); await bridge.saveState({ courses: [], tasks: [], events: [], chatHistory: [] });
    server = http.createServer((request, response) => {
      try {
        const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname), file = path.resolve(buildRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
        if (!file.startsWith(buildRoot + path.sep)) { response.writeHead(403); response.end(); return; }
        response.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' })[path.extname(file)] || 'application/octet-stream' }); response.end(fs.readFileSync(file));
      } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, timezoneId: 'Asia/Shanghai' }), page = await context.newPage();
    page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('proactiveFixtureCall', async (name, args) => {
      calls[name] = (calls[name] || 0) + 1;
      if (name === 'getStartup') return { enabled: false };
      if (name === 'aiChat') throw new Error('No Provider calls allowed');
      if (name === 'proactive.updatePolicy' && failPolicy) { failPolicy = false; return { ok: false, error: { code: 'STORAGE_ERROR', message: '模拟保存失败' } }; }
      const [scope, method] = name.split('.'); return method ? bridge[scope][method](...args) : bridge[name](...args);
    });
    await page.addInitScript(({ methods, proactive, memoryMethods }) => {
      window.qishiDesktop = Object.fromEntries(methods.map(name => [name, (...args) => window.proactiveFixtureCall(name, args)]));
      window.qishiDesktop.proactive = Object.fromEntries(proactive.map(name => [name, (...args) => window.proactiveFixtureCall(`proactive.${name}`, args)]));
      window.qishiDesktop.memory = Object.fromEntries(memoryMethods.map(name => [name, (...args) => window.proactiveFixtureCall(`memory.${name}`, args)]));
    }, { methods: Object.keys(bridge).filter(name => typeof bridge[name] === 'function'), proactive: Object.keys(bridge.proactive), memoryMethods: Object.keys(bridge.memory) });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('button', { name: '主动辅助', exact: true }).click();
    const settings = page.getByRole('region', { name: '主动辅助管理' });
    await settings.getByRole('switch', { name: '主动辅助总开关' }).waitFor();
    for (const name of ['主动辅助总开关', '任务截止提醒', '每日规划邀请']) assert.equal(await settings.getByRole('switch', { name, exact: true }).getAttribute('aria-checked'), 'false');
    for (const name of ['主动辅助总开关', '任务截止提醒', '每日规划邀请']) {
      await settings.getByRole('switch', { name, exact: true }).click(); assert.equal((await bridge.proactive.getSnapshot()).snapshot.suggestions.length, 0);
      await settings.getByRole('button', { name: '确认开启', exact: true }).click(); await page.waitForFunction(() => !document.querySelector('[aria-label="主动辅助管理"][aria-busy="true"]'));
    }
    const store = stores[0], service = core.createSuggestionService(core.createSqliteSuggestionStore(store.db));
    const now = new Date().toISOString(), deadline = new Date(Date.parse(now) + 36 * 3600000).toISOString();
    const tasks = ['ignore', 'snooze', 'start'].map(id => ({ id, title: `${id} 复习任务`, status: 'inbox', dueAt: deadline, source: 'manual', estimatedMinutes: 30, remainingMinutes: 30 }));
    await bridge.saveState({ tasks });
    for (const task of tasks) service.createSuggestion({ type: 'task_risk', topicKey: `task-risk:${task.id}`, episodeKey: deadline, taskId: task.id, deadline,
      title: `${task.id} 复习任务`, description: '截止临近，尚未安排时间。', expiresAt: deadline, priority: 'attention', dedupeKey: `task-risk:${task.id}:${deadline}`,
      taskRiskBasis: { source: 'desktop', timeZone: 'Asia/Shanghai', capturedAt: now, calendarRevision: store.getRevision(), taskRevision: 1 } }, checked(service));
    await page.reload(); await page.getByRole('button', { name: '主动建议', exact: true }).click();
    const center = page.getByRole('region', { name: '主动建议中心' }); await center.getByRole('article', { name: 'ignore 复习任务' }).waitFor();
    for (const [width, height] of [[1440, 920], [1060, 700], [940, 700]]) {
      await page.setViewportSize({ width, height }); const card = center.getByRole('article', { name: 'start 复习任务' });
      await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity));
      assert.equal(await card.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
      if (process.env.PROACTIVE_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.PROACTIVE_SCREENSHOT_DIR, `suggestions-${width}.png`) });
    }
    const ignoreItem = service.listSuggestions().find(item => item.taskId === 'ignore');
    service.updateSuggestion(ignoreItem.id, { description: '更新后的截止事实。' }, checked(service));
    await center.getByRole('article', { name: 'ignore 复习任务' }).getByRole('button', { name: '忽略', exact: true }).click();
    await center.getByRole('alert').waitFor(); assert.equal(service.getSuggestion(ignoreItem.id).status, 'new');
    await center.getByRole('button', { name: '重新载入', exact: true }).click(); await center.getByText('更新后的截止事实。', { exact: true }).waitFor();
    await center.getByRole('article', { name: 'ignore 复习任务' }).getByRole('button', { name: '忽略', exact: true }).click();
    await center.getByRole('article', { name: 'ignore 复习任务' }).waitFor({ state: 'detached' });
    await center.getByRole('article', { name: 'snooze 复习任务' }).getByRole('button', { name: '稍后提醒' }).click();
    await center.getByRole('button', { name: '保存稍后时间' }).click(); await center.getByRole('article', { name: 'snooze 复习任务' }).waitFor({ state: 'detached' });
    assert.equal(service.listSuggestions().find(item => item.taskId === 'snooze').status, 'snoozed');
    await center.getByRole('button', { name: '已处理与保留记录' }).click(); await center.getByText('已忽略', { exact: true }).waitFor(); await center.getByText('稍后处理', { exact: true }).waitFor();
    await center.getByRole('button', { name: '待处理', exact: true }).click(); await center.getByRole('article', { name: 'start 复习任务' }).getByRole('button', { name: '查看', exact: true }).click();
    await center.getByText(/开始处理会重新核对/).waitFor();
    const beforeMessages = (await bridge.loadState()).chatHistory;
    await center.getByRole('article', { name: 'start 复习任务' }).getByRole('button', { name: '开始处理', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'AI 消息', exact: true }); await input.waitFor(); assert.match(await input.inputValue(), /start 复习任务/);
    assert.equal(service.listSuggestions().find(item => item.taskId === 'start').status, 'accepted'); assert.equal(store.db.prepare('SELECT count(*) AS n FROM plan_proposals').get().n, 0);
    assert.deepEqual((await bridge.loadState()).chatHistory, beforeMessages); assert.equal(calls.aiChat || 0, 0); assert.equal(calls['proactive.preparePlanning'], 1);
    if (process.env.PROACTIVE_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.PROACTIVE_SCREENSHOT_DIR, 'planning-handoff-940.png') });
    // The user sends the prepared request through the existing flow; only a pending Proposal may be created.
    await input.fill('帮我安排明天09:00-12:00复习半导体物理，持续30分钟'); await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByRole('region', { name: '待确认安排', exact: true }).waitFor();
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM plan_proposals WHERE status='pending'").get().n, 1);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM calendar_blocks').get().n, 0);
    await page.getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('button', { name: '主动辅助', exact: true }).click();
    await settings.getByRole('switch', { name: '任务截止提醒', exact: true }).click(); await settings.getByText('授权设置已保存。', { exact: true }).waitFor();
    assert.equal((await bridge.proactive.getSnapshot()).snapshot.policy.scenarios.task_risk, false);
    assert.equal(await settings.getByRole('switch', { name: '任务截止提醒', exact: true }).getAttribute('aria-checked'), 'false');
    failPolicy = true; await settings.getByRole('switch', { name: '主动辅助总开关', exact: true }).click(); await settings.getByRole('alert').waitFor();
    assert.equal((await bridge.proactive.getSnapshot()).snapshot.policy.enabled, true);
    if (process.env.PROACTIVE_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.PROACTIVE_SCREENSHOT_DIR, 'settings-save-error-940.png') });
    await settings.getByRole('switch', { name: '主动辅助总开关', exact: true }).click(); await settings.getByText('主动辅助已关闭，记录已保留。', { exact: true }).waitFor();
    assert.equal((await bridge.proactive.getSnapshot()).snapshot.policy.enabled, false);
    assert.equal(await settings.getByRole('switch', { name: '主动辅助总开关', exact: true }).getAttribute('aria-checked'), 'false');
    assert.deepEqual(errors, []); console.log(JSON.stringify({ passed: 'UI display, ignore, snooze, authorization, manual handoff, pending Proposal, failure recovery, 3 desktop sizes', calls, screenshots: process.env.PROACTIVE_SCREENSHOT_DIR || null }, null, 2));
  } finally {
    if (browser) await browser.close(); if (server) await new Promise(resolve => server.close(resolve)); stores.forEach(store => store.close());
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith('qishi-proactive-page-')); fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

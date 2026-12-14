/* oxlint-disable typescript/no-require-imports */
// Real built settings UI + actual preload/IPC + built Core, using isolated SQLite only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} }; modules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => name.startsWith('.') ? loadTs(path.resolve(path.dirname(filename), `${name}.ts`)) : require(name), loaded);
  return loaded.exports;
}
const { readMemoryContext } = loadTs(path.join(__dirname, '../lib/memory/context/index.ts'));
const buildRoot = path.resolve(process.env.MEMORY_UI_BUILD_ROOT || path.join(__dirname, '../desktop-dist'));
const core = require(path.join(buildRoot, 'memory-core.cjs'));
const checked = snapshot => ({ userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-memory-page-'));
  const stores = [], handlers = new Map(), counts = {}, errors = [];
  let browser, page, failNextUpdate = false;
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => false } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : name.endsWith('memory-core.cjs') ? core : require(name),
    __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  const call = (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args);
  let bridge;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), {
    require: name => name === 'electron' ? { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { invoke: (name, ...args) => handlers.get(name)(null, ...args) }, webUtils: {} } : require(name),
  });
  const server = http.createServer((request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
      const file = path.resolve(buildRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!file.startsWith(buildRoot + path.sep)) { response.writeHead(403); response.end(); return; }
      const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
      const content = fs.readFileSync(file);
      response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
      response.end(content);
    } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
  });
  try {
    await call('state:load'); await call('state:save', { courses: [], tasks: [], chatHistory: [] });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const url = `http://127.0.0.1:${server.address().port}/`;
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, timezoneId: 'Asia/Shanghai' });
    page = await context.newPage(); page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('memoryFixtureCall', async (method, args) => {
      counts[method] = (counts[method] || 0) + 1;
      if (method === 'getStartup') return { enabled: false };
      if (method === 'memory.updateMemory' && failNextUpdate) {
        failNextUpdate = false;
        return { ok: false, error: { code: 'STORAGE_ERROR', message: '模拟保存失败，请重试。' } };
      }
      if (method.startsWith('memory.')) return bridge.memory[method.slice(7)](...args);
      assert.equal(typeof bridge[method], 'function', `Unexpected call ${method}`);
      return bridge[method](...args);
    });
    await page.addInitScript(({ methods, memoryMethods }) => {
      window.qishiDesktop = Object.fromEntries(methods.map(name => [name, (...args) => window.memoryFixtureCall(name, args)]));
      window.qishiDesktop.memory = Object.fromEntries(memoryMethods.map(name => [name, (...args) => window.memoryFixtureCall(`memory.${name}`, args)]));
    }, { methods: Object.keys(bridge).filter(name => typeof bridge[name] === 'function'), memoryMethods: Object.keys(bridge.memory) });
    await page.goto(url);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '偏好记忆', exact: true }).click();
    const panel = page.getByRole('region', { name: '偏好记忆管理' });
    const editor = panel.getByRole('form', { name: '偏好编辑' });
    const confirmation = panel.getByRole('group', { name: '偏好操作确认' });
    const toggle = panel.getByRole('switch', { name: 'Memory 总开关' });
    await panel.getByText(/还没有已保存的偏好/).waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    const store = stores[0], before = store.readState();
    assert.equal(store.db.prepare('SELECT value FROM documents WHERE key=?').get(core.MEMORY_DOCUMENT_KEY), undefined);
    const current = async () => (await bridge.memory.getSnapshot()).snapshot;
    const preferences = async () => readMemoryContext(await current(), { intent: 'schedule_planning', now: new Date().toISOString() }).preferences;
    const screenshot = async name => {
      await page.locator('.settings-dialog').evaluate(element => { element.scrollTop = 0; });
      if (process.env.MEMORY_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.MEMORY_SCREENSHOT_DIR, `${name}.png`) });
    };
    await screenshot('memory-empty-1440');

    await panel.getByRole('button', { name: '添加偏好', exact: true }).click();
    await editor.getByLabel('开始时间', { exact: true }).fill('18:00');
    assert.equal((await current()).memories.length, 0);
    await editor.getByRole('button', { name: '取消编辑' }).click();
    assert.equal((await current()).memories.length, 0);

    await panel.getByRole('button', { name: '添加偏好', exact: true }).click();
    await editor.getByLabel('开始时间', { exact: true }).fill('19:00');
    await editor.getByLabel('结束时间', { exact: true }).fill('21:00');
    await editor.getByRole('button', { name: '确认保存偏好' }).click();
    await panel.getByRole('article', { name: '日程偏好' }).waitFor();
    assert.equal((await current()).enabled, false);
    await panel.getByRole('button', { name: '添加偏好', exact: true }).click();
    await editor.getByLabel('分类', { exact: true }).selectOption('task_preference');
    await editor.getByLabel('单次专注时长（分钟）').fill('45');
    await editor.getByRole('button', { name: '确认保存偏好' }).click();
    const taskRow = panel.getByRole('article', { name: '任务偏好' }); await taskRow.getByText('45 分钟', { exact: true }).waitFor();
    await panel.getByRole('button', { name: '添加偏好', exact: true }).click();
    await editor.getByLabel('回复详略').selectOption('detailed');
    await editor.getByRole('button', { name: '确认保存偏好' }).click();
    const detailRow = panel.getByRole('article', { name: '交互偏好' }); await detailRow.getByText('详细', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('article').count(), 3);
    assert.equal(await panel.getByText('用户确认 · user_confirmed', { exact: true }).count(), 3);

    await toggle.click(); await confirmation.getByRole('button', { name: '确认开启' }).waitFor();
    assert.equal(await confirmation.evaluate(element => { const rectangle = element.getBoundingClientRect(); return rectangle.top >= 0 && rectangle.bottom <= innerHeight; }), true, 'confirmation is brought into view without an extra scroll');
    assert.equal((await current()).enabled, false);
    await confirmation.getByRole('button', { name: '取消操作' }).click(); assert.equal((await current()).enabled, false);
    await toggle.click(); await confirmation.getByRole('button', { name: '确认开启' }).click();
    await panel.getByRole('status').filter({ hasText: 'Memory 已开启。' }).waitFor(); assert.equal((await preferences()).length, 2);

    await taskRow.getByRole('button', { name: '编辑', exact: true }).click();
    await editor.getByLabel('单次专注时长（分钟）').fill('90');
    assert.equal((await current()).memories.find(item => item.category === 'task_preference').value, 45);
    await editor.getByRole('button', { name: '确认保存偏好' }).click(); await taskRow.getByText('90 分钟', { exact: true }).waitFor();
    await screenshot('memory-settings-1440');
    await taskRow.getByRole('button', { name: '禁用', exact: true }).click();
    assert.equal((await preferences()).length, 2);
    await confirmation.getByRole('button', { name: '确认禁用' }).click(); await taskRow.getByText('已禁用', { exact: true }).waitFor();
    assert.equal((await preferences()).length, 1); assert.equal(await panel.getByRole('article').count(), 3);
    await page.setViewportSize({ width: 1060, height: 700 }); await screenshot('memory-disabled-1060');
    const bounds = await page.locator('.settings-dialog').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1060 && bounds.y + bounds.height <= 700);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await taskRow.getByRole('button', { name: '启用', exact: true }).click();
    await confirmation.getByRole('button', { name: '确认启用' }).click(); await taskRow.getByText('已启用', { exact: true }).waitFor();
    assert.equal((await preferences()).length, 2);

    await toggle.click(); await confirmation.getByRole('button', { name: '确认关闭' }).click();
    await panel.getByRole('status').filter({ hasText: 'Memory 已关闭' }).waitFor(); assert.deepEqual(await preferences(), []);
    assert.equal(await panel.getByRole('article').count(), 3);
    await taskRow.getByRole('button', { name: '删除', exact: true }).click();
    assert.equal(await confirmation.evaluate(element => { const rectangle = element.getBoundingClientRect(); return rectangle.top >= 0 && rectangle.bottom <= innerHeight; }), true, 'narrow-window confirmation stays visible');
    await confirmation.getByRole('button', { name: '取消操作' }).click(); assert.equal((await current()).memories.length, 3);
    await taskRow.getByRole('button', { name: '删除', exact: true }).click();
    await confirmation.getByRole('button', { name: '确认删除' }).click(); await taskRow.waitFor({ state: 'hidden' });
    assert.equal((await current()).memories.length, 2);

    const windowRow = panel.getByRole('article', { name: '日程偏好' });
    await windowRow.getByRole('button', { name: '编辑', exact: true }).click();
    await editor.getByLabel('开始时间', { exact: true }).fill('18:00');
    const data = await current();
    await bridge.memory.updateMemory(data.memories.find(item => item.category === 'interaction_preference').id,
      { source: 'user_confirmed', value: 'concise' }, checked(data));
    await editor.getByRole('button', { name: '确认保存偏好' }).click();
    await panel.getByRole('alert').filter({ hasText: '偏好已变化' }).waitFor();
    assert.equal(await editor.getByLabel('开始时间', { exact: true }).inputValue(), '18:00');
    assert.equal((await current()).memories.find(item => item.category === 'schedule_preference').value.startTime, '19:00');
    await panel.getByRole('button', { name: '重新载入', exact: true }).click();
    await detailRow.getByText('简洁', { exact: true }).waitFor(); assert.equal(await editor.count(), 0);

    await windowRow.getByRole('button', { name: '编辑', exact: true }).click();
    await editor.getByLabel('开始时间', { exact: true }).fill('18:00'); failNextUpdate = true;
    await editor.getByRole('button', { name: '确认保存偏好' }).click();
    await panel.getByRole('alert').filter({ hasText: '模拟保存失败' }).waitFor();
    assert.equal(await editor.getByLabel('开始时间', { exact: true }).inputValue(), '18:00');
    assert.equal((await current()).memories.find(item => item.category === 'schedule_preference').value.startTime, '19:00');
    await editor.getByRole('button', { name: '确认保存偏好' }).click(); await windowRow.getByText('18:00–21:00 · 北京时间', { exact: true }).waitFor();
    await page.setViewportSize({ width: 1440, height: 920 }); await screenshot('memory-managed-1440');

    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await windowRow.getByText('18:00–21:00 · 北京时间', { exact: true }).waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), 'false'); assert.equal(await panel.getByRole('article').count(), 2);
    await page.getByRole('button', { name: 'AI 连接', exact: true }).click();
    await page.getByLabel('模型', { exact: true }).waitFor();
    assert.equal(counts.saveAiConfig || 0, 0); assert.equal(counts.aiChat || 0, 0);
    const after = store.readState(); delete after[core.MEMORY_DOCUMENT_KEY]; assert.deepEqual(after, before);
    assert.deepEqual(errors, []);

    const previewContext = await browser.newContext({ viewport: { width: 1060, height: 700 } });
    const preview = await previewContext.newPage(); await preview.goto(url);
    await preview.getByRole('button', { name: '设置', exact: true }).click();
    await preview.getByRole('button', { name: '偏好记忆', exact: true }).click();
    await preview.getByText('请在支持偏好管理的桌面应用中使用。浏览器预览不保存偏好。', { exact: true }).waitFor();
    assert.equal(await preview.getByRole('button', { name: '重新载入', exact: true }).isDisabled(), true);
    await previewContext.close();
    console.log('PASS: real settings UI displays all preferences, explicit create/edit/delete and cancel, global/item switches, disabled Context reads, stale version/error preservation and retry, reopen persistence, browser preview, 1440/1060 layout; no Chat/AI config or business changes');
    if (process.env.MEMORY_AGENT_TEST === '1') {
      await page.getByRole('button', { name: '偏好记忆', exact: true }).click();
      await toggle.click(); await confirmation.getByRole('button', { name: '确认开启' }).click();
      await panel.getByRole('status').filter({ hasText: 'Memory 已开启。' }).waitFor();
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
      const input = page.getByRole('textbox', { name: 'AI 消息', exact: true });
      const send = page.getByRole('button', { name: '发送', exact: true });
      const cards = page.getByRole('region', { name: '待确认安排' });
      const sendText = async text => { await input.fill(text); await send.click(); };
      const capture = async name => {
        if (process.env.MEMORY_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.MEMORY_SCREENSHOT_DIR, `${name}.png`) });
      };
      await sendText('安排明天复习30分钟');
      await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
      assert.equal(await cards.getByLabel('开始时间', { exact: true }).inputValue(), '18:00');
      assert.equal(await cards.getByLabel('结束时间', { exact: true }).inputValue(), '18:30');
      await page.locator('.ai-response').getByText(/本次参考常用规划时段 18:00–21:00/).waitFor();
      assert.equal(store.readState().events.length, 0, 'Memory only prepares a pending draft');
      await capture('agent-memory-proposal-1440');

      await page.getByRole('button', { name: '连接设置', exact: true }).click();
      await toggle.click(); await confirmation.getByRole('button', { name: '确认关闭' }).click();
      await panel.getByRole('status').filter({ hasText: 'Memory 已关闭' }).waitFor();
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
      await page.locator('.proposal-error').filter({ hasText: '重新规划' }).waitFor();
      assert.equal(store.readState().events.length, 0, 'disabling Memory invalidates an already displayed draft');
      assert.equal(await page.locator('.character-sprite--celebrating').count(), 0);
      await capture('agent-memory-stale-1440');
      await cards.getByRole('button', { name: '取消全部', exact: true }).click();
      await cards.waitFor({ state: 'hidden' });
      assert.equal(store.listProposals().length, 0);

      const memoryReads = counts.getPlanningMemoryContext;
      await sendText('安排明天阅读30分钟，09:00-12:00');
      await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
      assert.equal(await cards.getByLabel('开始时间', { exact: true }).inputValue(), '09:00');
      assert.equal(counts.getPlanningMemoryContext, memoryReads, 'explicit user windows never read Memory');
      await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
      await page.getByText('已保存 1 项安排。', { exact: true }).waitFor();
      await page.locator('.character-sprite--celebrating').waitFor();
      assert.equal(store.readState().events.length, 1);

      await page.getByRole('button', { name: '连接设置', exact: true }).click();
      await toggle.click(); await confirmation.getByRole('button', { name: '确认开启' }).click();
      await panel.getByRole('status').filter({ hasText: 'Memory 已开启。' }).waitFor();
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await sendText('安排明天复习60分钟');
      await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
      assert.equal(await cards.getByLabel('开始时间', { exact: true }).inputValue(), '18:00');
      assert.equal(await cards.getByLabel('结束时间', { exact: true }).inputValue(), '19:00');
      await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
      await page.locator('.character-sprite--celebrating').waitFor();
      await cards.waitFor({ state: 'hidden' });
      assert.equal(store.readState().events.length, 2);
      assert.equal(store.listProposals().length, 0);
      assert.equal(counts.aiChat || 0, 0, 'planning requires no provider');
      assert.equal(counts.saveAiConfig || 0, 0);
      assert.deepEqual(errors, []);
      await capture('agent-memory-confirmed-1440');
      console.log('PASS: actual Agent page uses enabled schedule preference, shows provenance, keeps pending until confirmation, refuses stale Memory on save, cancels without execution, honors explicit time without Memory reads, confirms through existing execution and celebrating; no provider requests or page errors');
    }
  } catch (error) {
    if (page) console.error((await page.locator('body').innerText()).slice(-5000));
    throw error;
  } finally {
    if (browser) await browser.close(); await new Promise(resolve => server.close(resolve));
    stores.forEach(store => store.close());
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith('qishi-memory-page-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

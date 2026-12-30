/* oxlint-disable typescript/no-require-imports */
// Actual build, preload, main IPC and SQLite; all records live in a checked temporary directory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const buildRoot = path.resolve(process.env.MEMORY_UI_BUILD_ROOT || path.join(__dirname, '../desktop-dist'));
const core = require(path.join(buildRoot, 'memory-core.cjs'));
const sizes = [{ width: 1440, height: 920 }, { width: 1060, height: 700 }, { width: 940, height: 700 }];
const checked = snapshot => ({ userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-memory-experience-'));
  const stores = [], handlers = new Map(), errors = [], counts = {}, geometry = [];
  let browser, page, bridge, failNextApply = false;
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => false } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore }
      : name.endsWith('memory-core.cjs') ? core : require(name),
    __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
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
      response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' }); response.end(content);
    } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
  });
  try {
    await bridge.loadState();
    const task = { id: 'experience-task', title: '复习任务', source: 'manual', note: '', status: 'inbox', estimatedMinutes: 30, remainingMinutes: 30, createdAt: '2030-01-01' };
    await bridge.saveState({ courses: [], tasks: [task], chatHistory: [] });
    let data = (await bridge.memory.getSnapshot()).snapshot;
    for (const input of [
      { category: 'schedule_preference', key: 'preferred_planning_window', value: { startTime: '18:00', endTime: '21:00', timeZone: 'Asia/Shanghai' } },
      { category: 'task_preference', key: 'preferred_focus_minutes', value: 45 },
      { category: 'interaction_preference', key: 'response_detail', value: 'standard' },
    ]) data = (await bridge.memory.createMemory({ ...input, source: 'user_confirmed' }, checked(data))).snapshot;
    const store = stores[0];
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const url = `http://127.0.0.1:${server.address().port}/`;
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
    const context = await browser.newContext({ viewport: sizes[0], timezoneId: 'Asia/Shanghai' });
    page = await context.newPage(); page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('experienceFixtureCall', async (method, args) => {
      counts[method] = (counts[method] || 0) + 1;
      if (method === 'getStartup') return { enabled: false };
      if (method === 'applyPlanProposal' && failNextApply) { failNextApply = false; throw new Error('保存暂不可用，请重试'); }
      if (method.startsWith('memory.')) return bridge.memory[method.slice(7)](...args);
      assert.equal(typeof bridge[method], 'function', `Unexpected call ${method}`);
      return bridge[method](...args);
    });
    await page.addInitScript(({ methods, memoryMethods }) => {
      window.qishiDesktop = Object.fromEntries(methods.map(name => [name, (...args) => window.experienceFixtureCall(name, args)]));
      window.qishiDesktop.memory = Object.fromEntries(memoryMethods.map(name => [name, (...args) => window.experienceFixtureCall(`memory.${name}`, args)]));
    }, { methods: Object.keys(bridge).filter(name => typeof bridge[name] === 'function'), memoryMethods: Object.keys(bridge.memory) });
    await page.goto(url);
    const panel = page.getByRole('region', { name: '偏好记忆管理' });
    const toggle = panel.getByRole('switch', { name: 'Memory 总开关' });
    const confirmation = panel.getByRole('group', { name: '偏好操作确认' });
    const cards = page.getByRole('region', { name: '待确认安排' });
    const confirm = cards.getByRole('button', { name: '确认 1 项', exact: true });
    const input = page.getByRole('textbox', { name: 'AI 消息', exact: true });
    const openMemory = async () => {
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('button', { name: '偏好记忆', exact: true }).click();
      await toggle.waitFor();
    };
    await openMemory();
    await panel.getByRole('article', { name: '任务偏好' })
      .getByText('排期缺少时长时，启用后可在对话中回复“采用专注时长”。', { exact: true }).waitFor();
    const schedule = panel.getByRole('article', { name: '日程偏好' });
    await schedule.getByRole('button', { name: '编辑' }).click();
    const reload = panel.getByRole('button', { name: '重新载入' });
    await reload.click();
    await panel.getByText('偏好列表已重新载入。').waitFor();
    await schedule.getByRole('button', { name: '编辑' }).click();
    const startField = panel.locator('#memory-start');
    await startField.fill('17:00');
    page.once('dialog', dialog => dialog.dismiss());
    await reload.click();
    assert.equal(await startField.inputValue(), '17:00');
    page.once('dialog', dialog => dialog.accept());
    await reload.click();
    await startField.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    const closeSettings = () => page.getByRole('button', { name: 'Close', exact: true }).click();
    const setEnabled = async enabled => {
      await openMemory();
      if ((await toggle.getAttribute('aria-checked') === 'true') !== enabled) {
        await toggle.click(); await confirmation.getByRole('button', { name: enabled ? '确认开启' : '确认关闭', exact: true }).click();
        await panel.getByRole('status').filter({ hasText: enabled ? 'Memory 已开启。' : 'Memory 已关闭' }).waitFor();
      }
      await closeSettings();
    };
    const screenshot = async name => {
      if (process.env.MEMORY_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.MEMORY_SCREENSHOT_DIR, `${name}.png`) });
    };
    const insideViewport = async locator => {
      const box = await locator.boundingBox(); assert.ok(box && box.width > 0 && box.height > 0);
      const size = page.viewportSize();
      assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= size.width + 1 && box.y + box.height <= size.height + 1, 'control stays inside window');
    };
    const inspect = async (name, error = false) => {
      for (const size of sizes) {
        await page.setViewportSize(size);
        if (error) await cards.getByRole('alert').scrollIntoViewIfNeeded();
        else await cards.locator('.proposal-card-heading').first().scrollIntoViewIfNeeded();
        await insideViewport(input);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        const metrics = await page.locator('.chat-log').evaluate(element => {
          const box = element.getBoundingClientRect();
          return { width: box.width, height: box.height, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
            horizontalOverflow: element.scrollWidth > element.clientWidth + 1,
            messageHeights: Array.from(element.querySelectorAll('.chat-message')).map(message => message.getBoundingClientRect().height) };
        });
        assert.ok(metrics.height >= 100); assert.equal(metrics.horizontalOverflow, false);
        assert.ok(metrics.messageHeights.every(height => height > 20), 'history content retains height rather than collapsing');
        if (error) {
          await insideViewport(cards.getByRole('alert'));
          const visible = await cards.getByRole('alert').evaluate(element => {
            const box = element.getBoundingClientRect(), container = element.closest('.chat-log').getBoundingClientRect();
            return box.top >= container.top - 1 && box.bottom <= container.bottom + 1;
          });
          assert.equal(visible, true, 'entire error is visible inside the scroll viewport');
          const cancelButton = cards.getByRole('alert').getByRole('button', { name: '取消此草案', exact: true });
          if (await cancelButton.count()) { await insideViewport(cancelButton); assert.equal(await cancelButton.isDisabled(), false); }
        }
        await screenshot(`${name}-${size.width}x${size.height}`);
        if (!error) {
          for (const field of await cards.locator('.proposal-card').first().locator('input').all()) {
            await field.scrollIntoViewIfNeeded();
            assert.equal(await field.evaluate(element => {
              const box = element.getBoundingClientRect();
              return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === element;
            }), true, 'fields are reachable and not covered by controls');
          }
        }
        await cards.locator('footer').scrollIntoViewIfNeeded();
        for (const button of await cards.locator('.proposal-controls button').all()) await insideViewport(button);
        await screenshot(`${name}-controls-${size.width}x${size.height}`);
        geometry.push({ scenario: name, viewport: size, chat: metrics });
      }
    };
    const send = async text => {
      await input.fill(text); await page.getByRole('button', { name: '发送', exact: true }).click();
      await confirm.waitFor(); await page.locator('.character-sprite--idle').waitFor();
    };
    const cancel = async () => { await cards.getByRole('button', { name: '取消全部', exact: true }).click(); await cards.waitFor({ state: 'hidden' }); };

    await openMemory();
    await panel.getByText('只保存你确认的偏好，可随时修改、删除或关闭。常用时段用于排期，回复详略影响聊天和排期说明的展示。专注时长不会自动改写任务工作量。', { exact: true }).waitFor();
    const usage = [
      [schedule, '启用时可补充未指定的规划时段。'],
      [panel.getByRole('article', { name: '任务偏好' }), '专注时长不会自动改写排期或任务工作量。'],
      [panel.getByRole('article', { name: '交互偏好' }), '启用后普通聊天和模型解读会参考回复详略。本地日程列表会调整条数，排期说明会调整长度，固定提示保持原文。'],
    ];
    for (const [item, text] of usage) {
      await item.getByText('总开关已关闭，此偏好未生效。' + text, { exact: true }).waitFor();
    }
    for (const size of sizes) {
      await page.setViewportSize(size); await page.locator('.settings-dialog').evaluate(element => { element.scrollTop = 0; });
      await insideViewport(toggle); await screenshot(`memory-copy-${size.width}x${size.height}`);
    }
    await closeSettings(); await setEnabled(true);
    await openMemory();
    for (const [item, text] of usage) {
      await item.getByText(text, { exact: true }).waitFor();
      await item.getByRole('button', { name: '禁用', exact: true }).click();
      await confirmation.getByRole('button', { name: '确认禁用', exact: true }).click();
      await item.getByText('此条已禁用。' + text, { exact: true }).waitFor();
      await item.getByRole('button', { name: '启用', exact: true }).click();
      await confirmation.getByRole('button', { name: '确认启用', exact: true }).click();
      await item.getByText(text, { exact: true }).waitFor();
    }
    await closeSettings();
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await send('安排明天复习30分钟');
    await cards.getByText('可确认', { exact: true }).waitFor();
    assert.equal(await cards.getByLabel('开始时间', { exact: true }).inputValue(), '18:00');
    await cards.getByText('安排依据 · 用户确认保存的偏好', { exact: true }).waitFor();
    await inspect('proposal-ready');
    await cards.locator('.proposal-note > summary').click();
    await cards.locator('.proposal-note > p').filter({ hasText: '用户确认保存的偏好' }).waitFor();
    assert.equal(store.readState().events.length, 0); await cards.locator('.proposal-note > summary').click();

    await setEnabled(false); await confirm.click();
    await cards.getByRole('alert').getByText('需要重新规划', { exact: true }).waitFor();
    await cards.getByText('已失效', { exact: true }).waitFor();
    assert.equal(await confirm.isDisabled(), true); assert.equal(await cards.getByLabel('名称', { exact: true }).isDisabled(), true);
    assert.equal(store.readState().events.length, 0); assert.equal(await page.locator('.character-sprite--celebrating').count(), 0);
    await inspect('proposal-memory-invalid', true);
    await cards.getByRole('alert').getByRole('button', { name: '取消此草案', exact: true }).click(); await cards.waitFor({ state: 'hidden' });

    await send('安排明天阅读30分钟，09:00-12:00');
    const saved = store.readState();
    const tomorrow = new Date(Date.now() + 8 * 3600000 + 86400000).toISOString().slice(0, 10);
    await bridge.saveState({ events: [...saved.events, { id: 'external-calendar', title: '外部日程变更', date: tomorrow, startTime: '22:00', endTime: '23:00' }] });
    await confirm.click();
    await cards.getByRole('alert').getByText('日程信息已变化，此草案已失效。', { exact: true }).waitFor();
    assert.equal(await confirm.isDisabled(), true); assert.equal(store.readState().events.length, 1);
    await inspect('proposal-calendar-invalid', true); await cancel();

    await page.reload(); await page.getByRole('button', { name: '待办', exact: true }).click();
    await page.getByRole('button', { name: '安排时间 / AI 排期', exact: true }).click();
    await send('安排明天复习任务30分钟，09:00-12:00');
    const revision = store.getRevision(); await bridge.saveState({ tasks: [{ ...task, status: 'blocked' }] });
    assert.equal(store.getRevision(), revision, 'Task has an independent version');
    await confirm.click();
    await cards.getByRole('alert').getByText('任务信息已变化，此草案已失效。', { exact: true }).waitFor();
    assert.equal(await confirm.isDisabled(), true); assert.equal(store.readState().events.length, 1);
    await inspect('proposal-task-invalid', true); await cancel();

    await page.reload(); await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await send('安排明天阅读30分钟，09:00-12:00'); failNextApply = true; await confirm.click();
    await cards.getByRole('alert').getByText('暂未保存', { exact: true }).waitFor();
    assert.equal(await confirm.isDisabled(), false); assert.equal(await cards.getByLabel('名称', { exact: true }).isDisabled(), false);
    assert.equal(store.readState().events.length, 1); await inspect('proposal-save-retry', true);
    await confirm.click(); await cards.waitFor({ state: 'hidden' });
    assert.equal(store.readState().events.length, 2); await page.locator('.character-sprite--celebrating').waitFor();

    const actions = [8, 10, 13].map(hour => ({ type: 'upsert', title: `多项测试 ${hour}`, date: tomorrow,
      startTime: `${String(hour).padStart(2, '0')}:00`, endTime: `${String(hour).padStart(2, '0')}:30`, note: '用户提供的待确认安排。' }));
    await bridge.createPlanProposal(actions, null, store.getRevision());
    await page.reload(); await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await cards.getByRole('button', { name: '确认 3 项', exact: true }).waitFor();
    await inspect('proposal-multiple'); await cancel(); assert.equal(store.readState().events.length, 2);
    assert.equal(counts.aiChat || 0, 0); assert.equal(counts.saveAiConfig || 0, 0); assert.deepEqual(errors, []);
    if (process.env.MEMORY_SCREENSHOT_DIR) fs.writeFileSync(path.join(process.env.MEMORY_SCREENSHOT_DIR, 'geometry.json'), JSON.stringify(geometry, null, 2));
    console.log('PASS: Memory copy and scope, provenance, confirmable/replan/invalid states for Memory/Calendar/Task, cancellation, retryable storage failure, original confirmation/celebration, multiple cards, independent chat scrolling and visible alerts/buttons at 1440x920, 1060x700, 940x700; isolated data, no provider or page errors');
  } catch (error) {
    if (page) console.error((await page.locator('body').innerText()).slice(-5000)); throw error;
  } finally {
    if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); stores.forEach(store => store.close());
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith('qishi-memory-experience-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

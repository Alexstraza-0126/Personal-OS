/* oxlint-disable typescript/no-require-imports */
// Built renderer + original preload/IPC/Core/SQLite. Only the Electron shell and provider are fixtures.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), http = require('node:http');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const buildRoot = path.resolve(__dirname, '../desktop-dist'), output = path.resolve(__dirname, '../work/phase-e8-1');

async function verify() {
  fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'page-fixture-')), stores = [], handlers = new Map(), calls = {}, errors = [];
  let browser, server, page, holdModels, releaseModels;
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
      ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => false } }
      : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name),
    __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  let bridge;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), { require: name => name === 'electron' ? {
    contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: (name, ...args) => handlers.get(name)(null, ...args) }, webUtils: {},
  } : require(name) });
  const options = async () => { const value = (await bridge.proactive.getSnapshot()).snapshot; return { userConfirmed: true, expectedVersion: { generation: value.generation, revision: value.revision } }; };
  try {
    await bridge.loadState(); await bridge.saveState({ courses: [], tasks: [], events: [], chatHistory: [] });
    server = http.createServer((request, response) => {
      try {
        const name = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
        const file = path.resolve(buildRoot, `.${name === '/' ? '/index.html' : name}`);
        if (!file.startsWith(buildRoot + path.sep)) { response.writeHead(403); response.end(); return; }
        response.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream' });
        response.end(fs.readFileSync(file));
      } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 920 }, timezoneId: 'Asia/Shanghai' });
    page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('homeFixtureCall', async (name, args) => {
      calls[name] = (calls[name] || 0) + 1;
      if (name === 'getStartup') return { enabled: false };
      if (name === 'aiChat') return { choices: [{ message: { content: JSON.stringify({ intent: 'chat', reply: '你好，这是普通聊天回复。', actions: [] }) } }] };
      if (name === 'getPersonalModels' && holdModels) await holdModels;
      const [scope, method] = name.split('.');
      const value = method ? await bridge[scope][method](...args) : await bridge[name](...args);
      if (name === 'loadState') return { ...value, aiConfig: { endpoint: 'https://fixture.invalid/v1', apiKey: '', hasApiKey: true, model: 'fixture' } };
      return value;
    });
    await page.addInitScript(({ methods, proactive, memory }) => {
      window.qishiDesktop = Object.fromEntries(methods.map(name => [name, (...args) => window.homeFixtureCall(name, args)]));
      window.qishiDesktop.proactive = Object.fromEntries(proactive.map(name => [name, (...args) => window.homeFixtureCall(`proactive.${name}`, args)]));
      window.qishiDesktop.memory = Object.fromEntries(memory.map(name => [name, (...args) => window.homeFixtureCall(`memory.${name}`, args)]));
    }, { methods: Object.keys(bridge).filter(name => typeof bridge[name] === 'function'), proactive: Object.keys(bridge.proactive), memory: Object.keys(bridge.memory) });
    const enterHome = async () => {
      await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
      await page.locator('#ai-empty-title').waitFor();
      await page.waitForFunction(() => !document.querySelector('button[aria-label="AI 助理"]')?.disabled);
    };
    const input = page.getByRole('textbox', { name: 'AI 消息', exact: true });
    const preview = page.getByRole('region', { name: '待处理建议', exact: true });
    const cards = page.getByRole('region', { name: '待确认安排', exact: true });
    await page.goto(`http://127.0.0.1:${server.address().port}/`); await enterHome();
    assert.equal(await preview.count(), 0); assert.equal(calls['proactive.checkSuggestions'] || 0, 0);
    await bridge.proactive.updatePolicy({ enabled: true, scenarios: { task_risk: true, daily_planning: true } }, await options());
    await page.reload(); await enterHome(); assert.equal(await preview.count(), 0);
    await page.screenshot({ path: path.join(output, 'empty-home.png') });
    console.log('PASS: no suggestions / default disabled preserve Empty State; opening home never runs detection');

    const deadline = new Date(Date.now() + 36 * 3600000).toISOString();
    const task = { id: 'home-task', title: '首页复习任务', status: 'inbox', source: 'manual', note: '', dueAt: deadline, estimatedMinutes: 30 };
    await bridge.saveState({ tasks: [task] }); await page.reload(); await enterHome();
    await page.getByRole('button', { name: '主动建议', exact: true }).click();
    const center = page.getByRole('region', { name: '主动建议中心', exact: true });
    await center.getByRole('button', { name: '检查最新建议', exact: true }).click();
    await center.getByRole('article', { name: '待核对：首页复习任务', exact: true }).waitFor();
    await page.locator('.character-sprite--curious').waitFor();
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-mood'), 'curious');
    assert.equal(calls.aiChat || 0, 0, 'new suggestion feedback does not send chat');
    assert.equal(calls.createPlanProposal || 0, 0, 'new suggestion feedback does not create a plan');
    await page.keyboard.press('Escape');
    await preview.getByText('待核对：首页复习任务', { exact: true }).waitFor();
    await preview.getByText('今日规划邀请', { exact: true }).waitFor();
    assert.equal(calls['proactive.checkSuggestions'], 1);
    for (const [width, height] of [[1440, 920], [1060, 700], [940, 700]]) {
      await page.setViewportSize({ width, height });
      await page.locator('.ai-empty-state').evaluate(element => { element.scrollTop = 0; });
      assert.equal(await preview.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
      const bounds = await input.boundingBox(); assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= height);
      const emptyBounds = await page.locator('.ai-empty-state').boundingBox(), startBounds = await preview.getByRole('button', { name: '填入规划请求', exact: true }).first().boundingBox();
      assert.ok(startBounds.y >= emptyBounds.y && startBounds.y + startBounds.height <= emptyBounds.y + emptyBounds.height, `first suggestion entry must be in initial view at ${width}`);
      await page.screenshot({ path: path.join(output, `suggestion-home-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 920 });
    await input.fill('保留我的草稿'); assert.equal(await preview.getByRole('button', { name: '填入规划请求', exact: true }).first().isDisabled(), true);
    assert.equal(calls['proactive.preparePlanning'] || 0, 0); await input.fill('');
    await preview.getByRole('button', { name: '查看建议中心', exact: false }).click(); await center.waitFor();
    await page.keyboard.press('Escape'); await preview.waitFor();
    console.log('PASS: existing check populates read-only preview; center changes refresh on return; 3 sizes fit; unsent draft disables handoff');

    await page.getByRole('button', { name: '设置', exact: true }).click(); await page.getByRole('button', { name: '主动辅助', exact: true }).click();
    const settings = page.getByRole('region', { name: '主动辅助管理', exact: true });
    await settings.getByRole('switch', { name: '任务截止提醒', exact: true }).click();
    await settings.getByRole('status').filter({ hasText: '授权设置已保存。' }).waitFor(); await page.keyboard.press('Escape');
    await preview.getByText('待核对：首页复习任务', { exact: true }).waitFor({ state: 'hidden' });
    await preview.getByText('今日规划邀请', { exact: true }).waitFor();
    await page.getByRole('button', { name: '设置', exact: true }).click(); await settings.getByRole('switch', { name: '主动辅助总开关', exact: true }).click();
    await settings.getByRole('status').filter({ hasText: '主动辅助已关闭' }).waitFor(); await page.keyboard.press('Escape'); await preview.waitFor({ state: 'hidden' });
    assert.equal(calls['proactive.checkSuggestions'], 1); assert.equal(calls['proactive.preparePlanning'] || 0, 0);
    await bridge.proactive.updatePolicy({ enabled: true, scenarios: { task_risk: true } }, await options());
    await bridge.saveState({ tasks: [{ ...task, title: '重新核对后的复习任务' }] }); await page.reload(); await enterHome();
    await preview.getByText('待核对：首页复习任务', { exact: true }).waitFor();
    console.log('PASS: scenario/global shutdown hide preview through real settings; no detection or planning triggered by permission changes');

    const store = stores[0], stateBefore = await bridge.loadState();
    store.db.exec("CREATE TRIGGER reject_home_prepare BEFORE UPDATE ON documents WHEN NEW.key='proactiveSuggestions' BEGIN SELECT RAISE(FAIL,'accepted write failure'); END;");
    await preview.getByRole('button', { name: '填入规划请求', exact: true }).first().click(); await preview.getByRole('alert').waitFor();
    assert.equal(await input.inputValue(), ''); assert.equal((await bridge.proactive.getSnapshot()).snapshot.suggestions.find(item => item.type === 'task_risk').status, 'new');
    store.db.exec('DROP TRIGGER reject_home_prepare');
    await preview.getByRole('button', { name: '填入规划请求', exact: true }).first().click();
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="AI 消息"]')?.value.includes('重新核对后的复习任务'));
    const accepted = (await bridge.proactive.getSnapshot()).snapshot.suggestions.find(item => item.type === 'task_risk'); assert.equal(accepted.status, 'accepted');
    assert.equal(calls.createPlanProposal || 0, 0); assert.equal(calls.aiChat || 0, 0);
    const stateAfter = await bridge.loadState(); assert.deepEqual(stateAfter.tasks, stateBefore.tasks); assert.deepEqual(stateAfter.events, stateBefore.events); assert.deepEqual(stateAfter.chatHistory, stateBefore.chatHistory);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM plan_proposals').get().n, 0);
    assert.equal(await page.locator('.character-sprite--thinking, .character-sprite--speaking, .character-sprite--celebrating').count(), 0);
    await page.screenshot({ path: path.join(output, 'suggestion-filled-input.png') });
    console.log('PASS: failed metadata save does not fill input; explicit retry re-reads current task title; handoff does not send, plan, mutate facts or trigger work/celebration');

    holdModels = new Promise(resolve => { releaseModels = resolve; });
    await input.fill('帮我安排明天复习30分钟，09:00-12:00'); await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.locator('.character-sprite--thinking').waitFor();
    assert.equal(await page.locator('#ai-empty-title').count(), 0);
    releaseModels(); holdModels = null;
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    assert.equal(store.listProposals()[0].taskId, 'home-task'); assert.equal(store.readState().events.length, 0);
    await page.locator('.character-sprite--speaking').waitFor(); await page.locator('.character-sprite--idle').waitFor();
    await cards.getByRole('button', { name: '取消全部', exact: true }).click(); await cards.waitFor({ state: 'hidden' });
    assert.equal(store.readState().events.length, 0);
    await input.fill('帮我安排明天阅读30分钟，09:00-12:00'); await page.getByRole('button', { name: '发送', exact: true }).click();
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor(); await page.locator('.character-sprite--idle').waitFor();
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).click(); await page.getByText('已保存 1 项安排。', { exact: true }).waitFor();
    await page.locator('.character-sprite--celebrating').waitFor(); assert.equal(store.readState().events.length, 1);
    await page.screenshot({ path: path.join(output, 'suggestion-chat-saved.png') }); await page.locator('.character-sprite--idle').waitFor();
    await input.fill('你好'); await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByText('你好，这是普通聊天回复。', { exact: true }).waitFor();
    assert.equal(calls.aiChat, 1); assert.equal(calls['proactive.checkSuggestions'], 1); assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(output, 'e2e-result.json'), JSON.stringify({ passed: true, calls, errors, sizes: [1440, 1060, 940],
      shell: 'browser fixture', sqlite: 'isolated real store', noAutomaticDetection: true, noAutomaticPlanning: true,
      currentFactsRevalidated: true, policyHidden: true, characterLifecycle: true, proposalCancelAndConfirm: true }, null, 2));
    console.log('PASS: user send alone enters Agent / thinking / speaking; existing Proposal cancel/confirm and successful-save celebration work; ordinary Chat unchanged');
  } catch (error) {
    if (page) { console.error((await page.locator('body').innerText()).slice(-2200)); await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); }
    throw error;
  } finally {
    if (releaseModels) releaseModels();
    if (browser) await browser.close(); if (server) await new Promise(resolve => server.close(resolve));
    for (const store of stores) store.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

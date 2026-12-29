/* oxlint-disable typescript/no-require-imports */
// Actual built page + main IPC handlers + isolated SQLite. Provider responses are fixtures only.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { PersonalOsStore } = require('./personal-os-store.cjs');

async function verify() {
  const output = path.resolve(__dirname, '../work/conversation-continuity');
  await fs.mkdir(output, { recursive: true });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'persona-continuity-ui-'));
  const stores = [], handlers = new Map(), errors = [], counts = {}, checks = [];
  let browser, server, memoryEnabled = true, detail = 'detailed', providerMode = 'normal', failSave = false, lastMessages;
  const at = '2030-01-01T10:00:00+08:00';
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, safeStorage: { isEncryptionAvailable: () => false } };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name),
    __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  const call = (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args);
  const pass = text => { checks.push(text); console.log(`PASS: ${text}`); };
  try {
    await call('state:load');
    await call('state:save', { courses: [], events: [], tasks: [
      { id: 't1', title: '光电子作业', source: 'manual', status: 'inbox', note: '', estimatedMinutes: 120, remainingMinutes: 120, createdAt: at },
      { id: 't2', title: '数学作业', source: 'manual', status: 'inbox', note: '', estimatedMinutes: 45, remainingMinutes: 45, createdAt: at },
    ] });
    const publicRoot = path.resolve(__dirname, '../desktop-dist');
    server = http.createServer((request, response) => {
      const filename = path.resolve(publicRoot, '.' + new URL(request.url, 'http://localhost').pathname.replace(/\/$/, '/index.html'));
      if (!filename.startsWith(publicRoot + path.sep)) { response.writeHead(403).end(); return; }
      const type = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png' }[path.extname(filename)];
      void fs.readFile(filename).then(body => { response.writeHead(200, { 'Content-Type': type || 'application/octet-stream' }); response.end(body); },
        () => { response.writeHead(404).end(); });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, timezoneId: 'Asia/Shanghai' });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.clock.install({ time: new Date(at) });
    page.on('pageerror', error => errors.push(error.message));
    const methods = { loadState: 'state:load', saveState: 'state:save', getPersonalModels: 'personal:models',
      createPlanProposal: 'personal:proposal:create', listPlanProposals: 'personal:proposal:list', updatePlanProposal: 'personal:proposal:update',
      rejectPlanProposal: 'personal:proposal:reject', previewPlanProposal: 'personal:proposal:preview', applyPlanProposal: 'personal:proposal:apply', captureDailyPlan: 'personal:plan:capture' };
    await page.exposeFunction('continuityFixtureCall', async (method, args) => {
      counts[method] = (counts[method] || 0) + 1;
      if (method === 'getMaterialsRoot') return root;
      if (method === 'getStartup') return { enabled: false };
      if (method === 'getMemorySnapshot') return { ok: true, snapshot: { schemaVersion: 1, generation: 'fixture', revision: 1, enabled: memoryEnabled,
        memories: [{ id: 'm1', category: 'interaction_preference', key: 'response_detail', value: detail, source: 'user_confirmed', enabled: true,
          createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString() }] } };
      if (method === 'aiChat') {
        lastMessages = args[0].messages;
        let body = { intent: 'chat', reply: '我们可以先把问题说清楚。'.repeat(30), actions: [] };
        if (providerMode === 'malicious') body = { intent: 'plan', reply: '草案', actions: [{ type: 'upsert', title: '不应生成', date: '2030-01-02', startTime: '12:00', endTime: '13:00' }] };
        if (providerMode === 'continuation') body = { intent: 'revise', reply: '', actions: [], planningUpdate: { evidence: '再加半小时' } };
        return { choices: [{ message: { content: JSON.stringify(body) } }] };
      }
      if (method === 'loadState') return { ...await call(methods[method]), aiConfig: { endpoint: 'https://fixture.invalid/v1', hasApiKey: true, apiKey: '', model: 'fixture' } };
      if (method === 'applyPlanProposal' && failSave) throw new Error('保存失败，请重试');
      assert(methods[method], `Unexpected fixture call ${method}`);
      return call(methods[method], ...args);
    });
    await page.addInitScript(names => {
      window.qishiDesktop = Object.fromEntries(names.map(name => [name, (...args) => window.continuityFixtureCall(name, args)]));
      window.qishiDesktop.memory = { getSnapshot: () => window.continuityFixtureCall('getMemorySnapshot', []) };
    }, [...Object.keys(methods), 'getMaterialsRoot', 'getStartup', 'aiChat']);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'AI 消息', exact: true });
    const send = page.getByRole('button', { name: '发送', exact: true });
    const cards = page.getByRole('region', { name: '待确认安排' });
    const replies = page.locator('.chat-log .ai-response');
    const sendText = async text => {
      const before = await replies.count();
      await input.fill(text); await send.click();
      await page.waitForFunction(n => document.querySelectorAll('.chat-log .ai-response').length > n, before);
      await page.locator('.chat-log .typing').waitFor({ state: 'hidden' });
    };
    const current = () => stores[0].listProposals()[0];
    await sendText('帮我看看这周哪天空');
    assert.equal(await cards.count(), 0); assert.equal(counts.aiChat || 0, 0);
    assert.match(await replies.last().innerText(), /空闲时段/);
    pass('B: query reads actual Calendar and creates no Proposal or AI call');
    await sendText('最近事情太多了，感觉有点累');
    assert.equal(await cards.count(), 0);
    assert.match(lastMessages[0].content, /用户偏好详细回复/);
    assert((await replies.last().innerText()).length > 240);
    detail = 'concise';
    await sendText('你觉得先做作业还是休息好？');
    assert.match(lastMessages[0].content, /用户偏好简短回复/);
    memoryEnabled = false;
    providerMode = 'malicious';
    await sendText('今天好累');
    assert.match(lastMessages[0].content, /用户偏好适中回复/);
    assert.match(await replies.last().innerText(), /只是交流或查询/);
    assert.equal(await cards.count(), 0);
    providerMode = 'normal';
    pass('C + preference: support/advice stay read-only; preference changes and disabling are reflected in real prompts; long text is not truncated');
    await sendText('帮我安排完成光电子作业，大概两小时');
    const firstId = current().id;
    for (const text of ['明天安排吧。', '改成晚上。', '再加半小时。']) await sendText(text);
    assert.equal(await cards.getByLabel('开始日期', { exact: true }).inputValue(), '2030-01-02');
    assert.equal(await cards.getByLabel('开始时间', { exact: true }).inputValue(), '18:00');
    assert.equal(await cards.getByLabel('结束时间', { exact: true }).inputValue(), '20:30');
    assert.equal(current().taskId, 't1');
    assert.equal(stores[0].getProposal(firstId).status, 'rejected');
    assert.equal(stores[0].listProposals().length, 1);
    assert.equal(stores[0].readState().events.length, 0);
    pass('A + H: page retains stable task across all three changes; old drafts rejected, one pending Proposal, zero business writes');
    await cards.getByLabel('结束时间', { exact: true }).fill('21:00');
    const beforeQuery = current().id;
    await sendText('看看明天哪天空');
    assert.equal(current().id, beforeQuery);
    providerMode = 'continuation';
    const calls = counts.aiChat;
    await sendText('这样可能更合适，再加半小时');
    assert.equal(counts.aiChat, calls + 1);
    assert.equal(await cards.getByLabel('结束时间', { exact: true }).inputValue(), '21:30');
    providerMode = 'normal';
    pass('existing model call returns a validated clause; real page resumes original Planner without independent model actions');
    await sendText('我只是想聊聊');
    assert.equal(await cards.count(), 0);
    assert.equal(stores[0].listProposals().length, 0);
    await sendText('聊聊接下来想做的事');
    assert.equal(lastMessages.slice(1).some(message => /光电子作业|再加半小时|明天安排/.test(message.content)), false, 'cancelled requirements are excluded from subsequent provider context');
    await sendText('帮我安排数学作业');
    assert.equal(current().taskId, 't2');
    assert.equal(await cards.getByLabel('开始日期', { exact: true }).inputValue(), '2030-01-01');
    assert.equal(await cards.getByLabel('结束时间', { exact: true }).inputValue(), '10:46');
    await sendText('取消当前安排');
    assert.equal(await cards.count(), 0);
    pass('D: chat-only opt-out and explicit cancellation retire pending drafts and clear old task/date/duration');
    await sendText('帮我安排明天晚上光电子作业两小时');
    await page.clock.runFor(2000);
    await call('state:save', { events: [{ id: 'external', title: '外部安排', date: '2030-01-02', startTime: '18:00', endTime: '20:00' }] });
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await page.locator('.proposal-error').filter({ hasText: '原任务和要求已保留' }).waitFor();
    assert.equal(stores[0].readState().events.length, 1);
    assert.equal(await cards.getByRole('button', { name: '确认 1 项', exact: true }).isDisabled(), true);
    await sendText('改成后天');
    assert.equal(current().taskId, 't1');
    assert.equal(await cards.getByLabel('开始日期', { exact: true }).inputValue(), '2030-01-03');
    assert.equal(await cards.getByLabel('开始时间', { exact: true }).inputValue(), '18:00');
    assert.equal(await cards.getByLabel('结束时间', { exact: true }).inputValue(), '20:00');
    pass('F + G: stale confirmation is blocked; changing date reads fresh facts while retaining task, duration and evening window');
    const savedReplies = await replies.filter({ hasText: '已保存 1 项安排。' }).count();
    failSave = true;
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await page.locator('.proposal-error').filter({ hasText: '保存失败' }).waitFor();
    assert.equal(stores[0].readState().events.length, 1);
    assert.equal(await replies.filter({ hasText: '已保存 1 项安排。' }).count(), savedReplies);
    failSave = false;
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await replies.filter({ hasText: '已保存 1 项安排。' }).last().waitFor();
    assert.equal(stores[0].readState().events.length, 2);
    assert.equal(stores[0].readState().events.find(event => event.taskId === 't1').date, '2030-01-03');
    pass('H: storage failure reports no success; existing valid confirmation + successful transaction alone saves');
    for (const [width, height] of [[1440, 920], [1060, 700], [940, 700]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.locator('.chat-log').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      const box = await input.boundingBox();
      assert(box && box.y >= 0 && box.y + box.height <= height + 1);
      await page.screenshot({ path: path.join(output, `continuity-${width}.png`) });
    }
    assert.deepEqual(errors, []);
    pass('responsive chat at 1440/1060/940 widths: no horizontal overflow, composer visible, no page errors');
    await fs.writeFile(path.join(output, 'e2e-result.json'), JSON.stringify({ checks, counts, errors }, null, 2));
  } catch (error) {
    if (browser) {
      const page = browser.contexts()[0]?.pages()[0];
      if (page) {
        await page.screenshot({ path: path.join(output, 'e2e-failure.png') });
        await fs.writeFile(path.join(output, 'e2e-failure.txt'), await page.locator('body').innerText());
      }
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    stores.forEach(store => store.close());
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    await fs.rm(root, { recursive: true, force: true });
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

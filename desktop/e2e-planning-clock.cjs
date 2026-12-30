/* oxlint-disable typescript/no-require-imports */
// Actual renderer + existing IPC/store with isolated SQLite and deterministic provider replies.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { PersonalOsStore } = require('./personal-os-store.cjs');

(async () => {
  const output = path.resolve(__dirname, '../work/planning-clock'); await fs.mkdir(output, { recursive: true });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'persona-clock-ui-'));
  const stores = [], handlers = new Map(), errors = [], counts = {};
  let responseDate = '2026-10-02', lastMessages, browser;
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, safeStorage: { isEncryptionAvailable: () => false } };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name),
    __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  const call = (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args);
  try {
    await call('state:load');
    await call('state:save', { courses: [], events: [], tasks: [], chatHistory: [{ role: 'assistant', text: '以前的消息' }] });
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, timezoneId: 'Asia/Shanghai' });
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    await page.clock.install({ time: new Date('2026-10-13T16:40:00+08:00') });
    page.on('pageerror', error => errors.push(error.message));
    const methods = { loadState: 'state:load', saveState: 'state:save', getPersonalModels: 'personal:models',
      createPlanProposal: 'personal:proposal:create', listPlanProposals: 'personal:proposal:list', updatePlanProposal: 'personal:proposal:update',
      rejectPlanProposal: 'personal:proposal:reject', previewPlanProposal: 'personal:proposal:preview', applyPlanProposal: 'personal:proposal:apply', captureDailyPlan: 'personal:plan:capture' };
    await page.exposeFunction('clockFixtureCall', async (method, args) => {
      counts[method] = (counts[method] || 0) + 1;
      if (method === 'getMaterialsRoot') return root;
      if (method === 'getStartup') return { enabled: false };
      if (method === 'aiChat') {
        lastMessages = args[0].messages;
        return { choices: [{ message: { content: JSON.stringify({ intent: 'plan', reply: '草案', actions: [
          { type: 'upsert', title: '作业', date: responseDate, startTime: '14:00', endTime: '16:00' },
        ] }) } }] };
      }
      if (method === 'loadState') return { ...await call(methods[method]), aiConfig: { endpoint: 'https://fixture.invalid/v1', apiKey: '', hasApiKey: true, model: 'fixture' } };
      assert(methods[method], `Unexpected method ${method}`);
      return call(methods[method], ...args);
    });
    await page.addInitScript(names => { window.qishiDesktop = Object.fromEntries(names.map(name => [name, (...args) => window.clockFixtureCall(name, args)])); }, [...Object.keys(methods), 'getMaterialsRoot', 'getStartup', 'aiChat']);
    await page.goto(process.env.AGENT_TEST_URL || 'http://127.0.0.1:15570/');
    const openAi = () => page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await openAi();
    const input = page.getByRole('textbox', { name: 'AI 消息', exact: true });
    const send = page.getByRole('button', { name: '发送', exact: true });
    const cards = page.getByRole('region', { name: '待确认安排' });
    const sendText = async text => { await input.fill(text); await send.click(); };
    await page.getByText('时间未记录', { exact: true }).waitFor();
    await sendText('周五下午，大概2h');
    await page.getByText(/AI 请求未完成：AI 返回了已经过去/).waitFor();
    assert.equal(counts.createPlanProposal || 0, 0); assert.equal(stores[0].readState().events.length, 0);
    assert.match(lastMessages[0].content, /本轮明确目标日期：2026-10-16/);
    assert.match(lastMessages.at(-1).content, /2026-10-13 16:40/);
    responseDate = '2026-10-23';
    await sendText('周五下午，大概2h');
    await page.getByText(/AI 返回的日期 2026-10-23 与本次要求的 2026-10-16 不一致/).waitFor();
    assert.equal(counts.createPlanProposal || 0, 0); assert.equal(await cards.count(), 0);
    responseDate = '2026-10-16';
    await sendText('周五下午，大概2h');
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    assert.equal(await cards.getByLabel('开始日期', { exact: true }).inputValue(), '2026-10-16');
    assert.equal(stores[0].readState().events.length, 0, 'nothing saved before confirmation');
    for (const [width, height] of [[1440, 920], [1060, 700], [940, 700]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.locator('.chat-log').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      await page.locator('.chat-log').evaluate(node => { node.scrollTop = 0; });
      assert(await page.locator('time.chat-message-time').count() >= 6);
      await page.screenshot({ path: path.join(output, `chat-dates-${width}x${height}.png`) });
    }
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await page.getByText('已保存 1 项安排。', { exact: true }).waitFor();
    assert.equal(stores[0].readState().events[0].date, '2026-10-16');
    await page.clock.runFor(3000);
    const saved = stores[0].readState().chatHistory;
    assert.equal(saved[0].createdAt, undefined);
    assert(saved.slice(1).every(message => message.createdAt));
    await page.reload(); await openAi();
    await page.getByText('以前的消息', { exact: true }).waitFor();
    assert(await page.locator('time.chat-message-time').count() >= 7, 'dates survive reload');
    assert.equal(await page.locator('.chat-message-time').filter({ hasText: '时间未记录' }).count(), 1);
    const providerCalls = counts.aiChat;
    await sendText('帮我安排今天复习60分钟，09:00-12:00');
    await page.getByText('指定范围和时段没有未来空闲窗口。', { exact: true }).waitFor();
    assert.equal(counts.aiChat, providerCalls); assert.equal(await cards.count(), 0);
    await sendText('帮我安排明天复习30分钟，09:00-12:00');
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    assert.equal(await cards.getByLabel('开始日期', { exact: true }).inputValue(), '2026-10-14');
    await cards.getByRole('button', { name: '取消全部', exact: true }).click(); await cards.waitFor({ state: 'hidden' });
    assert.equal(stores[0].readState().events.length, 1); assert.equal(errors.length, 0, errors.join('\n'));
    await fs.writeFile(path.join(output, 'e2e-result.json'), JSON.stringify({ passed: true, errors, screenshots: 3, providerDatesGuardedBeforeProposal: true, timestampsPersisted: true, legacyUndated: true, proposalConfirmCancelPassed: true, isolatedDataOnly: true }, null, 2));
    console.log('PASS: actual renderer, past/wrong-Friday replies blocked before Proposal, correct Friday confirmed, timestamp persistence/reload, 3 viewport sizes, deterministic planning and cancellation');
  } finally {
    await browser?.close(); stores.forEach(store => store.close());
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

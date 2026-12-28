// Run after pnpm desktop:renderer. The provider only accepts requests from this isolated fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');

const scheduleRequest = '帮我安排明天复习，09:00-12:00';

function provider(schedule) {
  const { net } = require('electron');
  global.requests = [];
  global.planningStarted = Promise.withResolvers();
  global.tasksStarted = Promise.withResolvers();
  global.planningCancelled = Promise.withResolvers();
  global.releaseTasks = Promise.withResolvers();
  net.fetch = async (url, options) => {
    if (url !== 'https://fixture.invalid/v1/chat/completions') throw Error('Unexpected model endpoint');
    const { messages, tools = [] } = JSON.parse(options.body);
    const input = JSON.parse(messages.find(message => message.role === 'user').content);
    const last = messages.at(-1);
    const request = { prompt: messages[0].content, input, last, tools: tools.map(tool => tool.function.name) };
    global.requests.push(request);
    const respond = message => ({ ok: true, text: async () => JSON.stringify({ choices: [{ message }] }) });
    const json = value => respond({ content: JSON.stringify(value) });
    if (Array.isArray(input) && input.at(-1)?.text?.endsWith('你好测试')) {
      return json({ intent: 'chat', reply: '普通聊天已收到', actions: [] });
    }
    if (Array.isArray(input.runs)) {
      const task = (role, goal) => ({ type: 'NEW', goal, jobs: [{ id: role, role, goal, dependsOn: [] }] });
      if (input.text === schedule) return json({ actions: [task('planning', schedule)] });
      if (input.text === '查看今日课程，同时列出待办') {
        return json({ actions: [task('planning', '查看今日课程'), task('tasks', '列出待办')] });
      }
      if (input.text === '还在吗？') return json({ actions: [{ type: 'CHAT', text: '我还在，可以继续聊。' }] });
      if (input.text === '也列出已完成的任务' || input.text === '60分钟') {
        const target = input.runs.find(run => input.targetId ? run.runId === input.targetId : run.goal === schedule);
        return json({ actions: [{
          type: 'SUPPLEMENT', runId: target.runId, questionId: target.questions[0].questionId, content: input.text,
        }] });
      }
    }
    if (input.goal === schedule) {
      return respond({ content: null, tool_calls: [{
        id: 'schedule', type: 'function', function: { name: 'calendar_propose', arguments: '{}' },
      }] });
    }
    if (input.goal === '查看今日课程') {
      global.planningStarted.resolve(request);
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => {
          global.planningCancelled.resolve();
          reject(options.signal.reason);
        }, { once: true });
      });
    }
    if (input.goal === '列出待办') {
      if (!input.updates.length) {
        global.tasksStarted.resolve(request);
        await global.releaseTasks.promise;
        return json({ question: '是否包含已完成的任务？' });
      }
      if (last.role === 'tool') return json({ answer: '任务清单为空。' });
      return respond({ content: null, tool_calls: [{
        id: 'list', type: 'function', function: { name: 'tasks_list', arguments: JSON.stringify({ includeCompleted: true }) },
      }] });
    }
    throw Error('Unexpected provider request');
  };
}

async function verify() {
  const parent = path.resolve(__dirname, '../work');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'butler-'));
  const profile = path.join(root, 'profile');
  fs.mkdirSync(profile);
  const bootstrap = path.join(root, 'fixture.cjs');
  fs.writeFileSync(bootstrap, `
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(profile)});
    app.setPath('sessionData', ${JSON.stringify(profile)});
    if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
    const loadFile = BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile = function(...args) {
      this.webContents.setBackgroundThrottling(false);
      return loadFile.apply(this, args);
    };
    (${provider.toString()})(${JSON.stringify(scheduleRequest)});
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});
  `);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.QISHI_DESKTOP_DEV_URL;
  delete env.QISHI_DEV_RESTART_SESSION;
  let application;
  try {
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    const errors = [];
    const watch = page => {
      page.setDefaultTimeout(12000);
      page.on('pageerror', error => errors.push(error.message));
    };
    const initial = await application.firstWindow();
    watch(initial);
    await initial.waitForFunction(() => !!window.qishiDesktop?.saveAiConfig);
    await initial.evaluate(() => window.qishiDesktop.saveAiConfig({
      endpoint: 'https://fixture.invalid/v1', model: 'synthetic', apiKey: '',
    }));
    // Run the same bundle with the development preload. Inspect the renderer's
    // report directly, so main-process AI and SQLite blockers cannot mask a regression.
    const opened = application.waitForEvent('window', { timeout: 30000 });
    application.once('window', watch);
    await application.evaluate(async ({ BrowserWindow, ipcMain }, preload) => {
      const original = BrowserWindow.getAllWindows()[0];
      const idle = { phase: 'idle', requestId: null, status: 'waiting', reasons: [] };
      ipcMain.handle('qishi:dev-restart:state', () => idle);
      let probe;
      ipcMain.handle('qishi:dev-restart:request', async ({ sender }) => {
        probe = Promise.withResolvers();
        const timeout = setTimeout(() => probe.reject(Error('Missing renderer readiness report')), 12000);
        sender.send('qishi:dev-restart:check', { requestId: 'fixture', preserveChatDraft: false });
        try { return await probe.promise; } finally { clearTimeout(timeout); }
      });
      ipcMain.handle('qishi:dev-restart:respond', ({ sender }, report) => {
        sender.send('qishi:dev-restart:state', idle);
        probe.resolve(report);
      });
      global.confirmStarted = Promise.withResolvers();
      global.releaseConfirmation = Promise.withResolvers();
      ipcMain.removeHandler('qishi:personal:proposal:apply');
      ipcMain.handle('qishi:personal:proposal:apply', async () => {
        global.confirmStarted.resolve(true);
        await global.releaseConfirmation.promise;
        throw Error('Synthetic write failure');
      });
      const host = new BrowserWindow({ width: 1440, height: 920, webPreferences: {
        preload, additionalArguments: ['--qishi-dev-restart'], backgroundThrottling: false,
      } });
      await host.loadURL(original.webContents.getURL());
      original.close();
    }, path.resolve(__dirname, 'preload.cjs'));
    const page = await opened;
    const restart = () => page.evaluate(() => window.qishiDesktop.devRestart.request());
    const button = name => page.getByRole('button', { name, exact: true });
    const composer = page.getByLabel('AI 消息', { exact: true });
    const panel = page.getByRole('region', { name: '管家任务' });
    async function send(text) {
      await composer.fill(text);
      await button('发送').click();
    }
    async function sendWithIme(text, reply) {
      const count = () => application.evaluate(() => global.requests.length);
      const before = await count();
      await composer.fill(text);
      const accepted = await composer.evaluate(element =>
        [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }].map(properties =>
          element.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter', bubbles: true, cancelable: true, ...properties,
          }))));
      assert.deepEqual(accepted, [true, true], 'let the input method handle composition');
      await composer.press('Shift+Enter');
      assert.equal(await composer.inputValue(), text + '\n');
      assert.equal(await count(), before);
      await composer.press('Enter');
      await page.locator('.chat-message.assistant').filter({ hasText: reply }).waitFor();
      assert.equal(await count(), before + 1);
      assert.equal(await composer.inputValue(), '');
    }
    const waitForProvider = key => application.evaluate(async (_electron, name) => {
      const step = global[name];
      const timeout = setTimeout(() => step.reject(Error('Missing provider event: ' + name)), 12000);
      try { return await step.promise; } finally { clearTimeout(timeout); }
    }, key);

    await button('AI 助理').click();
    await button('管家').click();
    await panel.waitFor();
    await send('查看今日课程，同时列出待办');
    // Neither specialist can finish before both have started and a separate chat has returned.
    const planning = await waitForProvider('planningStarted');
    const tasks = await waitForProvider('tasksStarted');
    await button('退出管家模式').click();
    const running = await restart();
    assert.equal(running.status, 'waiting');
    assert.ok(running.reasons.includes('ai_request'));
    await button('管家 · 2 项未完成').click();
    assert.notEqual(planning.prompt, tasks.prompt);
    assert.doesNotMatch(JSON.stringify(planning.input), /列出待办/);
    assert.doesNotMatch(JSON.stringify(tasks.input), /查看今日课程/);
    assert.ok(planning.tools.includes('calendar_courses') && !planning.tools.includes('tasks_complete_proposal'));
    assert.ok(tasks.tools.includes('tasks_list') && !tasks.tools.includes('calendar_courses'));
    await sendWithIme('还在吗？', '我还在，可以继续聊。');
    await button('取消任务 查看今日课程').click();
    await waitForProvider('planningCancelled');
    await button('继续任务 查看今日课程').waitFor();
    await application.evaluate(() => global.releaseTasks.resolve());
    await panel.getByText('是否包含已完成的任务？').waitFor();
    await button('回复任务 列出待办').click();
    await button('取消指定').click();
    await button('回复任务 列出待办').click();
    await button('取消指定').waitFor();
    assert.equal(await composer.evaluate(element => document.activeElement === element), true);
    await send('也列出已完成的任务');
    await button('追问任务 列出待办').waitFor();
    await panel.getByRole('button', { name: /已完成.*列出待办/ }).click();
    await panel.getByText('任务清单为空。', { exact: false }).waitFor();

    const requests = await application.evaluate(() => global.requests);
    const turns = requests.filter(request => Array.isArray(request.input.runs));
    assert.equal(requests.length, 7);
    assert.match(turns[0].prompt, /管家/);
    assert.deepEqual(turns.map(request => request.input.text), ['查看今日课程，同时列出待办', '还在吗？', '也列出已完成的任务']);
    assert.ok(turns.every(request => !request.tools.length && request.prompt === turns[0].prompt));
    assert.deepEqual(turns[1].input.runs.map(run => run.status), ['running', 'running']);
    const reply = turns[2].input;
    assert.equal(reply.runs.find(run => run.runId === reply.targetId).goal, '列出待办');
    const result = requests.find(request => request.last.tool_call_id === 'list');
    assert.match(JSON.stringify(result.input.updates), /也列出已完成的任务/);
    assert.equal(JSON.parse(result.last.content).total, 0);
    const calendar = () => page.evaluate(async () => {
      const { calendarRevision, tasks, events } = await window.qishiDesktop.loadState();
      return { calendarRevision, tasks, events };
    });
    const pending = () => page.evaluate(() => window.qishiDesktop.listPlanProposals());
    const cards = page.getByRole('region', { name: '待确认安排' });
    const handoff = button('查看排程草案 ' + scheduleRequest);
    const baseline = await calendar();
    assert.equal(baseline.tasks.length + baseline.events.length, 0);
    await send(scheduleRequest);
    await panel.getByText('这项安排需要多少分钟？').waitFor();
    assert.deepEqual(await pending(), []);
    // No pinned target. The butler must match the short reply to the outstanding question.
    await send('60分钟');
    await handoff.waitFor();
    const planningRequests = await application.evaluate((_, offset) => global.requests.slice(offset), requests.length);
    assert.equal(planningRequests.length, 4);
    const [, firstPlan, duration, updatedPlan] = planningRequests;
    assert.equal(duration.input.targetId, undefined);
    assert.equal(duration.input.runs.find(run => run.goal === scheduleRequest).questions.length, 1);
    assert.ok([firstPlan, updatedPlan].every(request => request.tools.includes('calendar_propose')));
    assert.deepEqual(updatedPlan.input.updates, ['60分钟']);
    assert.equal(await cards.count(), 0);
    assert.deepEqual(await pending(), []);
    assert.deepEqual(await calendar(), baseline);

    await button('清理失效草案 ' + scheduleRequest).click();
    await panel.getByText('没有可清理的失效草案。').waitFor();
    assert.equal(await handoff.count(), 1);
    assert.deepEqual(await pending(), []);
    assert.deepEqual(await calendar(), baseline);

    await handoff.click();
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    const staged = await pending();
    assert.equal(staged.length, 1);
    assert.equal(staged[0].baseRevision, baseline.calendarRevision);
    assert.equal(staged[0].actions.length, 1);
    const slot = staged[0].actions[0];
    assert.match(slot.title, /复习/);
    assert.deepEqual([slot.startTime, slot.endTime], ['09:00', '10:00']);
    assert.deepEqual(await calendar(), baseline);
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await waitForProvider('confirmStarted');
    const confirming = await restart();
    assert.equal(confirming.status, 'waiting');
    assert.ok(confirming.reasons.includes('proposal_pending'));
    const cancel = cards.getByRole('button', { name: '取消全部', exact: true });
    assert.ok(await cancel.isDisabled());
    assert.ok(await cards.getByRole('button', { name: '正在保存…' }).isDisabled());
    await composer.fill('未发送的输入');
    assert.ok(await button('发送').isDisabled());
    await composer.press('Enter');
    assert.equal(await composer.inputValue(), '未发送的输入');
    await composer.fill('');
    await application.evaluate(() => global.releaseConfirmation.resolve());
    await cards.getByRole('alert').waitFor();
    assert.equal((await pending()).length, 1);
    assert.deepEqual(await calendar(), baseline);
    assert.equal(await application.evaluate(() => global.requests.length), requests.length + 4);
    await cancel.click();
    await cards.waitFor({ state: 'hidden' });
    assert.deepEqual(await pending(), []);
    assert.deepEqual(await calendar(), baseline);
    assert.equal(await handoff.count(), 0);
    await button('退出管家模式').click();
    await sendWithIme('你好测试', '普通聊天已收到');
    await button('问资料').waitFor();
    assert.equal((await restart()).status, 'ready');
    console.log('PASS: active butler and confirmation block restart, concurrent changes stay blocked and cancellation restores readiness');
    assert.deepEqual(errors, []);
    console.log('PASS: butler dispatch, parallel specialists, concurrent chat, scoped cancellation, targeted reply, read-only tools and explicit scheduling handoff without calendar writes');
  } finally {
    await application?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

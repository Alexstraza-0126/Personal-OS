// Build desktop:renderer in both worktrees, then pass the 7b807e2 worktree as argv[2].
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { execFileSync } = require('node:child_process');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');

const current = path.resolve(__dirname, '..');
const previous = path.resolve(process.argv[2] || '.');
const baseline = '7b807e257333ad41195b988accc89b93cb01bd84';

// This function runs inside the launched Electron main process. No request leaves the fixture.
function intercept(role, marker, legacy) {
  const { net } = require('electron');
  global.requests = [];
  net.fetch = async (url, options) => {
    if (url !== 'https://fixture.invalid/v1/chat/completions') throw Error('Unexpected endpoint');
    global.requests.push(options.body);
    const respond = message => ({ ok: true, text: async () => JSON.stringify({ choices: [{ message }] }) });
    const json = value => respond({ content: JSON.stringify(value) });
    if (legacy) return json({ intent: 'chat', reply: '普通聊天已回复', actions: [] });
    const { messages } = JSON.parse(options.body);
    const input = JSON.parse(messages.find(message => message.role === 'user').content);
    if (Array.isArray(input.runs)) {
      const goal = role === 'knowledge' ? '查找交付要求' : '查找膳食记录';
      return json({ actions: [{ type: 'NEW', goal, jobs: [{ id: 'lookup', role, goal, dependsOn: [] }] }] });
    }
    if (messages.at(-1).role === 'tool') {
      return json(role === 'knowledge' ? { answer: marker + ' [E1]', citations: ['E1'] } : { answer: marker });
    }
    const [name, args] = role === 'knowledge'
      ? ['knowledge_search', { queries: ['交付要求'] }] : ['nutrition_day', { date: '2026-10-20' }];
    return respond({ content: null, tool_calls: [{ id: 'lookup', type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] });
  };
}

async function until(condition, label) {
  const end = Date.now() + 15000;
  do {
    if (await condition()) return;
    await delay(60);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + label);
}

async function sharing(page, shareHealth) {
  const enabled = await page.evaluate(async value => {
    const api = window.qishiDesktop;
    const state = await api.loadState();
    const health = state.health ?? { version: 1, advice: [], recovery: [] };
    await api.agenda.commit({
      scope: 'fitness', id: crypto.randomUUID(), issuedAt: Date.now(), generation: state.profileGeneration,
      expectedCalendarRevision: state.calendarRevision, baseWellness: state.baseWellness,
      patch: { health: { ...health, preferences: { ...health.preferences, shareHealth: value } } },
    });
    return (await api.loadState()).health.preferences.shareHealth;
  }, shareHealth);
  assert.equal(enabled, shareHealth);
}

async function roundTrip(role) {
  const parent = path.join(current, 'work');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'rollback-'));
  // Development builds only accept fixture profiles under their own work/.
  // Move the closed profile as a unit. Do not recreate or import either DB.
  const oldParent = path.join(previous, 'work');
  fs.mkdirSync(oldParent, { recursive: true });
  const oldRoot = fs.mkdtempSync(path.join(oldParent, 'rollback-'));
  let profile = path.join(root, 'profile');
  const folder = path.join(root, 'source');
  const marker = 'SYNTHETIC_BUTLER_913_' + role;
  const question = '帮我查询 ' + role + '_USER_913';
  fs.mkdirSync(profile);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '说明.md'), '交付要求是提交一份合成报告。');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.QISHI_DESKTOP_DEV_URL;
  delete env.QISHI_DEV_RESTART_SESSION;

  async function launch(worktree, run) {
    const destination = path.join(worktree === previous ? oldRoot : root, 'profile');
    if (profile !== destination) {
      fs.renameSync(profile, destination);
      profile = destination;
    }
    const bootstrap = path.join(root, 'fixture.cjs');
    fs.writeFileSync(bootstrap, `
      const { app, dialog, BrowserWindow } = require('electron');
      app.setPath('userData', ${JSON.stringify(profile)});
      app.setPath('sessionData', ${JSON.stringify(profile)});
      if (process.platform === 'linux') app.requestSingleInstanceLock = () => true;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(folder)}] });
      const load = BrowserWindow.prototype.loadFile;
      BrowserWindow.prototype.loadFile = function(...args) {
        this.webContents.setBackgroundThrottling(false);
        return load.apply(this, args);
      };
      (${intercept.toString()})(${JSON.stringify(role)}, ${JSON.stringify(marker)}, ${worktree === previous});
      require(${JSON.stringify(path.join(worktree, 'desktop/main.cjs'))});
    `);
    const app = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    try {
      const page = await app.firstWindow();
      assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
      page.setDefaultTimeout(12000);
      const button = name => page.getByRole('button', { name, exact: true });
      await page.waitForFunction(() => !!window.qishiDesktop?.knowledge);
      const send = async text => {
        await page.getByLabel('AI 消息', { exact: true }).fill(text);
        await button('发送').click();
      };
      const history = () => page.evaluate(async () => (await window.qishiDesktop.loadState()).chatHistory);
      await run({ app, page, button, send, history });
    } finally { await app.close(); }
  }

  let original, folderId, requests, appended;
  try {
    await launch(current, async ({ page, button, send, history }) => {
      await page.evaluate(() => window.qishiDesktop.saveAiConfig({
        endpoint: 'https://fixture.invalid/v1', model: 'synthetic', apiKey: '',
      }));
      if (role === 'knowledge') {
        folderId = await page.evaluate(async () => {
          const api = window.qishiDesktop.knowledge;
          const { id } = await api.addFolder();
          await api.scanFolder(id);
          const [file] = (await api.listFiles({ folderId: id })).files;
          await api.parseFile(file.hash);
          return id;
        });
        await until(() => page.evaluate(async () =>
          (await window.qishiDesktop.knowledge.getSearchIndexInfo()).parsedFiles === 1), 'index');
      } else await sharing(page, true);

      // Simulate an earlier preview profile that stored only the butler flag.
      await page.evaluate(async () => {
        const api = window.qishiDesktop;
        const state = await api.loadState();
        await api.agenda.commit({
          scope: 'assistant', id: crypto.randomUUID(), issuedAt: Date.now(),
          generation: state.profileGeneration, expectedCalendarRevision: state.calendarRevision,
          baseChat: state.baseChat, patch: { chatHistory: [
            { role: 'user', text: 'ORDINARY_CONTEXT_913' },
            { role: 'user', text: 'PREVIEW_USER_913', butler: true },
            { role: 'assistant', text: 'PREVIEW_REPLY_913', butler: true },
          ] },
        });
      });
      await page.reload();
      await button('AI 助理').click();
      await button('管家').click();
      await send(question);
      await until(async () => (await history())?.at(-1)?.text.includes(marker), role + ' reply');
      original = await history();
      assert.equal(original.at(-2).text, question);
      assert.ok(original.at(-1).butler && original.at(-2).butler);
      if (role === 'knowledge') {
        assert.ok(original.at(-1).citations[0].citationId);
        await page.evaluate(id => window.qishiDesktop.knowledge.setFolderEnabled(id, false), folderId);
      } else await sharing(page, false);
    });

    await launch(previous, async ({ app, page, button, send, history }) => {
      assert.deepEqual(await history(), original);
      if (role === 'health') assert.equal(await page.evaluate(async () =>
        (await window.qishiDesktop.loadState()).health.preferences.shareHealth), false);
      await button('AI 助理').click();
      await send('你好');
      await until(async () => (await history())?.at(-1)?.text === '普通聊天已回复', 'legacy reply');
      requests = await app.evaluate(() => global.requests);
      appended = await history();
      assert.deepEqual(appended.slice(0, -2), original);
      assert.equal(appended.at(-2).text, '你好');
    });

    await launch(current, async ({ page, button, history }) => {
      assert.deepEqual(await history(), appended);
      await button('AI 助理').click();
      await page.locator('.chat-message.assistant').filter({ hasText: marker }).waitFor();
      if (role === 'knowledge') {
        const source = page.locator('.answer-sources button').filter({ hasText: '[E1]' });
        await source.click();
        await page.locator('.answer-sources output').filter({ hasText: '暂时无法访问' }).waitFor();
        assert.equal(await page.locator('.answer-sources blockquote').count(), 0);
        await page.evaluate(id => window.qishiDesktop.knowledge.setFolderEnabled(id, true), folderId);
        await page.reload();
        await button('AI 助理').click();
        await source.click();
        await page.locator('.answer-sources blockquote').filter({ hasText: '交付要求' }).waitFor();
      }
    });
    assert.equal(requests.length, 1);
    assert.match(requests[0], /你好/);
    assert.ok(!requests[0].includes(marker), role + ': legacy request included the private reply');
    assert.ok(!requests[0].includes(question), role + ': legacy request included the private question');
    assert.match(requests[0], /ORDINARY_CONTEXT_913/);
    assert.doesNotMatch(requests[0], /PREVIEW_USER_913|PREVIEW_REPLY_913|交付要求|合成报告/);
    assert.equal(original[1].text, 'PREVIEW_USER_913');
    assert.equal(original[2].text, 'PREVIEW_REPLY_913');
    console.log('PASS', role, 'new → 7b807e2 → new, local history preserved and complete legacy request isolated');
  } finally {
    assert.equal(path.dirname(oldRoot), oldParent);
    fs.rmSync(oldRoot, { recursive: true, force: true, maxRetries: 3 });
    assert.equal(path.dirname(root), parent);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function verify() {
  assert.equal(execFileSync('git', ['-C', previous, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), baseline);
  for (const dir of [current, previous]) assert.ok(fs.existsSync(path.join(dir, 'desktop-dist/index.html')));
  for (const role of ['knowledge', 'health']) {
    try { await roundTrip(role); }
    catch (error) { console.error(role, error); process.exitCode = 1; }
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

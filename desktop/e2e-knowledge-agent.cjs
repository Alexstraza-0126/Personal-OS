// Run after pnpm desktop:renderer. Real Electron/SQLite/Workers with a local, scripted provider.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');

function provider() {
  const { net } = require('electron');
  global.requests = [];
  global.noticeRequest = Promise.withResolvers();
  global.stopRequest = Promise.withResolvers();
  global.generationStopped = Promise.withResolvers();
  global.editRequest = Promise.withResolvers();
  net.fetch = async (url, options) => {
    if (url !== 'https://fixture.invalid/v1/chat/completions') throw Error('Unexpected model endpoint');
    const payload = JSON.parse(options.body);
    global.requests.push(payload);
    const respond = message => ({ ok: true, text: async () => JSON.stringify({ choices: [{ message }] }) });
    const call = (id, name, args) => respond({
      content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    });
    switch (global.requests.length) {
      case 1: return call('catalog', 'knowledge_catalog', { keyword: '作业' });
      case 2: return call('search', 'knowledge_search', { queries: ['交付要求', '交付时间'] });
      case 3: return call('read', 'knowledge_read', { evidenceId: 'E1', direction: 'after' });
      case 4: return respond({ content: JSON.stringify({ answer: '交一份合成报告。[E3] 截止周三。[E2]', citations: ['E3', 'E2'] }) });
      case 5: return respond({ content: JSON.stringify({ calls: [{ name: 'knowledge_search', arguments: { queries: ['交付要求'] } }] }) });
      case 6: return respond({ content: JSON.stringify({ answer: '已找到相关要求。[E1]', citations: ['E1'] }) });
      case 7: return respond({ content: JSON.stringify({ intent: 'chat', reply: '普通对话已恢复', actions: [] }) });
      case 8: return call('notice', 'knowledge_search', { queries: ['交付时间', '交付要求'] });
      case 9:
        await new Promise(resolve => {
          global.resumeNotice = resolve;
          global.noticeRequest.resolve(payload);
        });
        return call('repeat-paused', 'knowledge_catalog', { keyword: '停用前回声：周三交付' });
      case 10: {
        const current = payload.messages.findLast(message => message.role === 'user' && message.content.includes('"question"'));
        const { overview } = JSON.parse(current.content);
        const { id } = overview.evidence.find(item => item.text.includes('交付要求'));
        return respond({ content: JSON.stringify({ answer: '作业说明里列有交付要求。[' + id + ']', citations: [id] }) });
      }
      case 11:
        global.stopRequest.resolve(payload);
        return new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => {
            global.generationStopped.resolve();
            reject(options.signal.reason);
          }, { once: true });
        });
      case 12: return respond({ content: JSON.stringify({ answer: '@catalog', citations: [] }) });
      case 13: return respond({ content: JSON.stringify({ answer: '@count', citations: [] }) });
      case 14:
      case 19: return call('assignment', 'knowledge_search', { queries: ['交付时间', '交付要求'] });
      case 15:
      case 20: return respond({ content: JSON.stringify({ answer: 'SYNTHETIC_A_913，已核对作业说明中的交付要求。[E2]', citations: ['E2'] }) });
      case 16:
      case 21: return respond({ content: JSON.stringify({ answer: '@count', citations: [] }) });
      case 17:
        await new Promise(resolve => {
          global.failEdit = resolve;
          global.editRequest.resolve(payload);
        });
        throw Error('合成网络故障');
      case 18: return respond({ content: JSON.stringify({ answer: '@count', citations: [] }) });
      default: throw Error('Unexpected extra request');
    }
  };
}

async function verify() {
  const parent = path.resolve(__dirname, '../work');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'knowledge-agent-'));
  const profile = path.join(root, 'profile');
  const folder = path.join(root, '合成资料');
  const other = path.join(root, '补充通知');
  fs.mkdirSync(other);
  const notice = path.join(other, '课堂通知.md');
  fs.writeFileSync(notice, '交付时间为周三。SYNTHETIC_A_913');
  fs.mkdirSync(profile);
  fs.mkdirSync(folder);
  const assignment = path.join(folder, '作业说明.md');
  function restoreAssignment() {
    fs.writeFileSync(assignment, '交付要求' + '甲'.repeat(236) + '交一份合成报告。' + '乙'.repeat(800) + '文末不应传输');
    // Restore the indexed timestamp as well as the exact content after the stale-citation check.
    const stamp = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(assignment, stamp, stamp);
  }
  restoreAssignment();
  const bootstrap = path.join(root, 'fixture.cjs');
  fs.writeFileSync(bootstrap, `
    const { app, dialog, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(profile)});
    app.setPath('sessionData', ${JSON.stringify(profile)});
    // Each fixture owns a unique profile. Linux runners may lack Unix-domain sockets.
    if (process.platform === "linux") app.requestSingleInstanceLock = () => true;
    const folders = ${JSON.stringify([folder, other])};
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] });
    BrowserWindow.prototype.show = function() {};
    const loadFile = BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile = function(...args) {
      this.webContents.setBackgroundThrottling(false);
      return loadFile.apply(this, args);
    };
    (${provider.toString()})();
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});
  `);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.QISHI_DESKTOP_DEV_URL;
  delete env.QISHI_DEV_RESTART_SESSION;
  let application;
  try {
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    const page = await application.firstWindow();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => !!window.qishiDesktop?.knowledge?.knowledgeTool);
    const [, noticeFolderId] = await page.evaluate(async () => {
      const { knowledge, saveAiConfig } = window.qishiDesktop;
      await saveAiConfig({ endpoint: 'https://fixture.invalid/v1', model: 'synthetic', apiKey: '' });
      const ids = [];
      for (let index = 0; index < 2; index++) {
        const { id } = await knowledge.addFolder();
        ids.push(id);
        await knowledge.scanFolder(id);
        const file = (await knowledge.listFiles({ folderId: id })).files[0];
        await knowledge.parseFile(file.hash);
      }
      return ids;
    });
    await page.waitForFunction(async () => (await window.qishiDesktop.knowledge.getSearchIndexInfo()).parsedFiles === 2);
    const button = name => page.getByRole('button', { name, exact: true });
    await page.reload();
    await button('AI 助理').click();
    const draftInput = page.getByLabel('AI 消息', { exact: true });
    const character = page.locator('.ai-character-pane');
    const conversation = page.locator('.ai-conversation-pane');
    async function checkCollapse(hint) {
      const notice = page.locator('.ai-page > header').getByText(hint);
      await notice.waitFor();
      await draftInput.fill('界面重排保留草稿');
      await character.waitFor({ state: 'visible' });
      const before = await conversation.boundingBox();
      await button('折叠角色栏').press('Enter');
      assert.equal(await button('展开角色栏').getAttribute('aria-expanded'), 'false');
      await character.waitFor({ state: 'hidden' });
      assert.equal(await character.isVisible(), false);
      await page.waitForFunction(({ width, height }) => {
        const box = document.querySelector('.ai-conversation-pane')?.getBoundingClientRect();
        return box && (box.width > width || box.height > height);
      }, before);
      const after = await conversation.boundingBox();
      assert.ok(after.width > before.width || after.height > before.height);
      assert.equal(await draftInput.inputValue(), '界面重排保留草稿');
      assert.ok(await notice.isVisible());
      await button('展开角色栏').press('Space');
      assert.equal(await button('折叠角色栏').getAttribute('aria-expanded'), 'true');
      // The button state can update before the character has a visible layout box.
      await character.waitFor({ state: 'visible' });
      assert.equal(await character.isVisible(), true);
      assert.equal(await draftInput.inputValue(), '界面重排保留草稿');
      assert.ok(await notice.isVisible());
    }

    await checkCollapse('对话保存在本机');
    await button('管家').click();
    await checkCollapse('管家可并行处理多项任务');
    await page.getByRole('region', { name: '管家任务' }).waitFor();
    assert.equal(await page.locator('.ai-empty-state').count(), 0);
    await button('退出管家模式').click();
    await button('问资料').click();
    await page.getByLabel('工具调用方式').waitFor();
    await checkCollapse('资料问答保存在本机');
    assert.equal(await application.evaluate(() => global.requests.length), 0);
    assert.equal(await page.locator('.knowledge-mode').getByRole('combobox').count(), 1);
    async function send(text) {
      await page.getByLabel('AI 消息', { exact: true }).fill(text);
      await button('发送').click();
    }
    const waitForProvider = key => application.evaluate(async (_electron, name) => {
      const step = global[name];
      const timeout = setTimeout(() => step.reject(Error('Missing provider event: ' + name)), 12000);
      try { return await step.promise; }
      finally { clearTimeout(timeout); }
    }, key);
    await send('根据作业资料查找交付要求和交付时间');
    const source = page.locator('.answer-sources button').filter({ hasText: '[E3]' });
    await source.click();
    await page.locator('.answer-sources blockquote').filter({ hasText: '交一份合成报告' }).waitFor();
    await button('固定此引用').click();
    await page.locator('.answer-sources button').filter({ hasText: '[E2]' }).click();
    await page.locator('.answer-sources blockquote').filter({ hasText: '交付时间为周三' }).waitFor();
    assert.equal(await page.locator('.answer-sources blockquote').count(), 2);
    await button('取消固定').click();
    assert.equal(await page.locator('.answer-sources blockquote').count(), 1);
    await page.getByLabel('工具调用方式').selectOption('json');
    await send('再检查一下要求');
    await page.getByText('已找到相关要求。[E1]', { exact: true }).waitFor();
    await button('退出资料问答').click();
    await button('问资料').click();
    assert.equal(await page.getByLabel('工具调用方式').inputValue(), 'json');
    await button('退出资料问答').click();
    await send('你好');
    await page.getByText('普通对话已恢复', { exact: true }).waitFor();

    const requests = await application.evaluate(() => global.requests);
    assert.equal(requests.length, 7);
    assert.deepEqual(requests[0].tools.map(tool => tool.function.name), ['knowledge_catalog', 'knowledge_search', 'knowledge_read']);
    assert.equal(JSON.parse(requests[0].messages.at(-1).content).overview.data.searchable, 2);
    assert.doesNotMatch(JSON.stringify(requests[0].messages), /交一份合成报告|甲甲甲|周三/);
    assert.match(requests[1].messages.at(-1).content, /作业说明/);
    assert.equal(requests[2].messages.at(-1).tool_call_id, 'search');
    assert.match(requests[2].messages.at(-1).content, /交付时间为周三/);
    assert.match(requests[3].messages.at(-1).content, /交一份合成报告/);
    assert.doesNotMatch(JSON.stringify(requests), /文末不应传输|knowledge-agent-|[a-f0-9]{64}/);
    assert.equal(requests[4].tools, undefined);
    assert.equal(requests[4].response_format.type, 'json_object');
    assert.equal(requests[6].tools, undefined);
    assert.doesNotMatch(JSON.stringify(requests[6].messages), /合成报告|作业资料|交付要求|再检查一下/);
    await page.waitForFunction(async () => (await window.qishiDesktop.loadState()).chatHistory?.at(-1)?.text === '普通对话已恢复');
    const { chatHistory, tasks, events } = await page.evaluate(() => window.qishiDesktop.loadState());
    assert.doesNotMatch(JSON.stringify(chatHistory), /甲甲甲|乙乙乙|knowledge_search|contentFingerprint/);
    assert.equal(tasks.length + events.length, 0);
    await page.reload();
    await button('AI 助理').click();
    await button('问资料').waitFor();
    await source.click();
    await page.locator('.answer-sources blockquote').filter({ hasText: '交一份合成报告' }).waitFor();
    fs.writeFileSync(assignment, '更新后的交付要求。');
    await source.click();
    await page.getByText('原文已变化或暂时无法访问，请检查来源并重新检索。').waitFor();
    assert.equal(await page.locator('.answer-sources blockquote').count(), 0);
    restoreAssignment();

    // Both excerpts reached the provider before one of the folders was disabled.
    const setNoticeEnabled = enabled => page.evaluate(({ id, value }) =>
      window.qishiDesktop.knowledge.setFolderEnabled(id, value), { id: noticeFolderId, value: enabled });
    await button('问资料').click();
    const mixedQuestion = '请核对交付要求和时间';
    await send(mixedQuestion);
    await button('停止生成').waitFor();
    const pending = await waitForProvider('noticeRequest');
    assert.equal(pending.messages.at(-1).tool_call_id, 'notice');
    assert.match(pending.messages.at(-1).content, /交付时间为周三/);
    assert.equal(JSON.parse(pending.messages.find(message => message.role === 'user').content).overview.data.total, 2);
    const prior = JSON.parse(pending.messages.at(-1).content).evidence;
    assert.equal(prior.length, 2);
    assert.match(prior.find(item => item.text.includes('交付时间为周三')).title, /课堂通知/);
    const active = prior.find(item => item.text.includes('交付要求'));
    assert.match(active.title, /作业说明/);
    const paused = await setNoticeEnabled(false);
    assert.equal(paused.enabled, false);
    await application.evaluate(() => global.resumeNotice());
    await button('停止生成').waitFor({ state: 'hidden' });
    const afterPause = await application.evaluate(() => global.requests.slice(9));
    assert.doesNotMatch(JSON.stringify(afterPause), /交付时间为周三/, 'A disabled source was replayed in a later model request');
    assert.equal(afterPause.length, 1, 'The turn should continue once using only the remaining evidence');
    assert.doesNotMatch(JSON.stringify(afterPause), /课堂通知|补充通知|周三|SYNTHETIC_A_913|停用前回声|repeat-paused|文末不应传输|[a-f0-9]{64}/);
    const refreshed = afterPause[0].messages;
    assert.doesNotMatch(refreshed.map(message => message.content).join('\n'), /"(?:total|searchable|count)":\s*2\b/);
    const current = refreshed.findLast(message => message.role === 'user' && message.content.includes('"question"'));
    const { question: original, overview } = JSON.parse(current.content);
    assert.equal(original, mixedQuestion);
    assert.equal(overview.data.total, 1);
    const catalog = await page.evaluate(() => window.qishiDesktop.knowledge.knowledgeTool({ name: 'knowledge_catalog', args: {} }));
    assert.deepEqual(overview.data, catalog.data);
    assert.deepEqual(overview.evidence, [active], 'The remaining source must retain its original evidence ID');
    const cited = page.locator('.chat-message.assistant').filter({ hasText: '作业说明里列有交付要求。[' + active.id + ']' });
    await cited.locator('.answer-sources button').click();
    await cited.locator('.answer-sources blockquote').filter({ hasText: '交付要求' }).waitFor();

    // A deliberate stop preserves the question so that "继续" has a referent.
    await button('退出资料问答').click();
    await button('问资料').click();
    const question = '合成问题 A：请列出资料库概览';
    const userRow = text => page.locator('.chat-message.user').filter({ hasText: text });
    await send(question);
    const interrupted = await waitForProvider('stopRequest');
    assert.equal(JSON.parse(interrupted.messages.at(-1).content).question, question);
    await button('停止生成').click();
    await waitForProvider('generationStopped');
    await button('停止生成').waitFor({ state: 'hidden' });
    await userRow(question).waitFor();
    await send('继续');
    const catalogReply = page.locator('.chat-message.assistant').filter({ hasText: '份可检索正文。' });
    await catalogReply.waitFor();
    const continued = await application.evaluate(() => global.requests[11].messages);
    assert.equal(JSON.parse(continued.at(-1).content).question, '继续');
    const context = continued.slice(1, -1);
    assert.ok(context.some(message => message.role === 'user' && message.content.includes(question)));
    assert.match(JSON.stringify(context), /已停止生成/);
    await page.waitForFunction(async () => (await window.qishiDesktop.loadState()).chatHistory?.at(-1)?.text.includes('份可检索正文。'));
    const savedHistory = () => page.evaluate(async () => (await window.qishiDesktop.loadState()).chatHistory);
    const beforeEdit = await savedHistory();
    assert.equal(beforeEdit.at(-2).text, '继续');

    // Cancelling an edit neither dispatches a request nor changes the saved exchange.
    const edit = userRow('继续').getByRole('button', { name: '编辑', exact: true });
    const editor = page.getByLabel('编辑提问', { exact: true });
    await edit.click();
    assert.equal(await editor.inputValue(), '继续');
    await editor.fill('这条草稿不应发送');
    await button('取消编辑').click();
    await editor.waitFor({ state: 'hidden' });
    await userRow('继续').waitFor();
    await catalogReply.waitFor();
    assert.deepEqual(await savedHistory(), beforeEdit);
    assert.equal(await application.evaluate(() => global.requests.length), 12);

    // Editing replaces only that question and its answer, including in the provider context.
    const replacement = '只统计剩余资料数量';
    await edit.click();
    await editor.fill(replacement);
    await button('重新发送').click();
    const countReply = '资料库中有一份资料。';
    await page.getByText(countReply, { exact: true }).waitFor();
    const afterEdit = await application.evaluate(() => global.requests.slice(12));
    assert.equal(afterEdit.length, 1);
    const resent = afterEdit[0].messages;
    assert.equal(JSON.parse(resent.at(-1).content).question, replacement);
    assert.deepEqual(resent.slice(1, -1), context, 'Only the original stopped exchange should precede the replacement');
    assert.doesNotMatch(JSON.stringify(resent.slice(1)), /份可检索正文。|这条草稿不应发送/);
    assert.equal(await userRow('继续').count(), 0);
    assert.equal(await catalogReply.count(), 0);
    await page.waitForFunction(async reply => (await window.qishiDesktop.loadState()).chatHistory?.at(-1)?.text === reply, countReply);
    const saved = await savedHistory();
    assert.deepEqual(saved.slice(0, -2), beforeEdit.slice(0, -2));
    assert.deepEqual(saved.slice(-2).map(message => message.text), [replacement, countReply]);

    // The model copies A but cites only B. A valid B citation cannot vouch for the entire reply.
    await button('退出资料问答').click();
    assert.equal((await setNoticeEnabled(true)).enabled, true);
    await button('问资料').click();
    const assignmentQuestion = '报告要求是什么？';
    const mixedAnswer = 'SYNTHETIC_A_913，已核对作业说明中的交付要求。[E2]';
    await send(assignmentQuestion);
    await page.getByText(mixedAnswer, { exact: true }).waitFor();
    assert.equal((await setNoticeEnabled(false)).enabled, false);
    const followUp = '现在一共有多少份资料？';
    async function sendFollowUp(text) {
      await send(text);
      await page.waitForFunction(async question => {
        const history = (await window.qishiDesktop.loadState()).chatHistory;
        return history?.at(-2)?.text === question && history.at(-1).role === 'assistant'
          && history.at(-2).knowledgeTurnId === history.at(-1).knowledgeTurnId;
      }, text);
    }
    await sendFollowUp(followUp);
    const finalTurns = await application.evaluate(() => global.requests.slice(13));
    function checkReplay(turns, expectedTotal) {
      assert.equal(turns.length, 3);
      assert.equal(JSON.parse(turns[0].messages.at(-1).content).overview.data.total, 2);
      assert.doesNotMatch(JSON.stringify(turns[0]), /SYNTHETIC_A_913/);
      const evidence = JSON.parse(turns[1].messages.at(-1).content).evidence;
      assert.deepEqual(evidence.map(item => item.id), ['E1', 'E2']);
      assert.match(evidence[0].title, /课堂通知/);
      assert.match(evidence[0].text, /SYNTHETIC_A_913/);
      assert.match(evidence[1].title, /作业说明/);
      assert.match(evidence[1].text, /交付要求甲甲甲/);
      assert.doesNotMatch(evidence[1].text, /SYNTHETIC_A_913/);
      const last = turns[2].messages;
      assert.equal(JSON.parse(last.at(-1).content).overview.data.total, expectedTotal);
      assert.ok(last.some(message => message.role === 'user' && message.content.includes(assignmentQuestion)));
      assert.doesNotMatch(JSON.stringify(turns[2]), /SYNTHETIC_A_91[34]|课堂通知|交付时间为周[三四]|已核对作业说明中的交付要求/);
      // An edited file does not disable the directory. Its course may still appear in the catalog.
      if (expectedTotal === 1) assert.doesNotMatch(JSON.stringify(turns[2]), /补充通知/);
      assert.doesNotMatch(JSON.stringify(last.slice(1, -1)), /补充通知/);
      assert.ok(last.some(message => message.role === 'assistant' && message.content.includes('交付要求甲甲甲')));
      return evidence;
    }
    const evidence = checkReplay(finalTurns, 1);
    assert.equal((await savedHistory()).at(-1).text, countReply);

    // A replacement may exclude its target from the model, but only a successful reply can replace it locally.
    const baseline = await savedHistory();
    const target = baseline.at(-4), oldAnswer = baseline.at(-3);
    assert.equal(target.text, assignmentQuestion);
    assert.equal(oldAnswer.knowledgeTurnId, target.knowledgeTurnId);
    assert.equal(oldAnswer.text, mixedAnswer);
    assert.deepEqual(oldAnswer.citations.map(item => item.id), ['E2']);
    assert.equal(oldAnswer.citations[0].title, evidence[1].title);
    assert.ok(oldAnswer.citations[0].citationId);
    const originalAnswer = page.locator('.chat-message.assistant').filter({ hasText: oldAnswer.text });
    const originalSource = originalAnswer.locator('.answer-sources button').filter({ hasText: '[E2]' });
    const composer = page.getByLabel('AI 消息', { exact: true });
    const independentDraft = '独立草稿，稍后再发送';
    const editedQuestion = '重新统计当前启用的资料总数';
    await composer.fill(independentDraft);
    await userRow(assignmentQuestion).getByRole('button', { name: '编辑', exact: true }).click();
    await editor.fill(editedQuestion);
    await button('重新发送').click();
    const failedAttempt = await waitForProvider('editRequest');
    const duringEdit = await savedHistory();
    const visibleWhilePending = await originalSource.isVisible();
    const pendingDrafts = await editor.evaluateAll(fields => fields.map(field => field.value));
    const pendingComposer = await composer.inputValue();
    await application.evaluate(() => global.failEdit());
    await button('停止生成').waitFor({ state: 'hidden' });

    function checkEditRequest(messages) {
      assert.equal(JSON.parse(messages.at(-1).content).question, editedQuestion);
      assert.ok(messages.slice(1, -1).some(message => message.role === 'user' && message.content.includes(followUp)));
      const sent = JSON.stringify(messages);
      assert.doesNotMatch(sent, /SYNTHETIC_A_913|交付要求甲甲甲/);
      assert.ok(!sent.includes(assignmentQuestion) && !sent.includes(oldAnswer.text));
      assert.ok(!sent.includes(independentDraft) && !sent.includes(oldAnswer.citations[0].citationId));
    }
    checkEditRequest(failedAttempt.messages);
    assert.deepEqual(duringEdit, baseline, 'An in-flight edit must not remove the saved exchange or its citation');
    assert.equal(visibleWhilePending, true);
    assert.deepEqual(pendingDrafts, [editedQuestion]);
    assert.equal(pendingComposer, independentDraft);
    assert.deepEqual(await savedHistory(), baseline, 'A failed request must preserve the original transcript');
    assert.equal(await composer.inputValue(), independentDraft);
    assert.equal(await editor.inputValue(), editedQuestion);
    await originalSource.click();
    await originalAnswer.locator('blockquote').filter({ hasText: '交付要求' }).waitFor();

    // A folder change invalidates the old count, not the user's own follow-up.
    assert.equal((await setNoticeEnabled(true)).enabled, true);
    await button('重新发送').click();
    const freshCount = '资料库中有2份资料。';
    await page.waitForFunction(async text => (await window.qishiDesktop.loadState()).chatHistory?.at(-1)?.text === text, freshCount);
    const attempts = await application.evaluate(() => global.requests.slice(16));
    assert.equal(attempts.length, 2);
    const retry = attempts[1].messages;
    checkEditRequest(retry);
    assert.equal(JSON.parse(retry.at(-1).content).overview.data.total, 2);
    assert.ok(!JSON.stringify(retry.slice(1, -1)).includes(countReply));
    const committed = await savedHistory();
    assert.deepEqual(committed.slice(0, -2), baseline.filter(item => item.knowledgeTurnId !== target.knowledgeTurnId));
    assert.deepEqual(committed.slice(-2).map(item => item.text), [editedQuestion, freshCount]);
    assert.equal(await userRow(assignmentQuestion).count(), 0);
    assert.equal(await originalAnswer.count(), 0);
    assert.equal(await editor.count(), 0);
    assert.equal(await composer.inputValue(), independentDraft);

    // Repeat with A edited on disk and no rescan. Its anchor fails without rotating the revision.
    await button('退出资料问答').click();
    await button('问资料').click();
    await send(assignmentQuestion);
    await page.getByText(mixedAnswer, { exact: true }).waitFor();
    const anchors = await page.evaluate(async () => {
      const data = await window.qishiDesktop.knowledge.knowledgeTool({
        name: 'knowledge_search', args: { queries: ['交付时间', '交付要求'] },
      });
      return { revision: data.accessRevision, sources: data.evidence.map(item => item.source) };
    });
    fs.writeFileSync(notice, '交付时间为周四。SYNTHETIC_A_914');
    const checked = await page.evaluate(sources => window.qishiDesktop.knowledge.checkKnowledgeContext({
      citationIds: [], sources,
    }), anchors.sources);
    assert.equal(checked.accessRevision, anchors.revision);
    assert.deepEqual(checked.sourceTitles, [null, evidence[1].title]);
    await sendFollowUp('再核对一次，还有几份资料？');
    checkReplay(await application.evaluate(() => global.requests.slice(18)), 2);
    const history = await savedHistory();
    assert.equal(history.at(-3).text, mixedAnswer);
    assert.deepEqual(history.at(-3).citations.map(item => item.id), ['E2']);
    assert.equal(history.at(-1).knowledgeRevision, anchors.revision);
    assert.deepEqual(errors, []);
    console.log('PASS: single-library multi-folder native catalog/search/read, explicit JSON mode, citation reload and invalidation, bounded data, isolated ordinary chat, mid-turn folder disablement, uncited sources after disablement or file edits, stop/continue and edit/resend');
  } finally {
    await application?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

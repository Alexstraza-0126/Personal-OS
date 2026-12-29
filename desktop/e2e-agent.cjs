/* oxlint-disable typescript/no-require-imports */
// Optional real-page test with isolated SQLite and the actual main IPC handlers.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'persona-agent-ui-'));
  const stores = [], handlers = new Map(), errors = [], counts = {};
  let holdModels, releaseModels;
  let holdChat, releaseChat;
  let releaseHydration;
  let holdHydration = new Promise(resolve => { releaseHydration = resolve; });
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, safeStorage: { isEncryptionAvailable: () => false } };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: (name) => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name),
    __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  const call = (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args);
  await call('state:load');
  await call('state:save', { courses: [], tasks: [{ id: 't1', title: '待办复习', note: '', source: 'manual', status: 'inbox', createdAt: '2030-01-01' }] });
  let browser, page;
  try {
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, timezoneId: 'Asia/Shanghai' });
    page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.clock.install({ time: new Date('2030-01-01T10:00:00+08:00') });
    page.on('pageerror', (error) => errors.push(error.message));
    const methods = { loadState: 'state:load', saveState: 'state:save', getPersonalModels: 'personal:models',
      createPlanProposal: 'personal:proposal:create', listPlanProposals: 'personal:proposal:list', updatePlanProposal: 'personal:proposal:update',
      rejectPlanProposal: 'personal:proposal:reject', previewPlanProposal: 'personal:proposal:preview', applyPlanProposal: 'personal:proposal:apply', captureDailyPlan: 'personal:plan:capture' };
    await page.exposeFunction('agentFixtureCall', async (method, args) => {
      counts[method] = (counts[method] || 0) + 1;
      if (method === 'getMaterialsRoot') return root;
      if (method === 'getStartup') return { enabled: false };
      if (method === 'aiChat') {
        if (holdChat) await holdChat;
        return { choices: [{ message: { content: JSON.stringify({ intent: 'chat', reply: '你好，这是普通聊天回复。', actions: [] }) } }] };
      }
      if (method === 'getPersonalModels' && holdModels) await holdModels;
      if (method === 'loadState') {
        if (holdHydration) await holdHydration;
        return { ...await call(methods[method]), aiConfig: { endpoint: 'https://fixture.invalid/v1', apiKey: '', hasApiKey: true, model: 'fixture' } };
      }
      assert(methods[method], `Unexpected call ${method}`);
      return call(methods[method], ...args);
    });
    await page.addInitScript((names) => { window.qishiDesktop = Object.fromEntries(names.map((name) => [name, (...args) => window.agentFixtureCall(name, args)])); }, [...Object.keys(methods), 'getMaterialsRoot', 'getStartup', 'aiChat']);
    await page.goto(process.env.AGENT_TEST_URL || 'http://127.0.0.1:5185/');
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.locator('.character-motion-stage').waitFor();
    releaseHydration(); holdHydration = null;
    await page.waitForFunction(() => document.querySelector('.character-motion-stage')?.getAttribute('data-startup-active') === 'true');
    assert.equal(await page.locator('.character-motion-stage').getAttribute('data-motion-preset'), 'curious');
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-mood'), 'neutral');
    await page.clock.runFor(1000);
    assert.equal(await page.locator('.character-motion-stage').getAttribute('data-startup-active'), 'false');
    const input = page.getByRole('textbox', { name: 'AI 消息', exact: true });
    const send = page.getByRole('button', { name: '发送', exact: true });
    const cards = page.getByRole('region', { name: '待确认安排' });
    const snapshot = async (name) => { if (process.env.AGENT_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.AGENT_SCREENSHOT_DIR, `${name}.png`) }); };
    const sendText = async (text) => { await input.fill(text); await send.click(); };
    const finishSpeaking = async (planning = false) => {
      await page.clock.runFor(2300);
      if (planning) {
        await page.locator('.character-sprite--happy').waitFor();
        assert.equal(await page.locator('.character-sprite').getAttribute('data-character-mood'), 'happy');
        assert.equal(await page.locator('.character-sprite').getAttribute('data-character-transition-to'), 'happy');
        await page.clock.runFor(3000);
        assert.equal(await page.locator('.character-sprite').getAttribute('data-character-state'), 'happy', 'happy must still be present after 3 seconds');
        assert.equal(stores[0].readState().events.length, 0, 'planning feedback does not apply the proposal');
        await page.clock.runFor(1100);
      }
      await page.locator('.character-sprite--idle').waitFor();
    };

    const character = page.getByRole('button', { name: '和 persona 互动', exact: true });
    const stage = page.locator('.character-motion-stage');
    const motion = page.locator('.character-motion-layer--current .character-motion');
    const settleMotion = async () => {
      await page.waitForTimeout(280);
      if (await page.locator('.character-motion-layer--outgoing').count()) {
        assert.equal(await page.locator('.character-motion-layer--outgoing').evaluate(node => getComputedStyle(node).opacity), '0');
      }
      assert.equal(await page.locator('.character-sprite').evaluate(node => node.complete && node.naturalWidth > 0), true);
    };
    await page.locator('.character-sprite--idle').waitFor();
    assert.equal(await stage.getAttribute('data-character-asset'), 'main-neutral');
    assert.equal(await motion.evaluate(node => getComputedStyle(node).animationName), 'character-motion-breathe');
    await motion.evaluate(node => { window.characterIdleMotion = node; window.characterIdleAnimation = node.getAnimations()[0]; });
    await character.hover();
    assert.equal(await stage.getAttribute('data-interaction-state'), 'hovered');
    assert.equal(await stage.getAttribute('data-attention-level'), '1');
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-mood'), 'neutral');
    await page.waitForTimeout(220);
    assert.notEqual(await page.locator('.character-attention').evaluate(node => getComputedStyle(node).transform), 'none');
    await page.mouse.move(5, 5);
    assert.equal(await stage.getAttribute('data-attention-level'), '0');
    await page.waitForTimeout(220);
    assert.equal(await page.locator('.character-attention').evaluate(node => getComputedStyle(node).transform), 'none');
    assert.equal(await motion.evaluate(node => node === window.characterIdleMotion && node.getAnimations()[0] === window.characterIdleAnimation), true, 'hover and leave preserve breathing instance');
    await page.clock.runFor(15100);
    assert.equal(await motion.evaluate(node => node === window.characterIdleMotion && node.getAnimations()[0] === window.characterIdleAnimation), true, 'idle metadata updates do not restart breathing');
    const ambientToggle = page.getByRole('button', { name: '角色环境光', exact: true });
    await ambientToggle.click();
    assert.equal(await stage.getAttribute('data-ambient-mode'), 'off');
    assert.equal(await page.locator('.character-ambient').count(), 0);
    assert.equal(await motion.evaluate(node => node === window.characterIdleMotion && node.getAnimations()[0] === window.characterIdleAnimation), true, 'ambient off preserves foreground animation');
    await ambientToggle.click();
    assert.equal(await stage.getAttribute('data-ambient-mode'), 'soft');
    assert.equal(await page.locator('.character-ambient').count(), 1);
    const clickBaseline = stores[0].readState().events.length;
    await character.click();
    await page.locator('.character-sprite--curious').waitFor();
    assert.equal(await stage.getAttribute('data-interaction-sequence'), 'attention-curious');
    assert.equal(await page.locator('.character-click-response').evaluate(node => getComputedStyle(node).animationName), 'character-motion-attend');
    assert.equal(await motion.evaluate(node => getComputedStyle(node).animationDelay), '0.18s');
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-mood'), 'curious');
    const firstRemaining = Number(await page.locator('.character-sprite').getAttribute('data-character-remaining-duration'));
    assert(firstRemaining > 1500 && firstRemaining <= 2000);
    await page.locator('.character-sprite').evaluate(node => { window.characterFixtureNode = node; });
    const transitionTime = await page.locator('.character-sprite').getAttribute('data-character-transition-time');
    await page.clock.runFor(500);
    assert.equal(await page.locator('.character-sprite').evaluate(node => node === window.characterFixtureNode), true);
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-transition-time'), transitionTime);
    assert(Number(await page.locator('.character-sprite').getAttribute('data-character-remaining-duration')) < firstRemaining);
    assert.equal(stores[0].readState().events.length, clickBaseline);
    assert.equal(counts.aiChat || 0, 0, 'click does not send an AI request');
    await snapshot('character-curious');
    await page.clock.runFor(2100);

    await sendText('你好');
    await page.getByText('你好，这是普通聊天回复。', { exact: true }).waitFor();
    assert.equal(counts.aiChat, 1);
    assert.equal(counts.getPersonalModels || 0, 0);
    assert.equal(await cards.count(), 0);
    await finishSpeaking();

    await sendText('整理我的待办任务');
    await page.getByText(/当前待办：/).waitFor();
    assert.equal(counts.aiChat, 1, 'task organization also bypasses provider');
    assert.equal(await cards.count(), 0, 'task organization stays read-only');
    await finishSpeaking();

    holdModels = new Promise((resolve) => { releaseModels = resolve; });
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await sendText('帮我安排明天复习60分钟，09:00-12:00');
    assert.equal(await stage.getAttribute('data-conversation-phase'), 'listening');
    assert.equal(await stage.getAttribute('data-semantic-state'), 'thinking');
    assert.equal(await stage.getAttribute('data-motion-preset'), 'conversation-listening');
    assert.equal(await page.locator('.character-click-response').evaluate(node => getComputedStyle(node).animationName), 'character-listening-attend');
    await settleMotion();
    await snapshot('character-listening');
    await page.clock.runFor(360);
    await page.clock.resume();
    await page.locator('.character-sprite--thinking').waitFor();
    assert.equal(await stage.getAttribute('data-conversation-phase'), 'processing');
    assert.equal(await stage.getAttribute('data-character-asset'), 'thinking');
    assert.equal(await stage.getAttribute('data-ambient-mode'), 'focused');
    assert.equal(await motion.evaluate(node => getComputedStyle(node).animationName), 'character-motion-think');
    assert.equal(await page.locator('.character-motion-layer--entering').evaluate(node => getComputedStyle(node).animationDuration), '0.2s');
    assert.equal(await page.locator('.character-outgoing-sprite').getAttribute('data-outgoing-asset'), 'interaction');
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-mood'), 'thinking');
    await character.click();
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-state'), 'thinking');
    await settleMotion();
    await snapshot('agent-thinking');
    await page.clock.runFor(10100);
    assert.equal(await stage.getAttribute('data-motion-preset'), 'thinking-waiting');
    assert.equal(await stage.getAttribute('data-attention-level'), '0');
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-state'), 'thinking');
    await motion.evaluate(node => { window.characterWaitingMotion = node; window.characterWaitingAnimation = node.getAnimations()[0]; });
    await page.clock.runFor(1000);
    assert.equal(await motion.evaluate(node => node === window.characterWaitingMotion && node.getAnimations()[0] === window.characterWaitingAnimation), true);
    await page.clock.runFor(19000);
    assert.equal(await stage.getAttribute('data-motion-preset'), 'thinking-reassuring');
    assert.equal(await motion.evaluate(node => getComputedStyle(node).animationName), 'character-motion-reassure');
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-mood'), 'thinking');
    await snapshot('character-thinking-reassuring');
    releaseModels(); holdModels = null;
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    await page.locator('.character-sprite--speaking').waitFor();
    assert.equal(await stage.getAttribute('data-conversation-phase'), 'answering');
    assert.equal(await stage.getAttribute('data-thinking-stage'), 'none');
    assert.equal(counts.aiChat, 1, 'planning bypasses provider');
    assert.equal(stores[0].readState().events.length, 0);
    await snapshot('agent-proposal');
    await finishSpeaking(true);
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await page.getByText('已保存 1 项安排。', { exact: true }).waitFor();
    await page.locator('.character-sprite--celebrating').waitFor();
    assert.equal(stores[0].readState().events.length, 1);
    await snapshot('agent-confirmed');
    await page.clock.runFor(4000);
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-state'), 'celebrating', 'celebrating remains visible for 5 seconds');
    await page.clock.runFor(1100);
    await page.locator('.character-sprite--idle').waitFor();

    const empathyBaseline = stores[0].readState().events.length;
    holdChat = new Promise(resolve => { releaseChat = resolve; });
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await sendText('我压力很大，今天有点混乱。');
    assert.equal(await stage.getAttribute('data-conversation-phase'), 'listening');
    assert.equal(await stage.getAttribute('data-empathy-active'), 'true');
    assert.equal(await stage.getAttribute('data-empathy-fallback'), 'true');
    assert.equal(await stage.getAttribute('data-character-asset'), 'main-neutral');
    assert.equal(await stage.getAttribute('data-motion-preset'), 'empathy');
    await settleMotion();
    await snapshot('character-empathy-listening');
    await page.clock.runFor(360);
    assert.equal(await stage.getAttribute('data-motion-preset'), 'thinking');
    await page.clock.resume();
    releaseChat(); holdChat = null;
    await page.locator('.character-sprite--speaking').waitFor();
    assert.equal(await stage.getAttribute('data-conversation-phase'), 'answering');
    assert.equal(await stage.getAttribute('data-empathy-active'), 'true');
    assert.equal(await stage.getAttribute('data-motion-preset'), 'empathy');
    await settleMotion();
    await snapshot('character-empathy-answering');
    await finishSpeaking();
    assert.equal(await stage.getAttribute('data-empathy-active'), 'false');
    assert.equal(stores[0].readState().events.length, empathyBaseline);
    assert.equal(await cards.count(), 0);

    await sendText('帮我安排明天阅读30分钟，09:00-12:00');
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    await cards.getByRole('button', { name: '取消全部', exact: true }).click();
    await cards.waitFor({ state: 'hidden' });
    assert.equal(stores[0].readState().events.length, 1);
    assert.equal(stores[0].listProposals().length, 0);
    await finishSpeaking();

    await sendText('帮我安排明天阅读30分钟，09:00-12:00');
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    await finishSpeaking();
    const saved = stores[0].readState();
    await call('state:save', { events: [...saved.events, { id: 'external', title: '外部变更', date: '2030-01-02', startTime: '11:00', endTime: '12:00' }] });
    await cards.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await page.locator('.proposal-error').filter({ hasText: '重新规划' }).waitFor();
    assert.equal(stores[0].readState().events.length, 2, 'stale draft adds no event');
    assert.equal(await page.locator('.character-sprite--celebrating').count(), 0);
    await snapshot('agent-replan-required');
    assert.equal(counts.aiChat, 2);
    await page.clock.runFor(1700);
    for (const [width, height] of [[1440, 920], [1060, 700], [940, 700]]) {
      await page.setViewportSize({ width, height });
      await character.click();
      await page.locator('.character-sprite--curious').waitFor();
      const box = await character.boundingBox();
      assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1);
      await settleMotion();
      assert.equal(await page.locator('.character-motion-layer').count(), 2, 'crossfade history stays bounded');
      await snapshot(`character-${width}`);
      await page.clock.runFor(2100);
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await character.click();
    assert.equal(await page.locator('.character-sprite--curious').evaluate(node => getComputedStyle(node).animationName), 'none');
    assert.equal(await motion.evaluate(node => getComputedStyle(node).animationName), 'none');
    assert.equal(await page.locator('.character-click-response').evaluate(node => getComputedStyle(node).animationName), 'none');
    assert.equal(await page.locator('.character-motion-layer--current').evaluate(node => getComputedStyle(node).animationName), 'none');
    await page.clock.runFor(2100);
    await page.locator('.character-sprite--idle').waitFor();
    await page.clock.runFor(15000);
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-state'), 'idle');
    await page.clock.runFor(45000);
    await page.locator('.character-sprite--sleepy').waitFor();
    assert.equal(await page.locator('.character-sprite').getAttribute('data-character-mood'), 'sleepy');
    assert.equal(await page.locator('.character-sprite').evaluate(node => getComputedStyle(node).opacity), '0.72');
    await snapshot('character-sleepy');
    const savedBeforeWake = stores[0].readState().events.length;
    await character.click();
    await page.locator('.character-sprite--curious').waitFor();
    assert.equal(await stage.getAttribute('data-waking'), 'true');
    assert.equal(await stage.getAttribute('data-motion-preset'), 'curious');
    assert.equal(stores[0].readState().events.length, savedBeforeWake);
    assert.equal(counts.aiChat, 2, 'wake interaction does not send chat');
    await snapshot('character-awake');
    assert.deepEqual(errors, []);
    console.log('PASS: listening→processing→answering→idle, request starts during listening, 10/30s waiting, attention→curious, empathy fallback in listening/answering and cleanup, 200ms transitions, startup/hover/ambient, original Chat/Agent/Proposal regressions, three sizes and reduced motion; no real provider calls, pageerrors=[]');
  } catch (error) {
    if (page) console.error((await page.locator('body').innerText()).slice(-3500));
    throw error;
  } finally {
    if (releaseModels) releaseModels();
    if (releaseChat) releaseChat();
    if (browser) await browser.close(); stores.forEach((store) => store.close());
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });

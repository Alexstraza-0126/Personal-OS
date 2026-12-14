/* oxlint-disable typescript/no-require-imports */
// Uses an isolated userData bootstrap. Never reads or alters the user's working database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { stopElectron } = require('./dev-runtime.cjs');

const root = path.resolve(__dirname, '..'), output = path.join(root, 'work/phase-r2');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch { /* Starting or reconnecting. */ }
    await pause(100);
  }
  throw new Error('Controlled restart acceptance timed out');
}

async function verify() {
  fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'electron-fixture-')), data = path.join(fixture, 'data');
  fs.mkdirSync(data);
  const trace = path.join(fixture, 'lifecycle.jsonl'), bootstrap = path.join(fixture, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app}=require('electron');
app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
const fs=require('node:fs');const log=kind=>fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify({kind,pid:process.pid,time:Date.now()})+'\\n');log('start');
const {PersonalOsStore}=require(${JSON.stringify(path.join(__dirname, 'personal-os-store.cjs'))});
const original=PersonalOsStore.prototype.close;
PersonalOsStore.prototype.close=function(){const opened=Boolean(this.db);original.call(this);if(opened)log('sqlite-closed');};
app.on('quit',()=>log('quit'));require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});
`);
  const database = path.join(data, 'qishi-personal-os.sqlite');
  const store = await new PersonalOsStore(database).open(path.join(data, 'legacy.json'), { events: [], tasks: [], courses: [], chatHistory: [] });
  const history = [{ role: 'user', text: 'R.2 原有聊天' }, { role: 'assistant', text: 'R.2 原有回复' }];
  store.savePatch({ events: [{ id: 'r2-calendar', title: 'R.2 原有日程', date: '2026-10-14', week: 7, day: 3, row: 3,
    startTime: '14:00', endTime: '15:00', completed: false, note: '' }], tasks: [{ id: 'r2-task', title: 'R.2 原有任务', status: 'inbox', source: 'manual' }], chatHistory: history });
  store.close();
  let releaseAi;
  const ai = http.createServer((_request, response) => {
    releaseAi = () => { if (response.writableEnded) return; response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ choices: [{ message: { content: '测试回复完成' } }] })); };
  });
  await new Promise(resolve => ai.listen(0, '127.0.0.1', resolve));
  const port = 15484, debug = 15485;
  assert.ok(process.env.PNPM_CLI, 'Installed pnpm CLI required');
  const child = spawn(process.execPath, [process.env.PNPM_CLI, 'desktop:dev', `--remote-debugging-port=${debug}`, bootstrap], {
    cwd: root, env: { ...process.env, QISHI_DESKTOP_DEV_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let logs = '', browser, page, done = false;
  child.stdout.on('data', chunk => { logs += chunk; }); child.stderr.on('data', chunk => { logs += chunk; });
  const errors = [], traces = () => fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const attach = async () => {
    await until(async () => {
      if (child.exitCode !== null) throw new Error('Launcher exited');
      return (await fetch(`http://localhost:${debug}/json/version`, { signal: AbortSignal.timeout(1000) })).ok;
    });
    browser = await chromium.connectOverCDP(`http://localhost:${debug}`);
    page = browser.contexts()[0].pages()[0]; page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.devRestart));
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.getByText(history[0].text, { exact: true }).waitFor();
    await page.getByRole('button', { name: '开发 · 安全重启', exact: true }).click();
  };
  const request = () => page.getByRole('button', { name: /^(检查并重启|再次检查并重启)$/ }).click();
  const waiting = reason => until(async () => {
    const state = await page.evaluate(() => window.qishiDesktop.devRestart.getState());
    return state.phase === 'waiting' && state.reasons.includes(reason);
  });
  try {
    await attach();
    const initial = await page.evaluate(() => window.qishiDesktop.loadState());
    const oldPid = traces()[0].pid;
    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill('R.2 保留的未发送草稿');
    await request(); await waiting('chat_draft');
    assert.equal(traces().length, 1);
    await page.screenshot({ path: path.join(output, 'draft-protected.png') });
    console.log('PASS: real UI blocks unsent chat draft without closing SQLite');
    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill('');

    // The current Task Board replaces the legacy todo input; use the retained Calendar draft form.
    await page.getByRole('button', { name: '安排时间', exact: true }).click();
    await page.getByRole('textbox', { name: '做什么', exact: true }).fill('R.2 未保存编辑输入');
    // Modal focus isolation keeps the dev button outside. Test the same authorized request API.
    await page.evaluate(() => window.qishiDesktop.devRestart.request()); await waiting('editor_open');
    await page.getByRole('button', { name: 'Close', exact: true }).click(); await pause(400);
    await request(); await waiting('unsaved_input'); assert.equal(traces().length, 1);
    await page.screenshot({ path: path.join(output, 'editor-draft-protected.png') });
    await page.getByRole('button', { name: '安排时间', exact: true }).click();
    await page.getByRole('textbox', { name: '做什么', exact: true }).fill('');
    await page.getByRole('button', { name: 'Close', exact: true }).click(); await pause(400);
    console.log('PASS: open editors and closed-dialog unsaved inputs remain protected');

    const pending = await page.evaluate(async () => {
      const state = await window.qishiDesktop.loadState();
      return window.qishiDesktop.createPlanProposal([{ type: 'upsert', title: 'R.2 待确认方案', date: '2026-10-15', startTime: '16:00', endTime: '17:00' }], null, state.calendarRevision);
    });
    await request(); await waiting('proposal_pending');
    assert.equal(traces().length, 1); await page.screenshot({ path: path.join(output, 'proposal-protected.png') });
    await page.evaluate(id => window.qishiDesktop.rejectPlanProposal(id), pending.id);
    console.log('PASS: main process independently protects persisted pending Proposal');

    await page.evaluate(endpoint => {
      window.__r2Ai = window.qishiDesktop.aiChat({ endpoint, model: 'fixture', apiKey: '', messages: [{ role: 'user', content: 'hello' }] });
    }, `http://127.0.0.1:${ai.address().port}`);
    await until(() => releaseAi); await request(); await waiting('ai_request'); assert.equal(traces().length, 1);
    await page.screenshot({ path: path.join(output, 'ai-protected.png') });
    releaseAi(); await page.evaluate(() => window.__r2Ai);
    console.log('PASS: main process blocks real in-flight AI IPC even without renderer Chat busy flag');

    // Idle request: no draft exemption and no active work.
    await request(); await until(() => traces().filter(item => item.kind === 'start').length === 2);
    await attach();
    const afterIdle = await page.evaluate(() => window.qishiDesktop.loadState());
    assert.deepEqual(afterIdle.events, initial.events); assert.deepEqual(afterIdle.tasks, initial.tasks); assert.deepEqual(afterIdle.chatHistory, history);
    assert.equal(new URL(page.url()).origin, `http://localhost:${port}`);
    assert.notEqual(traces().filter(item => item.kind === 'start')[1].pid, oldPid);
    console.log('PASS: idle restart launches a new Electron PID on the same Vite URL and preserves Calendar/Task/Chat');

    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill('R.2 明确保留的聊天草稿');
    await page.getByRole('checkbox', { name: '保留聊天草稿并重启', exact: true }).check();
    await request(); await until(() => traces().filter(item => item.kind === 'start').length === 3);
    await attach();
    assert.equal(await page.getByRole('textbox', { name: 'AI 消息', exact: true }).inputValue(), 'R.2 明确保留的聊天草稿');
    await page.screenshot({ path: path.join(output, 'restart-draft-restored.png') });
    console.log('PASS: explicit draft preservation reuses existing localStorage and survives supervised restart');

    const firstTwo = traces().filter(item => item.pid !== traces().filter(item => item.kind === 'start')[2].pid);
    for (const pid of new Set(firstTwo.map(item => item.pid))) {
      assert.deepEqual(firstTwo.filter(item => item.pid === pid).map(item => item.kind), ['start', 'sqlite-closed', 'quit']);
    }
    const session = await browser.newBrowserCDPSession(); void session.send('Browser.close').catch(() => {});
    await until(() => child.exitCode !== null, 15000); assert.equal(child.exitCode, 0);
    await assert.rejects(fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(1000) }));
    const reopened = await new PersonalOsStore(database).open(path.join(data, 'legacy.json'), {});
    assert.equal(reopened.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(reopened.readState().chatHistory, history); reopened.close();
    assert.equal(traces().filter(item => item.kind === 'start').length, 3);
    assert.deepEqual(errors, []);
    done = true;
    fs.writeFileSync(path.join(output, 'e2e-result.json'), JSON.stringify({ passed: true, traces: traces(), errors,
      database: 'isolated fixture only', restarts: 2 }, null, 2));
    console.log('PASS: SQLite closes before exit, integrity remains OK, normal window close does not relaunch');
  } finally {
    if (!done) process.exitCode = 1;
    releaseAi?.();
    if (child.exitCode === null) {
      if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
      if (browser?.isConnected()) { const session = await browser.newBrowserCDPSession(); void session.send('Browser.close').catch(() => {}); }
      await until(() => child.exitCode !== null, 5000).catch(() => {});
      if (child.exitCode === null) await stopElectron(child);
    }
    if (browser?.isConnected()) await browser.close().catch(() => {});
    fs.writeFileSync(path.join(output, 'desktop-dev.log'), logs);
    await new Promise(resolve => ai.close(resolve));
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

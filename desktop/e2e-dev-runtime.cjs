/* oxlint-disable typescript/no-require-imports */
// Real Electron + real preload/IPC/SQLite, with test-only userData chosen in an external bootstrap.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const http = require('node:http');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { stopElectron } = require('./dev-runtime.cjs');

const projectRoot = path.resolve(__dirname, '..');
const outputRoot = path.join(projectRoot, 'work/phase-r1');
const reactFile = path.join(projectRoot, 'components/ai/AiEmptyState.tsx');
const cssFile = path.join(projectRoot, 'app/globals.css');

async function until(check, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const result = await check(); if (result) return result; } catch { /* Still starting. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Runtime verification timed out');
}

async function verify() {
  fs.mkdirSync(outputRoot, { recursive: true });
  const fixtureRoot = fs.mkdtempSync(path.join(outputRoot, 'electron-fixture-'));
  const dataRoot = path.join(fixtureRoot, 'user-data');
  fs.mkdirSync(dataRoot);
  const bootstrap = path.join(fixtureRoot, 'bootstrap.cjs');
  const pidFile = path.join(fixtureRoot, 'electron.pid');
  fs.writeFileSync(bootstrap, `const {app}=require('electron');\napp.setPath('userData',${JSON.stringify(dataRoot)});\napp.setPath('sessionData',${JSON.stringify(dataRoot)});\nrequire('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));\nrequire(${JSON.stringify(path.join(__dirname, 'main.cjs'))});\n`);
  const store = new PersonalOsStore(path.join(dataRoot, 'qishi-personal-os.sqlite'));
  await store.open(path.join(dataRoot, 'qishi-state.json'), { courses: [], events: [], tasks: [], chatHistory: [] });
  store.savePatch({ events: [{ id: 'r1-calendar', title: 'R.1 保留日程', date: '2026-10-14', week: 7, day: 3, row: 3, startTime: '14:00', endTime: '15:00', note: '', completed: false }],
    tasks: [{ id: 'r1-task', title: 'R.1 保留任务', status: 'inbox', source: 'manual' }], chatHistory: [] });
  store.close();
  const pnpmCli = process.env.PNPM_CLI;
  assert.ok(pnpmCli, 'PNPM_CLI must identify the installed pnpm CLI; no dependency installation is performed');
  const port = Number(process.env.QISHI_DESKTOP_DEV_PORT || 15474), debugPort = 15475;
  const child = spawn(process.execPath, [pnpmCli, 'desktop:dev', `--remote-debugging-port=${debugPort}`, bootstrap], {
    cwd: projectRoot, env: { ...process.env, QISHI_DESKTOP_DEV_PORT: String(port), ELECTRON_RUN_AS_NODE: '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let logs = '', browser, page, cdp, completed = false;
  child.stdout.on('data', data => { logs += data; }); child.stderr.on('data', data => { logs += data; });
  const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code)); });
  const originals = new Map([[reactFile, fs.readFileSync(reactFile)], [cssFile, fs.readFileSync(cssFile)]]);
  const mutations = new Map();
  const write = (file, text) => { const bytes = Buffer.from(text); fs.writeFileSync(file, bytes); mutations.set(file, bytes); };
  const restore = file => {
    if (!mutations.has(file)) return;
    assert.ok(fs.readFileSync(file).equals(mutations.get(file)), `Concurrent edit detected in ${file}; will not overwrite`);
    fs.writeFileSync(file, originals.get(file)); mutations.delete(file);
  };
  const errors = [], consoleMessages = [];
  try {
    await until(async () => {
      if (child.exitCode !== null) throw new Error(`desktop:dev exited: ${logs}`);
      const response = await fetch(`http://localhost:${debugPort}/json/version`, { signal: AbortSignal.timeout(1000) });
      return response.ok;
    });
    browser = await chromium.connectOverCDP(`http://localhost:${debugPort}`);
    page = browser.contexts()[0].pages()[0];
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => consoleMessages.push(message.text()));
    await page.waitForFunction(() => Boolean(window.qishiDesktop));
    assert.equal(new URL(page.url()).origin, `http://localhost:${port}`);
    console.log('PASS: desktop:dev starts real Electron on localhost with an isolated data directory');
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.locator('#ai-empty-title').waitFor();
    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill('R.1 热更新保留输入草稿');
    await page.evaluate(() => { window.__r1_document = 'same-document'; });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.ai-page')).getPropertyValue('--ai-text').trim() !== '');
    const oldColor = await page.locator('#ai-empty-title').evaluate(element => getComputedStyle(element).color);
    const before = await page.evaluate(() => window.qishiDesktop.loadState());
    assert.equal(before.events[0].id, 'r1-calendar');
    await page.screenshot({ path: path.join(outputRoot, 'electron-before-hmr.png') });
    write(reactFile, originals.get(reactFile).toString().replace('你好，今天想安排些什么？', '你好，React 热更新已生效。'));
    await page.getByRole('heading', { name: '你好，React 热更新已生效。', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__r1_document), 'same-document');
    assert.equal(await page.getByRole('textbox', { name: 'AI 消息', exact: true }).inputValue(), 'R.1 热更新保留输入草稿');
    console.log('PASS: React Fast Refresh updates the component and preserves document + input');
    write(cssFile, originals.get(cssFile).toString() + '\n/* R.1 temporary HMR acceptance probe */\n#ai-empty-title { color: rgb(12, 34, 56) !important; }\n');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#ai-empty-title')).color === 'rgb(12, 34, 56)');
    assert.equal(await page.evaluate(() => window.__r1_document), 'same-document');
    console.log('PASS: CSS HMR updates the computed style without navigation');
    await page.screenshot({ path: path.join(outputRoot, 'electron-react-css-hmr.png') });
    restore(cssFile);
    console.log('Restored CSS probe');
    await page.waitForFunction(color => getComputedStyle(document.querySelector('#ai-empty-title')).color === color, oldColor);
    restore(reactFile);
    console.log('Restored React probe');
    await page.getByRole('heading', { name: '你好，今天想安排些什么？', exact: true }).waitFor();
    const after = await page.evaluate(() => window.qishiDesktop.loadState());
    assert.deepEqual(after.events, before.events);
    assert.deepEqual(after.tasks, before.tasks);
    assert.deepEqual(after.chatHistory, before.chatHistory);

    const history = [{ role: 'user', text: 'R.1 已保存的聊天问题' }, { role: 'assistant', text: 'R.1 已保存的聊天回复' }];
    await page.evaluate(async chatHistory => {
      const current = await window.qishiDesktop.loadState();
      await window.qishiDesktop.saveState({ chatHistory, expectedCalendarRevision: current.calendarRevision });
    }, history);
    await page.reload();
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.getByText(history[0].text, { exact: true }).waitFor();
    await page.getByText(history[1].text, { exact: true }).waitFor();
    const reloaded = await page.evaluate(() => window.qishiDesktop.loadState());
    assert.deepEqual(reloaded.events, before.events);
    assert.deepEqual(reloaded.tasks, before.tasks);
    assert.deepEqual(reloaded.chatHistory, history);
    assert.equal(await page.getByRole('textbox', { name: 'AI 消息', exact: true }).inputValue(), 'R.1 热更新保留输入草稿');
    await page.screenshot({ path: path.join(outputRoot, 'electron-chat-restored.png') });
    console.log('PASS: Calendar, Task, Chat history and input draft restored after reload');
    assert.deepEqual(errors, []);
    assert.equal(consoleMessages.some(message => /Content Security Policy|can't detect preamble/i.test(message)), false);
    assert.ok(consoleMessages.some(message => message.includes('hot updated') && message.includes('AiEmptyState')));
    cdp = await browser.newBrowserCDPSession();
    // Electron closes the CDP transport before replying to Browser.close.
    void cdp.send('Browser.close').catch(() => {});
    await until(() => child.exitCode !== null, 15000);
    assert.equal(await closed, 0);
    await assert.rejects(fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(1000) }));
    const interruptPort = 15476, workerFile = path.join(fixtureRoot, 'interrupt-worker.cjs');
    fs.writeFileSync(workerFile, `process.on('message',message=>{if(message==='interrupt')process.emit('SIGINT');});\nrequire(${JSON.stringify(path.join(__dirname, 'dev-runtime.cjs'))}).startDeveloperRuntime({electronArgs:[${JSON.stringify(bootstrap)}]}).then(()=>process.disconnect()).catch(error=>{console.error(error);process.exitCode=1;process.disconnect();});\n`);
    const worker = spawn(process.execPath, [workerFile], { cwd: projectRoot,
      env: { ...process.env, QISHI_DESKTOP_DEV_PORT: String(interruptPort) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    let workerLog = '';
    worker.stdout.on('data', data => { workerLog += data; }); worker.stderr.on('data', data => { workerLog += data; });
    try {
      await until(() => workerLog.includes(`Developer Runtime: http://localhost:${interruptPort}/\r\n`) || workerLog.includes(`Developer Runtime: http://localhost:${interruptPort}/\n`));
      const electronPid = Number(fs.readFileSync(pidFile, 'utf8'));
      worker.send('interrupt');
      await until(() => worker.exitCode !== null, 15000);
      assert.equal(worker.exitCode, 0, workerLog);
      await assert.rejects(fetch(`http://localhost:${interruptPort}/`, { signal: AbortSignal.timeout(1000) }));
      assert.throws(() => process.kill(electronPid, 0), error => error.code === 'ESRCH');
      console.log('PASS: SIGINT handler cleans the owned Electron process tree and Vite port');
    } finally {
      if (worker.exitCode === null) await stopElectron(worker);
      logs += '\nInterrupt verification:\n' + workerLog;
    }
    const blocker = http.createServer((_request, response) => response.end('occupied'));
    await new Promise(resolve => blocker.listen(port, 'localhost', resolve));
    const blocked = spawn(process.execPath, [path.join(__dirname, 'dev-runtime.cjs')], { cwd: projectRoot,
      env: { ...process.env, QISHI_DESKTOP_DEV_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let blockedLog = '';
    blocked.stdout.on('data', data => { blockedLog += data; }); blocked.stderr.on('data', data => { blockedLog += data; });
    try {
      await until(() => blocked.exitCode !== null, 15000);
      assert.equal(blocked.exitCode, 1, blockedLog);
      assert.match(blockedLog, /already in use/);
      assert.equal(blockedLog.includes('Developer Runtime:'), false);
      console.log('PASS: occupied port fails without starting Electron');
    } finally {
      if (blocked.exitCode === null) await stopElectron(blocked);
      await new Promise(resolve => blocker.close(resolve));
      logs += '\nOccupied port verification:\n' + blockedLog;
    }
    console.log('PASS: pnpm desktop:dev, actual Electron localhost page, React Fast Refresh + draft preservation, CSS HMR, Calendar/Task/Chat persistence, close cleans Vite');
    completed = true;
    fs.writeFileSync(path.join(outputRoot, 'e2e-result.json'), JSON.stringify({ passed: true, url: page.url(), data: 'isolated fixture only', consoleMessages, errors }, null, 2));
  } catch (error) {
    if (page && !page.isClosed()) console.error('Failure state:', await page.evaluate(() => ({ color: getComputedStyle(document.querySelector('#ai-empty-title')).color,
      probe: [...document.querySelectorAll('style')].some(style => style.textContent.includes('temporary HMR acceptance')) })).catch(() => null));
    console.error('FAIL:', error);
    throw error;
  } finally {
    if (!completed) process.exitCode = 1;
    for (const file of originals.keys()) restore(file);
    fs.writeFileSync(path.join(outputRoot, 'desktop-dev.log'), logs);
    if (child.exitCode === null) {
      if (page) await page.screenshot({ path: path.join(outputRoot, 'electron-failure.png') }).catch(() => {});
      if (browser) {
        const session = cdp || await browser.newBrowserCDPSession();
        void session.send('Browser.close').catch(() => {});
      }
      await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 5000))]);
      if (child.exitCode === null) await stopElectron(child);
    }
    if (browser?.isConnected()) await browser.close().catch(() => {});
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

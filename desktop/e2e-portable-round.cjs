/* oxlint-disable typescript/no-require-imports */
// Launch the actual self-extracting portable EXE with a fresh synthetic profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function verify() {
  const output = path.resolve(__dirname, '../work/homework-round/portable');
  fs.mkdirSync(output, { recursive: true });
  const exe = path.resolve(process.env.QISHI_PORTABLE_EXE || path.join(__dirname, `../release/persona-${require('./package.json').version}-portable.exe`));
  assert.ok(fs.existsSync(exe));
  const profile = fs.mkdtempSync(path.join(output, 'fixture-'));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  fs.writeFileSync(path.join(profile, 'qishi-state.json'), JSON.stringify({ courses: [], tasks: [], events: [], workouts: [], meals: [], chatHistory: [], milestones: [{ id: 'portable-milestone', title: '便携验收重要日', date: today, note: '合成数据', annual: false }], ai: { endpoint: '', model: '', encryptedKey: '' } }));
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const env = { ...process.env };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'QISHI_DESKTOP_DEV_URL', 'QISHI_DEV_RESTART_SESSION', 'NODE_OPTIONS']) delete env[key];
  const child = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--remote-debugging-address=127.0.0.1'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let processOutput = '', exited = false, browser, page;
  const errors = [];
  child.stdout.on('data', value => { processOutput += value; });
  child.stderr.on('data', value => { processOutput += value; });
  const exit = new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => { exited = true; resolve(code); }); });
  try {
    let connected = false;
    for (let i = 0; i < 150; i++) {
      if (exited) throw Error('Portable exited before opening');
      try { if ((await fetch('http://127.0.0.1:' + port + '/json/version')).ok) { connected = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    assert.ok(connected, 'portable endpoint not ready');
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
    page = browser.contexts()[0].pages()[0]; page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
    const important = page.getByRole('region', { name: '近期重要日', exact: true });
    const homework = page.getByRole('region', { name: '作业与截止提醒', exact: true });
    await important.getByText('便携验收重要日', { exact: true }).waitFor();
    await homework.getByText(/暂无逾期或未来 7 天内/).waitFor();
    assert.equal(await page.title(), 'persona');
    assert.equal(await page.locator('.brand-name').textContent(), 'persona');
    const identity = await page.evaluate(() => ({ url: location.href, diagnostics: !!window.qishiDesktop.devDiagnostics }));
    assert.ok(identity.url.includes('/resources/app.asar/desktop-dist/index.html'));
    assert.ok(!identity.url.includes('win-unpacked')); assert.equal(identity.diagnostics, false);
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill('帮我记一下，便携验收作业明天交。');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const capture = page.getByRole('region', { name: '任务登记确认', exact: true });
    await capture.getByRole('button', { name: '确认登记任务', exact: true }).click(); await capture.waitFor({ state: 'hidden' });
    const state = () => page.evaluate(() => window.qishiDesktop.loadState());
    const task = (await state()).tasks.find(item => item.title === '便携验收作业');
    assert.ok(task?.dueAt); assert.equal((await state()).events.length, 0);
    await page.getByRole('button', { name: '今日安排', exact: true }).click();
    const row = homework.locator('[data-homework-task-id="' + task.id + '"]'); await row.waitFor();
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(output, 'portable-home.png'), timeout: 10000, animations: 'disabled' });
    const order = await page.evaluate(() => {
      const nodes = ['.pomodoro-dock', '.important-dates-card', '.daily-health-card', '.homework-deadlines-card'].map(selector => document.querySelector(selector));
      return nodes.every(Boolean) && nodes.slice(1).every((node, i) => !!(nodes[i].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    assert.equal(order, true);
    await row.getByRole('button', { name: '标记完成：便携验收作业', exact: true }).click(); await row.waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks.find(item => item.id === task.id).status, 'done');
    await page.reload(); await homework.getByText(/暂无逾期或未来 7 天内/).waitFor();
    assert.equal((await state()).tasks.find(item => item.id === task.id).status, 'done');
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.close());
    let closeTimer;
    const code = await Promise.race([exit, new Promise((_, reject) => { closeTimer = setTimeout(() => reject(Error('Portable close timeout')), 15000); })]);
    clearTimeout(closeTimer); assert.equal(code, 0);
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, exe, profile, productionUrl: identity.url, taskId: task.id, checks: ['actual portable self-extraction', 'isolated profile', 'production UI and no dev diagnostics', 'task capture and deadline', 'home reminder and layout', 'persisted completion', 'refresh persistence', 'clean exit'], errors, exitCode: code }, null, 2));
    console.log('PASS: actual portable EXE self-extracts, captures Task, displays home reminder, persists completion, refreshes and exits cleanly; synthetic profile only.');
  } finally {
    if (page && !page.isClosed()) await page.evaluate(() => window.close()).catch(() => {});
    if (browser) await browser.close().catch(() => {});
    fs.writeFileSync(path.join(output, 'process.log'), processOutput);
  }
}
void verify().catch(error => { console.error(error); process.exitCode = 1; });

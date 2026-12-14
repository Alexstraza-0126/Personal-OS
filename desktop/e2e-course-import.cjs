// Actual Electron renderer/preload/IPC/worker/SQLite. Only the native chooser's
// selection is scripted; file bytes, OCR, previews and commits are not mocked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable, stopElectron } = require('./dev-runtime.cjs');
const { createFixtures } = require('./course-import-fixtures.cjs');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'work/course-import/electron');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { try { const result = await check(); if (result) return result; } catch { /* Startup / async render. */ } await pause(100); }
  throw new Error('Electron import acceptance timed out');
}
(async () => {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: false, status: 'running', startedAt: new Date().toISOString() }, null, 2));
  const fixture = fs.mkdtempSync(path.join(output, 'run-')), data = path.join(fixture, 'profile'); fs.mkdirSync(data);
  const files = createFixtures(path.join(fixture, 'files')), selectionFile = path.join(fixture, 'selection.json');
  const database = path.join(data, 'qishi-personal-os.sqlite'), bootstrap = path.join(fixture, 'bootstrap.cjs'), networkLog = path.join(fixture, 'network.txt');
  fs.writeFileSync(selectionFile, '[]');
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow,dialog,net}=require('electron');const fs=require('node:fs');
app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion');app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
BrowserWindow.prototype.show=function(){};BrowserWindow.prototype.showInactive=function(){};
dialog.showOpenDialog=async()=>({canceled:false,filePaths:JSON.parse(fs.readFileSync(${JSON.stringify(selectionFile)},'utf8'))});
net.fetch=async()=>{fs.appendFileSync(${JSON.stringify(networkLog)},'blocked external request\\n');throw new Error('Network disabled by synthetic acceptance');};
require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  const port = 15741; let child, browser, page, logs = '', passed = false; const errors = [], cases = [];
  const note = message => { cases.push(message); console.log(`PASS: ${message}`); };
  const launch = async () => {
    const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE;
    child = spawn(electronExecutable(), [`--remote-debugging-port=${port}`, bootstrap], { cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', chunk => { logs += chunk; }); child.stderr.on('data', chunk => { logs += chunk; });
    await until(async () => (await fetch(`http://localhost:${port}/json/version`, { signal: AbortSignal.timeout(1000) })).ok);
    browser = await chromium.connectOverCDP(`http://localhost:${port}`); page = browser.contexts()[0].pages()[0]; page.setDefaultTimeout(25000);
    page.on('pageerror', error => errors.push(error.message));
    const testDate = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    // Preserve today's civil date, but make acceptance independent of the real
    // 10:05 after-class reminder boundary. Browser timers continue normally.
    await page.clock.setFixedTime(new Date(`${testDate}T06:00:00+08:00`));
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.courseImport));
    await page.waitForFunction(() => document.querySelector('.wheel-now strong')?.textContent === '06:00');
    // The saved profile can open an existing after-class prompt before CDP attaches.
    // Dismiss its optional editor through UI; do not change any course/review data.
    const reminder = page.getByRole('button', { name: '稍后再写', exact: true });
    if (await reminder.isVisible()) await reminder.click();
    await page.getByRole('button', { name: '周课表', exact: true }).click();
    await until(async () => await page.getByRole('button', { name: '导入课程表', exact: true }).isEnabled());
  };
  const close = async () => {
    if (browser?.isConnected()) { const session = await browser.newBrowserCDPSession(); void session.send('Browser.close').catch(() => {}); }
    await until(() => child.exitCode !== null, 15000); assert.equal(child.exitCode, 0);
    await browser?.close().catch(() => {});
  };
  const snapshot = () => page.evaluate(() => window.qishiDesktop.loadState());
  const screenshot = async name => {
    // Hidden Windows compositors can delay their first capture after a resize.
    await page.screenshot({ path: path.join(output, name), animations: 'disabled', timeout: 5000 })
      .catch(() => page.screenshot({ path: path.join(output, name), animations: 'disabled', timeout: 10000 }));
  };
  const dialog = () => page.getByRole('dialog', { name: '导入课程表', exact: true });
  const nativeWrite = sql => { const db = new DatabaseSync(database); try { db.exec(sql); } finally { db.close(); } };
  let monday, todayDay;
  const pick = async (paths, expected, adjustToday = false) => {
    fs.writeFileSync(selectionFile, JSON.stringify(paths));
    await page.getByRole('button', { name: '导入课程表', exact: true }).click();
    await dialog().getByRole('button', { name: '选择课表文件', exact: true }).click();
    await dialog().getByText(`课程候选 · ${expected} 条`, { exact: true }).waitFor({ timeout: 180000 });
    await dialog().locator('.import-settings').first().evaluate(node => { node.open = true; });
    await dialog().getByLabel('学期第一周周一', { exact: true }).fill(monday);
    await dialog().getByLabel('学期名称', { exact: true }).fill('合成验收学期');
    await dialog().getByLabel('已核对学期和节次', { exact: true }).check();
    if (adjustToday) {
      await dialog().getByLabel('编辑星期（1–7）', { exact: true }).fill(String(todayDay));
      await dialog().getByLabel('编辑教学周', { exact: true }).fill('1-16');
    }
  };
  const preview = async count => {
    await dialog().getByRole('button', { name: '预览最终修改', exact: true }).click();
    await dialog().getByRole('heading', { name: `最终修改清单 · ${count} 项`, exact: true }).waitFor();
  };
  const commit = async count => {
    const consent = dialog().getByLabel('确认时间冲突', { exact: true });
    if (await consent.count()) await consent.check();
    await dialog().getByRole('button', { name: `确认导入 ${count} 项`, exact: true }).click();
    await dialog().waitFor({ state: 'hidden' });
    await page.getByText(`已导入 ${count} 条教学安排`, { exact: true }).waitFor();
  };
  const correctImageRooms = async () => {
    await dialog().getByLabel('编辑教室', { exact: true }).fill('I301');
    await dialog().getByRole('region', { name: '候选课程列表' }).getByRole('button').nth(1).click();
    await dialog().getByLabel('编辑教室', { exact: true }).fill('I302');
  };
  try {
    await launch(); const initial = await snapshot(); assert.deepEqual(initial.courses, []);
    const today = await page.evaluate(() => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10));
    const instant = new Date(`${today}T00:00:00Z`); todayDay = instant.getUTCDay() || 7;
    monday = new Date(instant.getTime() - (todayDay - 1) * 86400000).toISOString().slice(0, 10);
    await pick([files.xlsx], 3, true);
    await dialog().getByLabel('编辑课程名称', { exact: true }).fill('Manually checked Algebra');
    await preview(3); assert.deepEqual((await snapshot()).courses, []);
    for (const [width, height] of [[1440, 920], [1060, 700], [940, 700]]) {
      await page.setViewportSize({ width, height });
      const box = await dialog().boundingBox(); assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1);
      const footer = await dialog().locator('.import-footer').boundingBox(); assert.ok(footer.y + footer.height <= height + 1);
      await dialog().getByRole('region', { name: '导入课程周预览' }).scrollIntoViewIfNeeded();
      assert.ok(box.width >= width * 0.7, 'week preview must not inherit the narrow generic dialog');
      await screenshot(`excel-preview-${width}.png`);
    }
    await page.setViewportSize({ width: 1440, height: 920 });
    await dialog().getByLabel('编辑教师', { exact: true }).fill('Corrected teacher');
    assert.equal(await dialog().getByRole('button', { name: '确认导入 0 项', exact: true }).isDisabled(), true);
    await dialog().getByRole('button', { name: '取消导入', exact: true }).click();
    await dialog().waitFor({ state: 'hidden' }); assert.deepEqual((await snapshot()).courses, []);
    note('XLSX native-selection route, actual multi-sheet parsing, editable weekly preview, responsive footer, invalidation and cancel without writes');

    await pick([files.xlsx], 3, true); await preview(3); await commit(3);
    await page.locator('.course-card').filter({ hasText: 'Merged Lab' }).first().waitFor();
    assert.equal((await snapshot()).courses.length, 3);
    await screenshot('excel-imported.png');
    await page.getByRole('button', { name: '今日安排', exact: true }).click();
    await page.getByRole('option', { name: /Synthetic Algebra/ }).first().waitFor();
    await page.getByRole('listbox', { name: '滚动选择今日事项' }).press('Home');
    await screenshot('today-imported.png');
    await page.getByRole('button', { name: '周课表', exact: true }).click();
    note('XLSX confirmed through real SQLite transaction; existing weekly and today views display imported classes');

    await pick([files.xlsx], 3, true); await preview(0);
    assert.equal(await dialog().getByRole('button', { name: '确认导入 0 项', exact: true }).isDisabled(), true);
    await dialog().getByRole('button', { name: '取消导入', exact: true }).click();
    assert.equal((await snapshot()).courses.length, 3); note('repeat XLSX import detected all duplicates with no new courses');

    await pick([files.pdf], 2); await preview(2);
    await dialog().getByRole('region', { name: '导入课程周预览' }).scrollIntoViewIfNeeded();
    await screenshot('pdf-preview.png');
    await commit(2); await page.locator('.course-card').filter({ hasText: 'PDF Physics' }).first().waitFor();
    await screenshot('pdf-imported.png');
    note('actual two-page text PDF selected, parsed, previewed, confirmed and displayed');

    await pick([files.png], 2); await correctImageRooms(); await preview(2);
    await dialog().getByRole('region', { name: '导入课程周预览' }).scrollIntoViewIfNeeded();
    await screenshot('image-preview.png');
    await commit(2); await page.locator('.course-card').filter({ hasText: 'Image Chemistry' }).first().waitFor();
    assert.equal((await snapshot()).courses.find(course => course.name === 'Image Chemistry').location, 'I301');
    await screenshot('image-imported.png');
    note('actual PNG local OCR selected, parsed, previewed, confirmed and displayed without network');

    await pick([files.pdf, files.png], 4); await preview(0);
    await dialog().getByRole('button', { name: '取消导入', exact: true }).click();
    const beforeFailure = await snapshot(); assert.equal(beforeFailure.courses.length, 7);
    note('multi-file batch parses both PDF and image; cross-file repetition remains idempotent');

    await page.getByRole('button', { name: '导入课程表', exact: true }).click();
    const zone = await dialog().locator('.import-file-zone').boundingBox();
    const drag = await page.context().newCDPSession(page);
    for (const type of ['dragEnter', 'dragOver', 'drop']) await drag.send('Input.dispatchDragEvent', {
      type, x: zone.x + zone.width / 2, y: zone.y + zone.height / 2,
      data: { items: [], files: [files.xls, files.csv], dragOperationsMask: 1 },
    });
    await dialog().getByText('课程候选 · 5 条', { exact: true }).waitFor();
    await dialog().getByRole('button', { name: '取消导入', exact: true }).click();
    assert.deepEqual((await snapshot()).courses, beforeFailure.courses);
    await drag.detach();
    note('native file drag into renderer passes XLS and CSV through preload and real parsers; cancellation preserves database');

    await pick([files.chinesePng], 1); await preview(1);
    const consent = dialog().getByLabel('确认时间冲突', { exact: true }); if (await consent.count()) await consent.check();
    nativeWrite("CREATE TRIGGER fixture_failure BEFORE UPDATE ON metadata WHEN NEW.key='calendar_revision' BEGIN SELECT RAISE(ABORT,'acceptance rollback'); END");
    await dialog().getByRole('button', { name: '确认导入 1 项', exact: true }).click();
    await dialog().getByRole('alert').filter({ hasText: 'acceptance rollback' }).waitFor();
    assert.deepEqual((await snapshot()).courses, beforeFailure.courses);
    assert.equal((await snapshot()).calendarRevision, beforeFailure.calendarRevision);
    await screenshot('rollback.png');
    nativeWrite('DROP TRIGGER fixture_failure'); await commit(1);
    await page.locator('.course-card').filter({ hasText: '合成数学' }).first().waitFor();
    note('Chinese OCR and explicit conflict acknowledgment; injected failure rolls back after writing and retry succeeds');

    await pick([files.scan], 2); await correctImageRooms(); await preview(0);
    await dialog().getByRole('button', { name: '取消导入', exact: true }).click();
    note('actual image-only PDF renders and uses local OCR; duplicate scan does not create new entries');
    const saved = await snapshot(); await close(); await launch();
    assert.deepEqual((await snapshot()).courses, saved.courses);
    assert.equal((await snapshot()).calendarRevision, saved.calendarRevision);
    await screenshot('restart.png');
    note('real Electron restart preserves all imported records and revision');
    assert.deepEqual(errors, []); assert.equal(fs.existsSync(networkLog), false, 'default imports never request external AI');
    await close(); passed = true;
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed, cases, rendererErrors: errors, networkRequests: 0, isolatedProfile: data, realElectron: true, nativeChooserSelectionScripted: true, realParsersAndOcr: true, recordsAfterRestart: saved.courses.length }, null, 2));
  } finally {
    if (!passed) {
      process.exitCode = 1;
      fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: false, status: 'failed', cases, errors }, null, 2));
      if (page && !page.isClosed()) fs.writeFileSync(path.join(output, 'failure-state.json'), JSON.stringify({ errors, text: await page.locator('body').innerText().catch(() => '') }, null, 2));
      if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    }
    if (child && child.exitCode === null) { await close().catch(() => {}); if (child.exitCode === null) await stopElectron(child); }
    fs.writeFileSync(path.join(output, 'runtime.log'), logs);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

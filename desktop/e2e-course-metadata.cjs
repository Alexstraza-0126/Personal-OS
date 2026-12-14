/* oxlint-disable typescript/no-require-imports */
// Real Electron/preload/IPC and one isolated SQLite shared by dev + static user mode.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { electronExecutable, stopElectron } = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'work/course-metadata');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { try { const result = await check(); if (result) return result; } catch { /* Starting. */ } await pause(100); }
  throw new Error('Course metadata acceptance timed out');
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'electron-')), data = path.join(fixture, 'user-data'); fs.mkdirSync(data);
  const database = path.join(data, 'qishi-personal-os.sqlite'), bootstrap = path.join(fixture, 'bootstrap.cjs'), pidFile = path.join(fixture, 'pid');
  fs.writeFileSync(bootstrap, `const {app}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  const courses = [1, 4].map(day => ({ id: `course-${day}`, name: '历史课程', teacher: '旧教师', code: 'stable-101', day, row: 1, span: 1, time: '08:30–10:05', activeWeeks: Array.from({ length: 16 }, (_, i) => i + 1), location: '测试教室', weeks: '1–16周', tone: 'blue' }));
  const tasks = [{ id: 'course-task', title: '保留的任务', note: '', status: 'inbox', source: 'manual', courseKey: 'stable-101' }];
  const store = await new PersonalOsStore(database).open(path.join(data, 'legacy.json'), { courses, tasks, events: [], chatHistory: [] }); store.close();
  assert.ok(process.env.PNPM_CLI, 'Installed pnpm CLI required; never install dependencies');
  const port = 15560, debugPort = 15561;
  let child = spawn(process.execPath, [process.env.PNPM_CLI, 'desktop:dev', `--remote-debugging-port=${debugPort}`, bootstrap], {
    cwd: root, env: { ...process.env, QISHI_DESKTOP_DEV_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let logs = '', browser, page, passed = false; const errors = [];
  const observe = value => { value.stdout.on('data', b => { logs += b; }); value.stderr.on('data', b => { logs += b; }); }; observe(child);
  const snapshot = () => page.evaluate(() => window.qishiDesktop.loadState());
  const attach = async () => {
    await until(async () => (await fetch(`http://localhost:${debugPort}/json/version`, { signal: AbortSignal.timeout(1000) })).ok);
    browser = await chromium.connectOverCDP(`http://localhost:${debugPort}`); page = browser.contexts()[0].pages()[0]; page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.updateCourseMetadata));
    await page.getByRole('button', { name: '周课表', exact: true }).click();
    await page.getByRole('button', { name: '批量修改课程', exact: true }).waitFor();
  };
  const close = async () => {
    if (browser?.isConnected()) { const session = await browser.newBrowserCDPSession(); void session.send('Browser.close').catch(() => {}); }
    await until(() => child.exitCode !== null, 15000); assert.equal(child.exitCode, 0);
  };
  const dialog = () => page.getByRole('dialog', { name: '批量修改课程', exact: true });
  const field = name => dialog().getByRole('textbox', { name, exact: true });
  const assertLayout = async (width, height) => {
    await page.setViewportSize({ width, height });
    const d = await dialog().boundingBox(); assert.ok(d.x >= 0 && d.y >= 0 && d.x + d.width <= width + 1 && d.y + d.height <= height + 1);
    assert.equal(await dialog().evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    const b = await dialog().getByRole('button', { name: /确认保存/ }).boundingBox(); assert.ok(b.y + b.height <= height);
    await page.screenshot({ path: path.join(output, `preview-${width}x${height}.png`) });
  };
  const nativeWrite = sql => { const db = new DatabaseSync(database); try { db.exec(sql); } finally { db.close(); } };
  try {
    await attach(); const initial = await snapshot();
    await page.getByRole('button', { name: '批量修改课程', exact: true }).click();
    await field('课程名称查找').fill('历史课程'); await field('课程名称替换为').fill('统一课程');
    assert.equal(await dialog().getByRole('button', { name: '确认保存 0 条', exact: true }).isDisabled(), true);
    await dialog().getByRole('button', { name: '预览修改', exact: true }).click();
    await page.getByRole('region', { name: '课程修改预览' }).getByText('将修改 2 条课程记录', { exact: true }).waitFor();
    await page.getByRole('region', { name: '课程修改预览' }).getByText('星期一 · 08:30–10:05', { exact: true }).waitFor();
    assert.deepEqual((await snapshot()).courses, initial.courses, 'Preview cannot save');
    for (const size of [[1440, 920], [1060, 700], [940, 700]]) await assertLayout(...size);
    await page.setViewportSize({ width: 1440, height: 920 });
    await field('课程名称替换为').fill('再次预览课程');
    assert.equal(await dialog().getByRole('button', { name: '确认保存 0 条', exact: true }).isDisabled(), true);
    await dialog().getByRole('button', { name: '取消', exact: true }).click();
    await dialog().waitFor({ state: 'hidden' }); assert.deepEqual((await snapshot()).courses, initial.courses);
    console.log('PASS: toolbar entry, read-only preview, edited rules invalidate confirmation, cancel saves nothing; 1440/1060/940 layout fits');

    await page.getByRole('button', { name: '批量修改课程', exact: true }).click();
    await field('课程名称查找').fill('历史课程'); await field('课程名称替换为').fill('统一课程');
    await dialog().getByRole('button', { name: '预览修改', exact: true }).click();
    await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).click();
    await dialog().waitFor({ state: 'hidden' });
    await page.getByText('已保存 2 条课程名称或教师修改', { exact: true }).waitFor();
    await until(async () => (await snapshot()).courses.every(course => course.name === '统一课程'));
    await pause(200); assert.deepEqual((await snapshot()).tasks, initial.tasks); assert.deepEqual((await snapshot()).events, initial.events);
    const fixed = list => list.map(({ name: _name, teacher: _teacher, ...fields }) => fields);
    assert.deepEqual(fixed((await snapshot()).courses), fixed(initial.courses));
    await page.locator('.course-card').filter({ hasText: '统一课程' }).first().click();
    await page.getByRole('button', { name: '批量修正', exact: true }).click();
    assert.equal(await field('课程名称查找').inputValue(), '统一课程');
    await field('教师名称查找').fill('旧教师'); await field('教师名称替换为').fill('统一教师');
    await dialog().getByRole('button', { name: '预览修改', exact: true }).click();
    await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).click(); await dialog().waitFor({ state: 'hidden' });
    await until(async () => (await snapshot()).courses.every(course => course.teacher === '统一教师'));
    console.log('PASS: explicit name + teacher confirmation through real IPC; all scheduling fields, IDs, Task and Calendar records unchanged');

    await page.getByRole('button', { name: '批量修改课程', exact: true }).click();
    await field('课程名称查找').fill('统一课程'); await field('课程名称替换为').fill('失败后重试课程');
    await dialog().getByRole('button', { name: '预览修改', exact: true }).click();
    await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).waitFor();
    nativeWrite("CREATE TRIGGER fail_course_save BEFORE UPDATE ON documents WHEN NEW.key='courses' BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
    await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).click();
    await dialog().getByRole('alert').filter({ hasText: '修改未确认成功' }).waitFor();
    assert.ok((await snapshot()).courses.every(course => course.name === '统一课程'));
    nativeWrite('DROP TRIGGER fail_course_save');
    await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).click(); await dialog().waitFor({ state: 'hidden' });

    await page.getByRole('button', { name: '批量修改课程', exact: true }).click();
    await field('课程名称查找').fill('失败后重试课程'); await field('课程名称替换为').fill('最终课程');
    await dialog().getByRole('button', { name: '预览修改', exact: true }).click();
    await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).waitFor();
    nativeWrite("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='calendar_revision'");
    await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).click();
    await dialog().getByRole('alert').filter({ hasText: '重新预览' }).waitFor();
    assert.ok((await snapshot()).courses.every(course => course.name === '失败后重试课程'));
    await dialog().getByRole('button', { name: '预览修改', exact: true }).click();
    await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).click(); await dialog().waitFor({ state: 'hidden' });
    await until(async () => (await snapshot()).courses.every(course => course.name === '最终课程'));
    console.log('PASS: injected disk failure preserves saved names; manual retry succeeds; stale preview rejected then explicitly regenerated');

    const saved = await snapshot();
    await page.getByRole('button', { name: '开发 · 安全重启', exact: true }).click();
    const oldPid = fs.readFileSync(pidFile, 'utf8');
    await page.getByRole('button', { name: '检查并重启', exact: true }).click();
    await until(() => fs.readFileSync(pidFile, 'utf8') !== oldPid); await attach();
    assert.deepEqual((await snapshot()).courses, saved.courses);
    assert.deepEqual((await snapshot()).tasks, saved.tasks);
    console.log('PASS: controlled restart retains committed name/teacher values and existing links');

    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill('帮我安排明天复习30分钟，15:00-18:00');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const proposal = page.getByRole('region', { name: '待确认安排' });
    await proposal.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    assert.deepEqual((await snapshot()).courses, saved.courses); assert.deepEqual((await snapshot()).events, saved.events);
    await proposal.getByRole('button', { name: '取消全部', exact: true }).click(); await proposal.waitFor({ state: 'hidden' });
    console.log('PASS: existing deterministic AI Planning produces a Proposal after metadata edits, with no automatic Calendar or course writes');
    await close();

    const env = { ...process.env }; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION; delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(electronExecutable(), [`--remote-debugging-port=${debugPort}`, bootstrap], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false, detached: process.platform === 'win32' }); observe(child);
    await attach(); assert.equal(new URL(page.url()).protocol, 'file:');
    assert.deepEqual((await snapshot()).courses, saved.courses); assert.equal(await page.getByRole('button', { name: '开发诊断', exact: true }).count(), 0);
    await page.getByRole('button', { name: '批量修改课程', exact: true }).click(); await field('教师名称查找').fill('统一教师'); await field('教师名称替换为').fill('正式模式教师');
    await dialog().getByRole('button', { name: '预览修改', exact: true }).click(); await dialog().getByRole('button', { name: '确认保存 2 条', exact: true }).click(); await dialog().waitFor({ state: 'hidden' });
    assert.ok((await snapshot()).courses.every(course => course.teacher === '正式模式教师')); await close();
    const reopened = await new PersonalOsStore(database).open(path.join(data, 'legacy.json'), {});
    assert.ok(reopened.readState().courses.every(course => course.name === '最终课程' && course.teacher === '正式模式教师')); reopened.close();
    assert.deepEqual(errors, []); passed = true;
    fs.writeFileSync(path.join(output, 'e2e-result.json'), JSON.stringify({ passed, errors, realElectron: true, isolatedDatabaseOnly: true, previewReadOnly: true, explicitConfirmation: true, failedSavePreserved: true, stalePreviewProtected: true, restartPersisted: true, sameDevStaticData: true, agentProposalRegression: true }, null, 2));
    console.log('PASS: static production/user mode reads the same SQLite edits and can commit metadata; no page errors');
  } finally {
    if (!passed) process.exitCode = 1;
    if (child.exitCode === null) {
      if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
      if (browser?.isConnected()) { const session = await browser.newBrowserCDPSession(); void session.send('Browser.close').catch(() => {}); }
      await until(() => child.exitCode !== null, 5000).catch(() => {}); if (child.exitCode === null) await stopElectron(child);
    }
    if (browser?.isConnected()) await browser.close().catch(() => {});
    fs.writeFileSync(path.join(output, 'runtime.log'), logs);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

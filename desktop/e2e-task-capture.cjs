/* oxlint-disable typescript/no-require-imports */
// Production Electron main/preload/renderer + SQLite. Synthetic fixture, no provider traffic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { shiftDate, positionForDate } = require('./calendar-domain.mjs');
async function verify() {
  const packagedExe = process.env.QISHI_TEST_PACKAGED_EXE;
  const output = path.resolve(__dirname, packagedExe ? '../work/task-c/packaged' : '../work/task-c/electron'); fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'fixture-')), data = path.join(fixture, 'data'); fs.mkdirSync(data);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const weekday = new Date(`${today}T12:00:00+08:00`).getUTCDay() || 7;
  const date = shiftDate(today, 14 - weekday), tomorrow = shiftDate(date, 1), deadline = shiftDate(date, 4), at = `${date}T10:00:00+08:00`;
  const position = positionForDate(tomorrow);
  fs.writeFileSync(path.join(data, 'qishi-state.json'), JSON.stringify({
    courses: [{ id: 'semi', code: 'semi-course', name: '半导体物理', teacher: '测试老师', location: '测试教室', tone: 'blue', weeks: '测试周', day: position.day, row: 5, span: 1, time: '18:00–19:00', activeWeeks: [position.week] }],
    events: [], tasks: [{ id: 'history', title: '历史完成任务', source: '测试', note: '保留完成记录', status: 'done', createdAt: at, completedAt: at }],
    chatHistory: [], ai: { endpoint: '', model: '', encryptedKey: '' },
  }));
  const bootstrap = path.join(fixture, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,net,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});global.__captureNetwork=0;net.fetch=async()=>{global.__captureNetwork++;throw Error('Test network forbidden');};BrowserWindow.prototype.show=function(){};require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
  let app, page; const errors = [], checks = [];
  const pass = text => { checks.push(text); console.log('PASS: ' + text); };
  const launch = async () => {
    app = await _electron.launch({ executablePath: packagedExe || electronExecutable(), args: packagedExe ? [`--user-data-dir=${data}`] : [bootstrap], env, timeout: 30000 });
    if (packagedExe) await app.evaluate(({ net }) => { global.__captureNetwork = 0; net.fetch = async () => { global.__captureNetwork++; throw Error('Test network forbidden'); }; });
    page = await app.firstWindow(); page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.setFixedTime(new Date(at));
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
    await page.waitForFunction(() => !!window.qishiDesktop && document.querySelector('.view-tabs'));
  };
  const state = () => page.evaluate(() => window.qishiDesktop.loadState());
  const captureCard = () => page.getByRole('region', { name: '任务登记确认', exact: true });
  const proposals = () => page.getByRole('region', { name: '待确认安排', exact: true });
  const send = async text => {
    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill(text);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.waitForTimeout(450);
    await page.getByRole('button', { name: '发送', exact: true }).waitFor();
  };
  const shot = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.webContents.setBackgroundThrottling(false); await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(200);
    const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output, name), Buffer.from(image, 'base64'));
  };
  const schema = () => {
    const db = new DatabaseSync(path.join(data, 'qishi-personal-os.sqlite'), { readOnly: true });
    try { assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok'); return db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all(); } finally { db.close(); }
  };
  try {
    await launch(); const before = await state(), beforeSchema = schema();
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    const request = '我有半导体物理作业，下周四交，帮我记在待办里。';
    await send(request); await captureCard().waitFor();
    assert.equal(await captureCard().getByLabel('登记任务名称').inputValue(), '半导体物理作业');
    assert.equal(await captureCard().getByLabel('登记任务截止日期').inputValue(), `${deadline}T23:59`);
    assert.equal(await captureCard().getByLabel('登记任务课程').inputValue(), 'semi-course');
    assert.equal(await proposals().count(), 0); assert.equal((await state()).tasks.length, 1);
    await shot('capture-confirmation.png');
    pass('A: reported sentence opens task confirmation with course and deadline, no Calendar proposal');
    const db = new DatabaseSync(path.join(data, 'qishi-personal-os.sqlite'));
    db.exec("CREATE TRIGGER reject_capture BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT,'fixture capture failure'); END;");
    await captureCard().getByRole('button', { name: '确认登记任务', exact: true }).click();
    await captureCard().getByRole('alert').waitFor();
    assert.match(await captureCard().getByRole('alert').innerText(), /任务未保存/);
    assert.equal((await state()).tasks.length, 1); assert.equal(await page.getByText(/已保存待办/).count(), 0);
    await shot('capture-failure.png'); db.exec('DROP TRIGGER reject_capture'); db.close();
    await captureCard().getByRole('button', { name: '确认登记任务', exact: true }).click();
    await captureCard().waitFor({ state: 'hidden' });
    let saved = await state(); const task = saved.tasks.find(task => task.title === '半导体物理作业');
    assert.ok(task); assert.equal(task.courseKey, 'semi-course'); assert.equal(task.dueAt, `${deadline}T15:59:59.000Z`);
    assert.equal(task.estimatedMinutes, null); assert.equal(saved.events.length, 0);
    await page.getByText(/已保存待办.*半导体物理作业/).waitFor();
    pass('real SQLite failure retains draft and shows no success; retry saves only Task');
    await page.getByRole('button', { name: '任务', exact: true }).click();
    await page.locator(`[data-task-id="${task.id}"]`).waitFor();
    await shot('task-board.png'); await page.keyboard.press('Escape');
    await send(request); await page.getByText(/使用已有任务.*半导体物理作业/).waitFor();
    assert.equal(await captureCard().count(), 0); assert.equal((await state()).tasks.length, 2);
    pass('task board displays Task; duplicate registration reuses stable ID');
    await send('半导体物理作业什么时候交？'); await page.getByText(new RegExp('“半导体物理作业”：' + deadline)).waitFor();
    await send('不存在的作业什么时候交？'); await page.getByText(/没有找到可核实的任务记录/).waitFor();
    await send('这份作业已经做完了。'); await page.getByText(/没有找到明确的任务/).waitFor();
    assert.deepEqual((await state()).tasks, saved.tasks);
    await send('老师把截止日期延后到周五了。');
    assert.equal(await captureCard().count(), 0); assert.deepEqual((await state()).tasks, saved.tasks);
    await send('帮我安排一下什么时候做。'); assert.equal(await proposals().count(), 0);
    await send('半导体物理作业什么时候交？');
    await send('下周四要交半导体物理作业，最近有点忙。');
    assert.equal(await captureCard().count(), 0); assert.equal(await proposals().count(), 0);
    assert.deepEqual((await state()).tasks, saved.tasks); assert.equal((await state()).events.length, 0);
    pass('D/E: task queries/support cause no writes; unknown target invalidates pronouns even with one unfinished task, explicit name restores reference');
    await send('再帮我安排一下什么时候做。'); await page.getByText('这项安排需要多少分钟？', { exact: true }).waitFor();
    await send('45分钟'); await proposals().waitFor();
    const pending = await page.evaluate(() => window.qishiDesktop.listPlanProposals());
    assert.equal(pending[0].taskId, task.id); assert.equal((await state()).events.length, 0);
    await shot('capture-then-plan.png');
    await proposals().getByRole('button', { name: '取消全部', exact: true }).click(); await proposals().waitFor({ state: 'hidden' });
    assert.ok((await state()).tasks.some(value => value.id === task.id));
    pass('C: follow-up targets captured Task; cancel retains Task');
    await send('把这个任务截止日期改到下周五'); await captureCard().waitFor();
    await captureCard().getByRole('button', { name: '确认修改任务', exact: true }).click(); await captureCard().waitFor({ state: 'hidden' });
    saved = await state(); assert.equal(saved.tasks.find(value => value.id === task.id).dueAt, `${shiftDate(deadline, 1)}T15:59:59.000Z`);
    assert.equal(saved.events.length, 0); assert.equal(saved.tasks.length, 2);
    pass('task deadline revision preserves ID/status/history');
    await send(request); await captureCard().waitFor(); await captureCard().getByText(/发现相似任务/).waitFor();
    await captureCard().getByRole('button', { name: /使用已有：半导体物理作业/ }).click();
    assert.equal((await state()).tasks.length, 2); pass('F: conflicting deadline asks user to choose without merging');
    await send('模拟电路作业下周四交，帮我安排明天晚上做45分钟。'); await proposals().waitFor();
    const combined = (await page.evaluate(() => window.qishiDesktop.listPlanProposals()))[0];
    assert.equal(combined.newTask.title, '模拟电路作业'); assert.equal(combined.newTask.dueAt, `${deadline}T15:59:59.000Z`);
    assert.equal(combined.actions[0].date, tomorrow); assert.ok(combined.actions[0].startTime >= '19:00');
    assert.equal((await state()).tasks.length, 2);
    await proposals().getByRole('button', { name: '确认 1 项', exact: true }).click(); await proposals().waitFor({ state: 'hidden' });
    saved = await state(); const combinedTask = saved.tasks.find(value => value.title === '模拟电路作业');
    assert.equal(saved.events[0].taskId, combinedTask.id); assert.equal(combinedTask.dueAt, combined.newTask.dueAt);
    assert.equal(saved.tasks.find(value => value.id === 'history').completedAt, before.tasks[0].completedAt);
    pass('B: existing Proposal atomically saves Task and tomorrow evening Calendar block, avoiding course');
    for (const [width, height] of [[1440, 1000], [1060, 800], [480, 800]]) {
      await page.setViewportSize({ width, height }); await send('帮我记一下，布局验收待办'); await captureCard().waitFor();
      assert.ok(await captureCard().evaluate(node => node.scrollWidth <= node.clientWidth + 1)); await shot(`capture-${width}.png`);
      await captureCard().getByRole('button', { name: '取消登记', exact: true }).click();
    }
    assert.equal((await state()).tasks.length, 3); assert.equal(await app.evaluate(() => global.__captureNetwork), 0); assert.deepEqual(schema(), beforeSchema);
    await app.close(); app = null; await launch();
    assert.deepEqual((await state()).tasks, saved.tasks); assert.deepEqual((await state()).events, saved.events); assert.deepEqual(errors, []);
    pass('three viewport sizes, cancellation, restart persistence and unchanged SQLite schema; no provider traffic');
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, data, date, deadline, checks, errors, networkCalls: 0, schemaUnchanged: true }, null, 2));
  } catch (error) { if (page && !page.isClosed()) { console.error((await page.locator('body').innerText()).slice(-4500)); await shot('failure.png').catch(() => {}); } throw error; }
  finally { if (app) await app.close(); }
}
void verify().catch(error => { console.error(error); process.exitCode = 1; });

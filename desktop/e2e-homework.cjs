/* oxlint-disable typescript/no-require-imports */
// Real Electron main/preload/renderer and SQLite; all writes use a synthetic isolated userData.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { shiftDate, positionForDate } = require('./calendar-domain.mjs');

async function verify() {
  const packagedExe = process.env.QISHI_TEST_PACKAGED_EXE;
  const output = path.resolve(__dirname, packagedExe ? '../work/homework-round/packaged' : '../work/homework-round/electron');
  fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'fixture-')), data = path.join(fixture, 'data');
  fs.mkdirSync(data);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const weekday = new Date(`${today}T12:00:00+08:00`).getUTCDay() || 7;
  const date = shiftDate(today, 14 - weekday), at = `${date}T10:00:00+08:00`;
  const later = hours => new Date(Date.parse(at) + hours * 3600000).toISOString();
  const task = (id, title, hours, extra = {}) => ({ id, title, note: '', source: '半导体物理', courseKey: 'semi-course', status: 'inbox', dueAt: hours === null ? null : later(hours), priority: 'normal', createdAt: at, ...extra });
  const courseDay = positionForDate(shiftDate(date, 1));
  const original = {
    courses: [{ id: 'semi', code: 'semi-course', name: '半导体物理', teacher: '测试老师', location: '合成教室', tone: 'blue', weeks: '测试周', day: courseDay.day, row: 5, span: 1, time: '18:00–19:00', activeWeeks: [courseDay.week] }],
    tasks: [task('overdue', '逾期实验作业', -25), task('today', '今日章节作业', 8), task('linked', '已安排电路作业', 36, { status: 'scheduled', scheduledEventId: 'work-event', priority: 'high' }), task('recent', '近期分析作业', 120), task('far', '远期作业', 200), task('nodate', '未定日期作业', null), task('ordinary', '普通课程阅读', 12), task('done', '历史完成作业', 12, { status: 'done', completedAt: at }), task('cancelled', '取消实验作业', 12, { status: 'cancelled' })],
    events: [{ id: 'exam', title: '合成期末考试', date: shiftDate(date, 2), startTime: '09:00', endTime: '10:00', note: '' }, { id: 'work-event', taskId: 'linked', title: '已安排电路作业截止', date: shiftDate(date, 1), startTime: '13:00', endTime: '14:00', note: '' }],
    milestones: [{ id: 'milestone', title: '合成项目里程碑', date: shiftDate(date, 3), annual: false, note: '' }],
    meals: [], workouts: [], chatHistory: [], ai: { endpoint: '', model: '', encryptedKey: '' },
  };
  fs.writeFileSync(path.join(data, 'qishi-state.json'), JSON.stringify(original));
  const bootstrap = path.join(fixture, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,net,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});global.__homeworkNetwork=0;net.fetch=async()=>{global.__homeworkNetwork++;throw Error('Test network forbidden');};BrowserWindow.prototype.show=function(){};require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
  let app, page;
  const checks = [], errors = [], sizes = [[1440, 920], [1280, 800], [1060, 700]];
  const pass = text => { checks.push(text); console.log('PASS: ' + text); };
  const launch = async () => {
    app = await _electron.launch({ executablePath: packagedExe || electronExecutable(), args: packagedExe ? ['--user-data-dir=' + data] : [bootstrap], env, timeout: 30000 });
    if (packagedExe) await app.evaluate(({ net }) => { global.__homeworkNetwork = 0; net.fetch = async () => { global.__homeworkNetwork++; throw Error('Test network forbidden'); }; });
    page = await app.firstWindow(); page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.setFixedTime(new Date(at));
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
    await page.reload();
    await page.waitForFunction(() => !!window.qishiDesktop && document.querySelector('.homework-deadlines-card'));
  };
  const state = () => page.evaluate(() => window.qishiDesktop.loadState());
  const homework = () => page.getByRole('region', { name: '作业与截止提醒', exact: true });
  const row = id => homework().locator(`[data-homework-task-id="${id}"]`);
  const capture = () => page.getByRole('region', { name: '任务登记确认', exact: true });
  const proposals = () => page.getByRole('region', { name: '待确认安排', exact: true });
  const home = () => page.getByRole('button', { name: '今日安排', exact: true }).click();
  const ai = () => page.getByRole('button', { name: 'AI 助理', exact: true }).click();
  const send = async text => {
    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill(text);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: '发送', exact: true }).waitFor();
  };
  const shot = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.webContents.setBackgroundThrottling(false); await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(200);
    const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output, name), Buffer.from(image, 'base64'));
  };
  const schema = () => {
    const db = new DatabaseSync(path.join(data, 'qishi-personal-os.sqlite'), { readOnly: true });
    try { assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok'); return db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all(); } finally { db.close(); }
  };
  try {
    await launch(); const initial = await state(), beforeSchema = schema();
    await row('overdue').waitFor();
    assert.match(await row('overdue').innerText(), /已逾期 1 天 1 小时/);
    assert.match(await row('today').innerText(), /今天截止/);
    assert.equal(await homework().locator('.homework-urgent [data-homework-task-id]').count(), 2);
    assert.equal(await homework().locator('.homework-recent [data-homework-task-id]').count(), 1);
    assert.equal(await homework().locator('[data-homework-task-id]').count(), 4);
    assert.match(await row('linked').innerText(), /半导体物理/);
    const important = page.getByRole('region', { name: '近期重要日', exact: true });
    assert.match(await important.innerText(), /合成期末考试/);
    assert.match(await important.innerText(), /合成项目里程碑/);
    assert.doesNotMatch(await important.innerText(), /电路作业/);
    pass('groups: overdue/today/72h/3–7d; scheduled unfinished remains; ordinary/no-date/done/cancelled/far excluded; important-date dedup');
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') {
        await page.getByRole('button', { name: '设置', exact: true }).click();
        await page.getByRole('button', { name: '外观', exact: true }).click();
        await page.getByRole('button', { name: /Lavender Night/ }).click(); await page.keyboard.press('Escape');
      }
      for (const size of sizes) {
        await app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0].setSize(...value), size);
        await row('recent').scrollIntoViewIfNeeded(); await page.waitForTimeout(150);
        const layout = await page.evaluate(() => {
          const q = value => document.querySelector(value);
          const order = ['.pomodoro-dock', '.important-dates-card', '.daily-health-card', '.homework-deadlines-card'].map(q);
          return { order: order.every(Boolean) && order.slice(1).every((node, i) => !!(order[i].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)), fits: [...document.querySelectorAll('.homework-deadlines-card, .homework-row')].every(node => node.scrollWidth <= node.clientWidth + 1), bodyFits: document.documentElement.scrollWidth <= innerWidth + 1 };
        });
        assert.deepEqual(layout, { order: true, fits: true, bodyFits: true });
        await shot(`homework-${theme}-${size[0]}.png`);
      }
    }
    pass('three actual native window sizes and both themes; important dates remain between pomodoro and daily health; no horizontal overflow');
    await row('today').getByRole('button', { name: '打开任务：今日章节作业', exact: true }).click();
    const boardRow = page.locator('[data-task-id="today"]');
    await boardRow.getByRole('button', { name: '编辑任务', exact: true }).click();
    await page.getByRole('form', { name: '编辑任务', exact: true }).getByLabel('任务描述').fill('仅修改说明，保留 18 点截止');
    await page.getByRole('button', { name: '保存任务', exact: true }).click();
    await page.getByRole('form', { name: '编辑任务', exact: true }).waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks.find(item => item.id === 'today').dueAt, later(8));
    await boardRow.getByRole('button', { name: '编辑任务', exact: true }).click();
    await page.getByRole('form', { name: '编辑任务', exact: true }).getByLabel('截止日期', { exact: true }).fill(shiftDate(date, 5));
    await page.getByRole('button', { name: '保存任务', exact: true }).click();
    await page.getByRole('form', { name: '编辑任务', exact: true }).waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await homework().locator('.homework-recent [data-homework-task-id="today"]').waitFor();
    pass('home detail opens exact task; editing note preserves precise deadline; changing date immediately regroups reminder');
    await homework().getByRole('button', { name: '查看任务', exact: true }).click();
    const board = page.getByRole('region', { name: '任务板', exact: true });
    await board.getByRole('button', { name: '添加任务', exact: true }).click();
    let form = page.getByRole('form', { name: '新建任务', exact: true });
    await form.getByLabel('任务标题', { exact: true }).fill('电学实验报告');
    await form.getByLabel('所属课程', { exact: true }).selectOption('semi-course');
    await form.getByLabel('截止日期', { exact: true }).fill(shiftDate(date, 1));
    await form.getByLabel('将此任务标记为课程作业', { exact: true }).check();
    await form.getByRole('button', { name: '创建任务', exact: true }).click(); await form.waitFor({ state: 'hidden' });
    const manual = (await state()).tasks.find(item => item.title === '电学实验报告');
    assert.equal(manual.source, '课程作业'); assert.equal(manual.courseKey, 'semi-course');
    await board.getByRole('button', { name: '添加任务', exact: true }).click();
    form = page.getByRole('form', { name: '新建任务', exact: true });
    await form.getByLabel('任务标题', { exact: true }).fill(manual.title);
    await form.getByLabel('所属课程', { exact: true }).selectOption('semi-course');
    await form.getByLabel('截止日期', { exact: true }).fill(shiftDate(date, 1));
    await form.getByLabel('将此任务标记为课程作业', { exact: true }).check();
    await form.getByRole('button', { name: '创建任务', exact: true }).click();
    await form.getByRole('alert').waitFor(); assert.match(await form.getByRole('alert').innerText(), /已存在相同作业/);
    assert.equal((await state()).tasks.filter(item => item.title === manual.title).length, 1);
    await form.getByRole('button', { name: '取消编辑', exact: true }).click(); await page.keyboard.press('Escape');
    await row(manual.id).waitFor();
    pass('manual homework flag uses existing Task source/course/deadline; duplicate creation blocked');
    const db = new DatabaseSync(path.join(data, 'qishi-personal-os.sqlite'));
    db.exec("CREATE TRIGGER reject_homework BEFORE UPDATE ON tasks WHEN NEW.id='overdue' BEGIN SELECT RAISE(ABORT,'fixture completion failure'); END;");
    await row('overdue').getByRole('button', { name: '标记完成：逾期实验作业', exact: true }).click();
    await row('overdue').getByRole('alert').waitFor();
    assert.equal((await state()).tasks.find(item => item.id === 'overdue').status, 'inbox');
    await shot('completion-failure.png');
    db.exec('DROP TRIGGER reject_homework'); db.close();
    await row('overdue').getByRole('button', { name: '标记完成：逾期实验作业', exact: true }).click();
    await row('overdue').waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks.find(item => item.id === 'overdue').status, 'done');
    assert.ok((await state()).tasks.find(item => item.id === 'overdue').completedAt);
    assert.deepEqual((await state()).events, initial.events);
    pass('real SQLite completion failure keeps reminder/state; retry persists done/completedAt without changing events');
    await row('linked').getByRole('button', { name: '安排时间：已安排电路作业', exact: true }).click();
    assert.match(await page.getByRole('textbox', { name: 'AI 消息', exact: true }).inputValue(), /已安排电路作业/);
    assert.deepEqual((await state()).events, initial.events);
    pass('home schedule shortcut selects task and opens AI composer; no automatic calendar write');
    await send('我有半导体物理作业，下周四交，帮我记在待办里，备注：完成课后第3题');
    await capture().waitFor();
    assert.equal(await capture().getByLabel('登记任务课程').inputValue(), 'semi-course');
    await capture().getByRole('button', { name: '确认登记任务', exact: true }).click(); await capture().waitFor({ state: 'hidden' });
    let saved = await state(); const created = saved.tasks.find(item => item.title === '半导体物理作业');
    assert.ok(created); assert.equal(created.note, '完成课后第3题'); assert.equal(created.estimatedMinutes, null);
    assert.equal(created.dueAt, `${shiftDate(date, 4)}T15:59:59.000Z`); assert.deepEqual(saved.events, initial.events);
    await home(); await row(created.id).waitFor(); await ai();
    await send('我有半导体物理作业，下周四交，帮我记在待办里。');
    assert.equal(await capture().count(), 0); assert.equal((await state()).tasks.length, saved.tasks.length);
    pass('AI capture saves course, note and deadline without duration/schedule; home updates and duplicate request reuses ID');
    await send('帮我安排一下什么时候做。'); await page.getByText('这项安排需要多少分钟？', { exact: true }).waitFor();
    await send('45分钟'); await proposals().waitFor();
    const proposal = (await page.evaluate(() => window.qishiDesktop.listPlanProposals()))[0];
    assert.equal(proposal.taskId, created.id); assert.deepEqual((await state()).events, initial.events);
    await proposals().getByRole('button', { name: '确认 1 项', exact: true }).click(); await proposals().waitFor({ state: 'hidden' });
    saved = await state(); assert.ok(saved.events.some(event => event.taskId === created.id));
    await home(); await row(created.id).waitFor(); await ai();
    const scheduledEvents = saved.events;
    await send('老师把截止日期延后到周五了。'); await capture().waitFor();
    await capture().getByRole('button', { name: '确认修改任务', exact: true }).click(); await capture().waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks.find(item => item.id === created.id).dueAt, `${shiftDate(date, 5)}T15:59:59.000Z`);
    assert.deepEqual((await state()).events, scheduledEvents);
    await send('这份作业已经做完了。');
    const completed = (await state()).tasks.find(item => item.id === created.id); assert.equal(completed.status, 'done');
    await send('这份作业已经做完了。');
    assert.deepEqual((await state()).tasks.find(item => item.id === created.id), completed);
    await home(); assert.equal(await row(created.id).count(), 0); await ai();
    pass('AI follow-up plans same Task through confirmation; postponement changes only deadline; completion persists and repeated completion never reopens');
    await send('最近有哪些作业快到期了？');
    await page.getByText(/已逾期及未来 7 天内截止的未完成作业：/).waitFor();
    const beforeAmbiguous = await state();
    await send('这份作业已经做完了。');
    const choices = page.getByRole('region', { name: '选择作业任务', exact: true }); await choices.waitFor();
    assert.deepEqual((await state()).tasks, beforeAmbiguous.tasks);
    await choices.getByRole('button', { name: /近期分析作业/ }).click(); await choices.waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks.find(item => item.id === 'recent').status, 'done');
    const beforeUnknown = await state();
    await send('不存在的作业已经做完了。'); await page.getByText(/没有找到明确的任务/).waitFor();
    assert.deepEqual((await state()).tasks, beforeUnknown.tasks);
    await send('这份作业已经做完了。'); assert.equal(await choices.count(), 0);
    assert.deepEqual((await state()).tasks, beforeUnknown.tasks);
    await send('老师把截止日期延后到周五了。'); assert.equal(await capture().count(), 0);
    assert.deepEqual((await state()).tasks, beforeUnknown.tasks);
    await send('帮我记一下，待补日期作业截止日期待定'); await capture().waitFor();
    assert.equal(await capture().getByLabel('登记任务截止日期').inputValue(), '');
    await capture().getByRole('button', { name: '确认登记任务', exact: true }).click(); await capture().waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks.find(item => item.title === '待补日期作业').dueAt, null);
    pass('local query uses saved Tasks; ambiguous completion writes only after choice; unknown title never targets previous Task; uncertain deadline can save blank');
    saved = await state(); assert.deepEqual(saved.courses, initial.courses); assert.deepEqual(saved.meals, initial.meals); assert.deepEqual(saved.workouts, initial.workouts);
    assert.equal(await app.evaluate(() => global.__homeworkNetwork), 0); assert.deepEqual(schema(), beforeSchema);
    await app.close(); app = null; await launch();
    assert.deepEqual((await state()).tasks, saved.tasks); assert.deepEqual((await state()).events, saved.events);
    await row('linked').waitFor(); assert.equal(await row(created.id).count(), 0); assert.equal(await row('recent').count(), 0);
    await shot('restarted.png');
    // Empty state only alters this synthetic fixture, after restart persistence was verified.
    await page.evaluate(() => window.qishiDesktop.saveState({ tasks: [], events: [] })); await page.reload();
    await homework().getByText(/暂无逾期或未来 7 天内到期的作业/).waitFor();
    await shot('empty.png'); assert.deepEqual(errors, []);
    pass('restart preserves deadlines/completion/schedules; empty state; unchanged schema/course/health data; no AI network requests or renderer errors');
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, data, date, checks, errors, sizes, themes: ['light', 'lavender-night'], networkCalls: 0, schemaUnchanged: true }, null, 2));
  } catch (error) {
    if (page && !page.isClosed()) { console.error((await page.locator('body').innerText()).slice(-6000)); await shot('failure.png').catch(() => {}); }
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: false, data, date, checks, errors, failure: String(error) }, null, 2));
    throw error;
  } finally { if (app) await app.close(); }
}
void verify().catch(error => { console.error(error); process.exitCode = 1; });

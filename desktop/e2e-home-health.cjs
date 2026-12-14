/* oxlint-disable typescript/no-require-imports */
// Real Electron + original main/preload/SQLite, using synthetic data in a dedicated fixture directory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(__dirname, '../work/home-health/electron');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
const shift = n => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
async function verify() {
  fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'fixture-'));
  const data = path.join(fixture, 'data'); fs.mkdirSync(data);
  const original = {
    events: [{ id: 'exam', title: '测试期末考试', date: shift(3), startTime: '09:00', endTime: '10:00', note: '' },
      { id: 'plan-event', title: '健身 · 测试训练计划', date: shift(-1), startTime: '18:00', endTime: '18:45', fixed: true }],
    tasks: [{ id: 'deadline', title: '测试高优先任务', status: 'ready', dueAt: `${shift(1)}T23:59:59+08:00`, priority: 'high', source: 'manual', note: '' }], courses: [], chatHistory: [],
    milestones: [{ id: 'today', title: '测试今日重要日', date: today, note: '仅用于验收', annual: false }],
    workouts: [{ id: 'plan', title: '测试训练计划', date: shift(-1), startTime: '18:00', duration: 45, exercises: '计划深蹲', completed: false, status: 'planned', scheduleEventId: 'plan-event' }],
    meals: [{ id: 'meal', date: shift(-2), meal: '晚餐', foods: '测试晚餐', calories: 600, protein: 30, carbs: 80, fat: 15 }],
    nutritionGoals: { calories: 2000, protein: 90, carbs: 250, fat: 65 },
  };
  fs.writeFileSync(path.join(data, 'qishi-state.json'), JSON.stringify(original));
  const bootstrap = path.join(fixture, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,net,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});global.__testNetwork=0;net.fetch=async()=>{global.__testNetwork++;throw Error('Network disabled in acceptance test');};BrowserWindow.prototype.show=function(){};require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
  let app, page; const errors = [];
  const launch = async () => {
    app = await _electron.launch({ executablePath: require('electron'), args: [bootstrap], env, timeout: 30000 });
    page = await app.firstWindow(); page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    app.process().stderr.on('data', data => fs.appendFileSync(path.join(output, 'electron-stderr.log'), data));
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
    await page.waitForFunction(() => !!window.qishiDesktop && document.querySelector('.important-dates-card'));
  };
  const state = () => page.evaluate(() => window.qishiDesktop.loadState());
  const waitSaved = async check => { const end = Date.now() + 12000; while (Date.now() < end) { const value = await state(); if (check(value)) return value; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error('Persistence check timed out'); };
  const shot = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.webContents.setBackgroundThrottling(false); await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(200);
    const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output, name), Buffer.from(image, 'base64'));
  };
  try {
    await launch();
    const initial = await state();
    const card = page.getByRole('region', { name: '近期重要日' });
    await card.getByText('测试今日重要日', { exact: true }).waitFor();
    assert.match(await card.innerText(), /今天/); assert.match(await card.innerText(), /明天/);
    for (const [width, height] of [[1440, 920], [1280, 800], [1060, 700]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
      await page.waitForTimeout(150);
      assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      const box = await card.boundingBox(); assert.ok(box.x >= 0 && box.width <= width && box.y >= 0);
      await shot(`home-${width}.png`);
    }
    await card.getByRole('button', { name: /测试高优先任务/ }).click();
    await page.getByRole('region', { name: '任务板' }).waitFor(); await page.keyboard.press('Escape');
    await card.getByRole('button', { name: /测试期末考试/ }).click();
    await page.getByRole('dialog').getByText('测试期末考试', { exact: true }).first().waitFor(); await page.keyboard.press('Escape');
    await card.getByRole('button', { name: /测试今日重要日/ }).click();
    await page.getByLabel('重要日名称', { exact: true }).fill('测试重要日已编辑');
    await page.getByRole('button', { name: '保存重要日', exact: true }).click();
    await waitSaved(s => s.milestones[0].title === '测试重要日已编辑'); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '健身计划', exact: true }).click();
    await page.getByRole('button', { name: '记录锻炼', exact: true }).click();
    let form = page.getByRole('form', { name: '记录实际锻炼' });
    await form.getByLabel('训练日期', { exact: true }).fill(shift(-2));
    await form.getByLabel('开始时间', { exact: true }).fill('19:00');
    await form.getByLabel('名称（可选）', { exact: true }).fill('测试补录力量');
    await form.getByLabel('训练内容', { exact: true }).fill('深蹲和腿举');
    await form.getByLabel('实际时长（分钟）', { exact: true }).fill('45');
    await form.locator('summary').click();
    await form.getByLabel('主观疲劳', { exact: true }).selectOption('4');
    await form.getByLabel('记录动作名称').fill('深蹲'); await form.getByRole('button', { name: '添加动作明细' }).click();
    await form.getByRole('button', { name: '添加实际组' }).click();
    await form.getByLabel('次数', { exact: true }).fill('10'); await form.getByLabel('重量 kg', { exact: true }).fill('40');
    await form.getByLabel('训练备注', { exact: true }).fill('腿有点酸');
    // A real SQLite trigger simulates a failed write. UI must retain the form for retry.
    const db = new DatabaseSync(path.join(data, 'qishi-personal-os.sqlite'));
    db.exec("CREATE TRIGGER reject_record BEFORE UPDATE ON documents WHEN NEW.key='workouts' BEGIN SELECT RAISE(ABORT,'fixture write failure'); END;");
    await form.getByRole('button', { name: '保存锻炼记录' }).click(); await form.getByRole('alert').waitFor();
    assert.equal(await form.getByLabel('训练内容', { exact: true }).inputValue(), '深蹲和腿举');
    assert.equal((await state()).workouts.length, 1);
    db.exec('DROP TRIGGER reject_record'); db.close();
    await form.getByRole('button', { name: '保存锻炼记录' }).click(); await form.waitFor({ state: 'hidden' });
    await page.getByRole('region', { name: '训练记录：测试补录力量' }).waitFor();
    assert.match(await page.getByRole('region', { name: '训练日饮食' }).innerText(), /600 kcal/);
    let saved = await state(); assert.equal(saved.workouts.length, 2); assert.deepEqual(saved.events, initial.events); assert.deepEqual(saved.nutritionGoals, original.nutritionGoals);
    assert.equal(saved.workouts.find(w => w.title === '测试补录力量').exerciseEntries[0].sets[0].weight, 40);
    await page.getByRole('region', { name: '训练记录：测试补录力量' }).getByRole('button', { name: '编辑记录' }).click();
    form = page.getByRole('form', { name: '记录实际锻炼' }); await form.getByLabel('实际时长（分钟）').fill('50');
    await form.getByRole('button', { name: '保存锻炼记录' }).click(); await form.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '记录锻炼', exact: true }).click();
    form = page.getByRole('form', { name: '记录实际锻炼' });
    await form.getByLabel('关联已有计划（可选）').selectOption('plan');
    await form.getByLabel('训练日期', { exact: true }).fill(shift(-2)); await form.getByLabel('开始时间', { exact: true }).fill('20:00');
    await form.getByLabel('训练类型', { exact: true }).selectOption('有氧'); await form.getByLabel('训练内容', { exact: true }).fill('跑步');
    await form.locator('summary').click(); await form.getByLabel('距离（公里）').fill('5');
    await form.getByRole('button', { name: '保存锻炼记录' }).click(); await form.waitFor({ state: 'hidden' });
    saved = await state(); assert.equal(saved.workouts.length, 2); assert.equal(saved.workouts.find(w => w.id === 'plan').plannedSession.date, shift(-1)); assert.deepEqual(saved.events, initial.events);
    assert.match(await page.locator('.health-page').innerText(), /2 次 · 80 分钟/);
    await page.getByLabel('筛选训练日期').fill(shift(-3)); assert.match(await page.getByRole('region', { name: '训练日饮食' }).innerText(), /暂无记录/);
    await page.getByRole('button', { name: '全部日期', exact: true }).click();
    await page.getByRole('button', { name: '查看 / 补记当日饮食' }).click();
    assert.match(await page.getByRole('dialog').innerText(), /测试晚餐/); await page.keyboard.press('Escape');
    for (const [width, height] of [[1440, 920], [1280, 800], [1060, 700]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
      assert.ok(await page.locator('.health-page').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      await shot(`history-${width}.png`);
    }
    const record = page.getByRole('region', { name: '训练记录：测试训练计划' });
    await record.getByRole('button', { name: '删除记录' }).click(); await record.getByRole('button', { name: '取消删除' }).click();
    assert.equal((await state()).workouts.filter(w => w.recordKind === 'actual').length, 2);
    await record.getByRole('button', { name: '删除记录' }).click(); await record.getByRole('button', { name: '确认删除', exact: true }).click();
    await waitSaved(s => s.workouts.find(w => w.id === 'plan').status === 'planned');
    assert.deepEqual((await state()).events, initial.events);
    assert.equal(await app.evaluate(() => global.__testNetwork), 0);
    await app.close(); app = null; await launch();
    saved = await state(); assert.equal(saved.milestones[0].title, '测试重要日已编辑');
    assert.equal(saved.workouts.find(w => w.title === '测试补录力量').actualDuration, 50);
    assert.equal(saved.workouts.find(w => w.id === 'plan').status, 'planned');
    assert.deepEqual(saved.events, initial.events); assert.deepEqual(saved.meals, original.meals);
    await shot('restarted.png'); assert.deepEqual(errors, []);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    await page.getByRole('button', { name: /Lavender Night/ }).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'lavender-night');
    await shot('home-dark.png');
    await page.getByRole('button', { name: '健身计划', exact: true }).click();
    await page.getByRole('button', { name: '记录锻炼', exact: true }).click();
    form = page.getByRole('form', { name: '记录实际锻炼' });
    assert.equal(await form.getByLabel('训练日期', { exact: true }).inputValue(), today);
    await form.getByLabel('训练类型', { exact: true }).selectOption('拉伸');
    await form.getByLabel('训练内容', { exact: true }).fill('测试当日简单拉伸');
    await form.getByLabel('实际时长（分钟）', { exact: true }).fill('10');
    await shot('record-dark.png');
    await form.getByRole('button', { name: '保存锻炼记录' }).click(); await form.waitFor({ state: 'hidden' });
    await waitSaved(s => s.workouts.some(w => w.exercises === '测试当日简单拉伸' && w.date === today));
    // Exercise empty/add/delete states only in this isolated synthetic database.
    await page.evaluate(async () => {
      const desktop = window.qishiDesktop;
      const patch = { tasks: [], events: [], workouts: [], meals: [] };
      if (!desktop.personalTools) return desktop.saveState({ ...patch, milestones: [] });
      const state = await desktop.loadState();
      const tools = await desktop.personalTools.read();
      const { result } = await desktop.personalTools.importBackup({
        generation: tools.generation, revisions: tools.revisions, commandId: crypto.randomUUID(),
        command: { type: 'importTools', values: { milestones: [] } },
      }, { ...patch, profileGeneration: state.profileGeneration, expectedCalendarRevision: state.calendarRevision, baseWellness: state.baseWellness, baseTasks: state.tasks });
      if (!result.ok) throw new Error(result.error.message);
      return result;
    });
    await page.reload(); await page.getByRole('region', { name: '近期重要日' }).getByText('添加重要日期', { exact: true }).waitFor();
    await shot('home-empty-dark.png');
    await page.getByRole('button', { name: '添加重要日期', exact: true }).click();
    await page.getByLabel('重要日名称', { exact: true }).fill('测试新增重要日');
    await page.getByLabel('重要日日期', { exact: true }).fill(shift(4));
    await page.getByRole('dialog').getByRole('button', { name: '添加', exact: true }).click();
    await waitSaved(s => s.milestones.length === 1);
    await page.getByRole('button', { name: '删除测试新增重要日', exact: true }).click();
    await waitSaved(s => s.milestones.length === 0); await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, data, errors, sizes: [[1440,920],[1280,800],[1060,700]], networkCalls: await app.evaluate(() => global.__testNetwork), restart: true, rollbackRetry: true, actualWindow: true }, null, 2));
    console.log('PASS: real Electron CRUD/source navigation/strength/cardio/plan link/nutrition/failed save retry/restart/three window sizes; no calendar/meal/target changes or AI calls');
  } catch (error) {
    if (page && !page.isClosed()) { console.error((await page.locator('body').innerText()).slice(-3000)); await shot('failure.png').catch(() => {}); }
    throw error;
  } finally { if (app) await app.close(); }
}
void verify().catch(error => { console.error(error); process.exitCode = 1; });

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { stageAgendaRuntime } = require('./stage-agenda-runtime.cjs');

const project = path.resolve(__dirname, '..');
const work = path.join(project, 'work/m5');
const env = { ...process.env };
for (const key of ['ELECTRON_RUN_AS_NODE', 'QISHI_DESKTOP_DEV_URL', 'QISHI_DEV_RESTART_SESSION']) delete env[key];

async function verify() {
  const run = fs.mkdtempSync(path.join(work, 'electron-'));
  const profile = path.join(run, 'profile');
  const session = path.join(run, 'session');
  const documents = path.join(run, 'documents');
  for (const directory of [profile, session, documents]) fs.mkdirSync(directory);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(Date.now() + 86400000));
  const task = { id: 'seed-t', title: '合成作业', note: '', source: '课程作业', status: 'in_progress', dueAt: null, createdAt: new Date().toISOString() };
  const event = { id: 'seed-e', taskId: task.id, title: '合成关联日程', date, startTime: '09:00', endTime: '10:00', note: '' };
  fs.writeFileSync(path.join(profile, 'qishi-state.json'), JSON.stringify({
    courses: [], tasks: [task], events: [event], milestones: [{ id: 'fixture-m', title: '合成日期', date, note: '', annual: false }],
    picker: [{ id: 'fixture-p', title: '合成抽取', options: ['甲', '乙'] }],
  }));

  function stage(version, desktopSrc, rendererSrc) {
    const target = path.join(run, version);
    const copy = (source, to) => fs.cpSync(source, to, {
      recursive: true, filter: filename => !path.relative(source, filename).split(path.sep).includes('node_modules'),
    });
    copy(desktopSrc, path.join(target, 'desktop'));
    // The renderer's bundled OCR packages must remain in the desktop artifact.
    fs.cpSync(rendererSrc, path.join(target, 'desktop-dist'), { recursive: true });
    if (version === 'm5') stageAgendaRuntime(target);
    const bootstrap = path.join(target, 'start.cjs');
    fs.writeFileSync(bootstrap, `
      const { app, BrowserWindow, ipcMain, net } = require('electron');
      app.setPath('userData', ${JSON.stringify(profile)});
      app.setPath('sessionData', ${JSON.stringify(session)});
      app.setPath('documents', ${JSON.stringify(documents)});
      BrowserWindow.prototype.show = function () {};
      net.fetch = async () => { throw Error('Network disabled in synthetic acceptance'); };
      const register = ipcMain.handle.bind(ipcMain);
      global.agendaFixture = { reject: false, lose: false, legacy: [] };
      ipcMain.handle = (channel, handler) => register(channel, async (event, ...args) => {
        if (channel === 'qishi:state:save') global.agendaFixture.legacy.push(Object.keys(args[0]));
        if (channel === 'qishi:agenda:commit' && global.agendaFixture.reject) {
          global.agendaFixture.reject = false;
          return { ok: false, message: '合成持久化失败' };
        }
        const result = await handler(event, ...args);
        if (channel === 'qishi:agenda:commit' && global.agendaFixture.lose && result.ok) {
          global.agendaFixture.lose = false;
          throw new Error('Synthetic connection interrupted after commit');
        }
        return result;
      });
      require('./desktop/main.cjs');
    `);
    return bootstrap;
  }
  const current = stage('m5', __dirname, path.join(work, 'current-desktop'));
  const baselineDesktop = process.argv[2] || path.join(project, 'work/m4/electron-WkiaYI/current-desktop/desktop');
  const baseline = stage('m4', baselineDesktop, path.join(work, 'before-desktop'));
  const spawn = bootstrap => _electron.launch({ executablePath: require('electron'), args: [bootstrap], env });

  async function withPage(bootstrap, runPage) {
    const app = await spawn(bootstrap);
    try {
      assert.deepEqual(await app.evaluate(({ app }) => [app.getPath('userData'), app.getPath('sessionData')]), [profile, session]);
      const page = await app.firstWindow();
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
      try {
        await page.getByRole('button', { name: '周课表', exact: true }).click();
        await page.waitForFunction(() => {
          const button = document.querySelector('.batch-course-btn');
          return button && !button.disabled;
        });
      }
      catch (error) {
        console.error({ url: page.url(), errors, page: (await page.locator('body').innerText()).slice(0, 900) });
        throw error;
      }
      const result = await runPage(page, app);
      assert.deepEqual(errors, []);
      return result;
    } finally { await app.close(); }
  }

  const reads = page => page.evaluate(async () => {
    const { tasks, events, courses, reviews, annotations, calendarRevision } = await window.qishiDesktop.loadState();
    return { tasks, events, courses, reviews, annotations, calendarRevision };
  });
  const waitTask = (page, title) => page.waitForFunction(value => window.qishiDesktop.loadState().then(state =>
    state.tasks.some(task => task.title === value)), title);
  const taskBoard = async page => {
    await page.getByRole('button', { name: '任务', exact: true }).click();
    return page.getByRole('region', { name: '任务板' });
  };
  async function newTask(board, title) {
    await board.getByRole('button', { name: '添加任务', exact: true }).click();
    await board.getByLabel('任务标题').fill(title);
    await board.getByRole('button', { name: '创建任务', exact: true }).click();
  }
  async function newEvent(page, title, start = '11:00', end = '11:30') {
    await page.getByRole('button', { name: '安排时间', exact: true }).click();
    const form = page.getByRole('dialog', { name: '安排一段时间' });
    await form.getByLabel('做什么').fill(title);
    await form.getByLabel('日期', { exact: true }).fill(date);
    await form.getByLabel('开始时间').fill(start);
    await form.getByLabel('结束时间').fill(end);
    await form.getByRole('button', { name: '加入日程' }).click();
    await form.waitFor({ state: 'hidden' });
  }

  const before = await withPage(current, async (page, app) => {
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    const stage = page.locator('.character-motion-stage');
    await stage.waitFor();
    const board = await taskBoard(page);
    await newTask(board, 'M5 新任务');
    await waitTask(page, 'M5 新任务');
    const complete = board.locator('[data-task-id="seed-t"]').getByRole('button', { name: '完成任务', exact: true });
    await app.evaluate(() => { global.agendaFixture.reject = true; });
    await complete.click();
    await board.getByRole('alert').filter({ hasText: '合成持久化失败' }).waitFor();
    assert.notEqual(await stage.getAttribute('data-semantic-state'), 'celebrating');
    assert.equal((await reads(page)).tasks.find(item => item.id === task.id).status, 'in_progress');
    await complete.click();
    await page.waitForFunction(() => document.querySelector('.character-motion-stage')?.dataset.semanticState === 'celebrating');
    assert.equal((await reads(page)).tasks.find(item => item.id === task.id).status, 'done');
    await board.getByRole('button', { name: '全部', exact: true }).click();
    await board.locator('[data-task-id="seed-t"]').getByRole('button', { name: /查看关联日程/ }).click();
    await page.getByRole('dialog', { name: event.title }).getByRole('button', { name: '编辑', exact: true }).click();
    const edit = page.getByRole('dialog', { name: '编辑安排' });
    await edit.getByLabel('备注').fill('M5 兼容备注');
    await edit.getByRole('button', { name: '保存修改' }).click();
    await edit.waitFor({ state: 'hidden' });
    assert.equal((await reads(page)).events.find(item => item.id === event.id).note, 'M5 兼容备注');
    await newEvent(page, 'M5 新日程');
    const guards = await page.evaluate(async () => {
      const api = window.qishiDesktop, current = await api.loadState();
      let legacy;
      try { await api.saveState({ tasks: [], chatHistory: [] }); }
      catch (error) { legacy = error.message; }
      const command = { scope: 'tasks', patch: { tasks: [] }, baseTasks: current.tasks, id: crypto.randomUUID(), issuedAt: Date.now(),
        generation: current.profileGeneration, expectedCalendarRevision: current.calendarRevision };
      const old = await api.agenda.commit({ ...command, generation: 'old-generation' });
      const mixed = await api.agenda.commit({ ...command, patch: { tasks: [], annotations: [] } });
      const stale = await api.agenda.commit({ ...command, baseTasks: [] });
      return { legacy, old, mixed, stale };
    });
    assert.match(guards.legacy, /OWNER_CHANGED/);
    assert.match(guards.old.message, /OWNER_CHANGED/);
    assert.match(guards.mixed.message, /FORBIDDEN/);
    assert.match(guards.stale.message, /VERSION_CONFLICT/);
    const legacyWrites = await app.evaluate(() => global.agendaFixture.legacy);
    assert.ok(legacyWrites.some(keys => keys.includes('chatHistory') && !keys.includes('tasks')));
    console.log('PASS: actual Electron task save and failure/retry, committed Character feedback, Calendar creation and IPC ownership guards');
    return reads(page);
  });

  const describe = () => {
    const db = new DatabaseSync(path.join(profile, 'qishi-personal-os.sqlite'), { readOnly: true });
    try {
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      return {
        schema: db.prepare('SELECT name,sql FROM sqlite_schema ORDER BY name').all(),
        taskLink: db.prepare("SELECT id,task_id FROM calendar_blocks WHERE id='seed-e'").get(),
      };
    } finally { db.close(); }
  };
  const beforeUndo = describe();
  const afterLegacy = await withPage(baseline, async page => {
    assert.deepEqual(await reads(page), before);
    const board = await taskBoard(page);
    await newTask(board, 'M4 兼容回写');
    await waitTask(page, 'M4 兼容回写');
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await newEvent(page, 'M4 兼容日程回写', '14:00', '14:30');
    await page.waitForFunction(() => window.qishiDesktop.loadState().then(state =>
      state.events.some(event => event.title === 'M4 兼容日程回写')));
    return reads(page);
  });
  assert.deepEqual(describe(), beforeUndo);
  await withPage(current, async (page, app) => {
    assert.deepEqual(await reads(page), afterLegacy);
    const board = await taskBoard(page);
    await app.evaluate(() => { global.agendaFixture.lose = true; });
    await newTask(board, '提交后响应丢失');
    try { await board.getByRole('alert').filter({ hasText: '保存结果待核对' }).waitFor(); }
    catch (error) { console.error((await board.innerText()).slice(0, 900)); throw error; }
    await board.getByRole('button', { name: '创建任务', exact: true }).click();
    await board.getByRole('alert').filter({ hasText: '保存结果待核对' }).waitFor();
    assert.equal((await reads(page)).tasks.filter(item => item.title === '提交后响应丢失').length, 1);
  });
  const restored = await withPage(current, reads);
  assert.equal(restored.tasks.filter(item => item.title === '提交后响应丢失').length, 1);
  assert.deepEqual(describe(), beforeUndo);
  fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify({ before, afterLegacy, restored, sqlite: beforeUndo }, null, 2));
  console.log(`PASS: M5 → actual M4 read/write → M5, stable schema/IDs/FKs, lost response does not replay. ${run}`);
  const browserProfile = path.join(run, 'browser-profile');
  fs.mkdirSync(browserProfile);
  const browserBootstrap = path.join(run, 'browser.cjs');
  const html = path.join(run, 'm5/desktop-dist/index.html');
  fs.writeFileSync(browserBootstrap, `
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(browserProfile)});
    app.setPath('sessionData', ${JSON.stringify(browserProfile)});
    void app.whenReady().then(() => new BrowserWindow({ show: false, width: 1440, height: 920, webPreferences: {
      sandbox: true, contextIsolation: true, backgroundThrottling: false,
    } }).loadFile(${JSON.stringify(html)}));
  `);
  const browser = await spawn(browserBootstrap);
  try {
    const page = await browser.firstWindow();
    page.setDefaultTimeout(12000);
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
    assert.equal(await page.evaluate(() => typeof window.qishiDesktop), 'undefined');
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await newEvent(page, '浏览器合成日程');
    const board = await taskBoard(page);
    await newTask(board, '浏览器合成任务');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('qishi-study-tasks')).some(task => task.title === '浏览器合成任务'));
    await page.reload();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('qishi-events')).some(event => event.title === '浏览器合成日程'));
    await (await taskBoard(page)).getByText('浏览器合成任务', { exact: true }).waitFor();
    assert.equal(fs.readdirSync(browserProfile).some(file => file.endsWith('.sqlite')), false);
  } finally { await browser.close(); }
  console.log('PASS: browser fallback retains original localStorage keys and reopens Calendar and Tasks writes');
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

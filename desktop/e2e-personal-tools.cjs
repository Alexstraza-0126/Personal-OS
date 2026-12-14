const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { stageAgendaRuntime } = require('./stage-agenda-runtime.cjs');

const root = path.resolve(__dirname, '../work/m3');
const currentBuild = path.resolve(process.argv[2] || path.join(root, 'current-desktop'));
const withPicker = process.argv.includes('--picker');
const rollback = process.argv.includes('--rollback');

async function verify() {
  fs.mkdirSync(root, { recursive: true });
  const run = fs.mkdtempSync(path.join(root, 'tools-e2e-'));
  const profile = path.join(run, 'profile');
  const sessionData = path.join(run, 'session');
  fs.mkdirSync(profile);
  fs.mkdirSync(sessionData);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  fs.writeFileSync(path.join(profile, 'qishi-state.json'), JSON.stringify({
    courses: [], tasks: [], events: [], picker: [{ id: 'p1', title: '合成抽取', options: ['甲', '乙'] }],
    milestones: [{ id: 'seed', title: '原有重要日', date, note: '', annual: false }],
  }));
  const database = path.join(profile, 'qishi-personal-os.sqlite');

  function stage(name, build, previous = false) {
    const base = path.join(run, name);
    const main = path.join(base, 'desktop');
    fs.cpSync(__dirname, main, {
      recursive: true, filter: source => !path.relative(__dirname, source).split(path.sep).includes('node_modules'),
    });
    stageAgendaRuntime(base);
    if (previous) for (const file of ['main.cjs', 'preload.cjs', 'personal-os-store.cjs']) {
      fs.copyFileSync(path.join(root, 'before', 'desktop', file + '.snapshot'), path.join(main, file));
    }
    fs.cpSync(build, path.join(base, 'desktop-dist'), { recursive: true });
    const bootstrap = path.join(base, 'start.cjs');
    fs.writeFileSync(bootstrap, `
      const { app, BrowserWindow, ipcMain, net } = require('electron');
      app.setPath('userData', ${JSON.stringify(profile)});
      app.setPath('sessionData', ${JSON.stringify(sessionData)});
      app.setPath('documents', ${JSON.stringify(run)});
      net.fetch = async () => { throw new Error('Network disabled in PersonalTools acceptance'); };
      BrowserWindow.prototype.show = function () {};
      const register = ipcMain.handle.bind(ipcMain);
      ipcMain.handle = (channel, handler) => register(channel, async (...args) => {
        const result = await handler(...args);
        if (channel === 'qishi:personal-tools:import-backup' && global.dropSyntheticImportResponse && result?.result?.ok) {
          global.dropSyntheticImportResponse = false;
          throw new Error('Synthetic IPC response loss after commit');
        }
        return result;
      });
      require(${JSON.stringify(path.join(main, 'main.cjs'))});`);
    return bootstrap;
  }
  const current = stage('current', currentBuild);
  const before = rollback ? stage('m2', path.join(root, '../../work/m2/current-desktop'), true) : null;
  const env = { ...process.env };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'QISHI_DESKTOP_DEV_URL', 'QISHI_DEV_RESTART_SESSION']) delete env[key];
  let app, page;
  async function launch(file) {
    app = await _electron.launch({ executablePath: require('electron'), args: [file], env });
    page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => fs.appendFileSync(path.join(run, 'page-errors.txt'), String(error.stack) + '\n'));
    assert.deepEqual(await app.evaluate(({ app: electron }) => [electron.getPath('userData'), electron.getPath('sessionData')]), [profile, sessionData]);
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
    await page.getByRole('region', { name: '近期重要日' }).waitFor();
    await page.evaluate(() => window.qishiDesktop.loadState());
  }
  async function quit() { if (app) await app.close(); app = null; }
  const read = () => page.evaluate(() => window.qishiDesktop.personalTools.read());
  const send = (basis, command, commandId = require('node:crypto').randomUUID()) =>
    page.evaluate(request => window.qishiDesktop.personalTools.execute(request), {
      generation: basis.generation, revisions: basis.revisions, command, commandId,
    });
  const wait = (key, title) => page.waitForFunction(async ({ key, title }) =>
    (await window.qishiDesktop.loadState())[key].some(item => item.title === title), { key, title });
  const openMilestones = () => page.getByRole('button', { name: '重要日倒计时' }).click();
  async function create(title, note = '') {
    await page.getByLabel('重要日名称').fill(title);
    await page.getByLabel('重要日日期').fill(date);
    if (note) await page.getByLabel('重要日说明').fill(note);
    await page.getByRole('dialog').getByRole('button', { name: '添加', exact: true }).click();
  }
  try {
    await launch(current);
    const initial = await read();
    assert.deepEqual(initial.ownedKeys, withPicker ? ['milestones', 'picker'] : ['milestones']);
    await openMilestones();
    await create('模块写入', '合成备注');
    await wait('milestones', '模块写入');
    await page.getByRole('button', { name: '编辑模块写入' }).click();
    const oldDraftBasis = await read();
    const item = oldDraftBasis.values.milestones.find(value => value.title === '模块写入');
    const updated = await send(oldDraftBasis, { type: 'saveMilestone', id: item.id, draft: { ...item, title: '其他窗口提交' } });
    assert.equal(updated.ok, true);
    await page.getByLabel('重要日名称').fill('保留的未提交草稿');
    await page.getByRole('button', { name: '保存重要日' }).click();
    await page.getByRole('alert').filter({ hasText: '草稿已保留' }).waitFor();
    assert.equal(await page.getByLabel('重要日名称').inputValue(), '保留的未提交草稿');
    await page.getByRole('button', { name: '保存重要日' }).click();
    await wait('milestones', '保留的未提交草稿');
    await page.getByRole('button', { name: '删除原有重要日' }).click();
    await page.getByRole('button', { name: '删除原有重要日' }).waitFor({ state: 'detached' });

    // Real SQLite write contention produces a rollback, keeps the form values and can be retried.
    const lock = new DatabaseSync(database);
    try {
      lock.exec('BEGIN IMMEDIATE');
      await create('写失败仍保留草稿');
      await page.getByRole('alert').filter({ hasText: '保存失败' }).waitFor();
      assert.equal(await page.getByLabel('重要日名称').inputValue(), '写失败仍保留草稿');
      assert.equal((await read()).values.milestones.some(entry => entry.title === '写失败仍保留草稿'), false);
      lock.exec('ROLLBACK');
    } finally { lock.close(); }
    await page.getByRole('dialog').getByRole('button', { name: '添加', exact: true }).click();
    await wait('milestones', '写失败仍保留草稿');
    await page.getByRole('button', { name: '完成', exact: true }).click();

    await assert.rejects(page.evaluate(generation => window.qishiDesktop.saveState({
      profileGeneration: generation, milestones: [], tasks: [{ id: 'forbidden', title: 'forbidden' }],
    }), initial.generation), /整个请求未保存/);
    await assert.rejects(page.evaluate(() => window.qishiDesktop.saveState({
      profileGeneration: 'stale-generation', chatHistory: [{ id: 'forbidden' }],
    })), /档案代次/);
    const original = await page.evaluate(() => window.qishiDesktop.loadState());
    assert.equal(original.tasks.length, 0);
    assert.ok(!original.chatHistory?.some(entry => entry.id === 'forbidden'));
    assert.equal(original.milestones.length, 2);
    const seeded = await page.evaluate(async () => {
      const api = window.qishiDesktop;
      const tasks = [{ id: 'allowed', title: '合法未提交修改', status: 'ready' }];
      if (!api.agenda) return api.saveState({ tasks });
      const state = await api.loadState();
      return api.agenda.commit({ id: crypto.randomUUID(), issuedAt: Date.now(), generation: state.profileGeneration,
        expectedCalendarRevision: state.calendarRevision, scope: 'tasks', patch: { tasks }, baseTasks: state.tasks });
    });
    assert.equal(seeded.ok, true);
    const checkpoint = await read();
    if (withPicker) {
      const rejected = await page.evaluate(async ({ checkpoint }) => {
        const api = window.qishiDesktop, state = await api.loadState();
        return api.personalTools.importBackup({
          generation: checkpoint.generation, revisions: checkpoint.revisions, commandId: 'e2e-import-check',
          command: { type: 'importTools', values: { milestones: [], picker: [{ id: 'bad', options: [] }] } },
        }, { profileGeneration: checkpoint.generation, expectedCalendarRevision: state.calendarRevision, tasks: [], baseTasks: state.tasks });
      }, { checkpoint });
      assert.equal(rejected.result.error.code, 'INVALID_INPUT');
      assert.deepEqual((await read()).values, checkpoint.values);
    }

    if (withPicker) {
      assert.equal(checkpoint.values.picker[0].id, 'p1');
      await page.getByRole('button', { name: '随机抽取', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '随机抽取' });
      await dialog.getByPlaceholder('新项目，例如：周末去哪玩').fill('模块抽取项目');
      await dialog.getByRole('button', { name: '新建项目' }).click();
      await wait('picker', '模块抽取项目');
      await dialog.getByPlaceholder('添加一个候选项').fill('新增选项');
      await dialog.getByRole('button', { name: '添加', exact: true }).click();
      await dialog.getByRole('button', { name: '删除新增选项' }).waitFor();
      await dialog.getByRole('button', { name: /抽取“模块抽取项目”/ }).click();
      await dialog.getByText('今天就决定是它').waitFor();
      await dialog.getByLabel('项目名称').fill('模块抽取已改名');
      await wait('picker', '模块抽取已改名');
      await dialog.getByRole('button', { name: '删除新增选项' }).click();
      await dialog.getByRole('button', { name: '删除新增选项' }).waitFor({ state: 'detached' });
      await dialog.getByPlaceholder('新项目，例如：周末去哪玩').fill('待删除抽取项目');
      await dialog.getByRole('button', { name: '新建项目' }).click();
      await wait('picker', '待删除抽取项目');
      await dialog.getByRole('button', { name: '删除当前项目' }).click();
      await dialog.getByRole('button', { name: '待删除抽取项目', exact: true }).waitFor({ state: 'detached' });
      await page.keyboard.press('Escape');
      await assert.rejects(page.evaluate(() => window.qishiDesktop.saveState({ picker: [], tasks: [] })), /整个请求未保存/);
      assert.ok((await page.evaluate(() => window.qishiDesktop.loadState())).tasks.some(task => task.id === 'allowed'));
    }
    const beforeRollback = await read();
    await quit();

    if (before) {
      await launch(before);
      const historical = await page.evaluate(() => window.qishiDesktop.loadState());
      assert.deepEqual(historical.milestones, beforeRollback.values.milestones);
      if (withPicker) assert.deepEqual(historical.picker, beforeRollback.values.picker);
      assert.equal(historical.milestones.find(entry => entry.title === '保留的未提交草稿').id, item.id);
      await openMilestones();
      await page.getByRole('button', { name: '编辑保留的未提交草稿' }).click();
      await page.getByLabel('重要日名称').fill('旧版回写已验证');
      await page.getByRole('button', { name: '保存重要日' }).click();
      await wait('milestones', '旧版回写已验证');
      if (withPicker) {
        const old = historical.picker.find(value => value.title === '模块抽取已改名');
        assert.ok(old);
        await page.getByRole('button', { name: '完成', exact: true }).click();
        await page.getByRole('button', { name: '随机抽取', exact: true }).click();
        await page.getByRole('button', { name: '模块抽取已改名', exact: true }).click();
        await page.getByLabel('项目名称').fill('旧版抽取回写');
        await wait('picker', '旧版抽取回写');
      }
      await quit();
    }

    await launch(current);
    const restarted = await read();
    assert.notEqual(restarted.generation, checkpoint.generation);
    assert.equal(restarted.values.milestones.find(entry => entry.title === (before ? '旧版回写已验证' : '保留的未提交草稿')).id, item.id);
    if (withPicker) {
      const migrated = beforeRollback.values.picker.find(entry => entry.title === '模块抽取已改名');
      const record = restarted.values.picker.find(entry => entry.title === (before ? '旧版抽取回写' : '模块抽取已改名'));
      assert.equal(record.id, migrated.id);
      assert.deepEqual(record.options, migrated.options);
    }
    assert.equal((await send(checkpoint, { type: 'deleteMilestone', id: item.id })).error.code, 'OWNER_CHANGED');
    await assert.rejects(page.evaluate(generation => window.qishiDesktop.saveState({
      profileGeneration: generation, tasks: [],
    }), checkpoint.generation), /档案代次/);
    if (withPicker) {
      await app.evaluate(() => { global.dropSyntheticImportResponse = true; });
      await page.getByRole('button', { name: '数据与备份' }).click();
      await page.getByPlaceholder(/支持 schema/).fill(JSON.stringify({
        schema: 'qishi.schedule', version: 1, events: [], courses: [],
        milestones: [...restarted.values.milestones, { id: 'import-confirm-lost', date, title: '导入已提交', note: '', annual: false }],
        picker: restarted.values.picker,
        tasks: [{ id: 'import-task', status: 'ready', title: '同事务任务', dueAt: null, source: 'manual', note: '' }],
      }));
      await page.getByRole('button', { name: '校验并预览' }).click();
      await page.getByRole('button', { name: '确认导入' }).click();
      await page.getByText(/未能确认导入结果/).waitFor();
      await wait('milestones', '导入已提交');
      await wait('tasks', '同事务任务');
      await page.reload();
      await page.getByRole('region', { name: '近期重要日' }).getByText('导入已提交').waitFor();
      await wait('tasks', '同事务任务');
    }
    assert.equal(fs.existsSync(path.join(run, 'page-errors.txt')), false);
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
    fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify({
      keys: restarted.ownedKeys, schema: 5, rollback: Boolean(before), persistentId: item.id,
      interleavedRevisionRejected: true, staleGenerationRejected: true, mixedPatchRejected: true, injectedWriteFailureRecovered: true,
      lostImportResponsePreservedCommit: withPicker,
    }, null, 2));
    console.log(`PASS: isolated Electron CRUD, interleaved conflict, draft retry, single owner and restart${rollback ? ', real M2 rollback and legacy write' : ''}. ${run}`);
  } finally { await quit(); }

  if (withPicker) {
    const fallback = path.join(run, 'browser-profile');
    const bootstrap = path.join(run, 'browser.cjs');
    fs.mkdirSync(fallback);
    fs.writeFileSync(bootstrap, `
      const { app, BrowserWindow } = require('electron');
      app.setPath('userData', ${JSON.stringify(fallback)});
      app.setPath('sessionData', ${JSON.stringify(fallback)});
      void app.whenReady().then(() => new BrowserWindow({ show: false, width: 1280, height: 850,
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
      }).loadFile(${JSON.stringify(path.join(currentBuild, 'index.html'))}));`);
    try {
      app = await _electron.launch({ executablePath: require('electron'), args: [bootstrap], env });
      page = await app.firstWindow();
      page.setDefaultTimeout(12000);
      await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
      assert.equal(await page.evaluate(() => typeof window.qishiDesktop), 'undefined');
      await openMilestones();
      await create('浏览器独立写入');
      const saved = await page.waitForFunction(() => JSON.parse(localStorage.getItem('qishi-milestones') ?? '[]')
        .find(item => item.title === '浏览器独立写入')?.id);
      const id = await saved.jsonValue();
      await page.getByRole('button', { name: '完成', exact: true }).click();
      await page.getByRole('button', { name: '随机抽取', exact: true }).click();
      await page.getByPlaceholder('新项目，例如：周末去哪玩').fill('浏览器抽取项目');
      await page.getByRole('button', { name: '新建项目', exact: true }).click();
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('qishi-picker') ?? '[]')
        .some(item => item.title === '浏览器抽取项目'));
      await page.reload();
      assert.equal(await page.evaluate(title => JSON.parse(localStorage.getItem('qishi-milestones') ?? '[]')
        .find(item => item.title === title)?.id, '浏览器独立写入'), id);
      await page.getByRole('region', { name: '近期重要日' }).getByText('浏览器独立写入').waitFor();
      await page.getByRole('button', { name: '随机抽取', exact: true }).click();
      await page.getByRole('button', { name: '浏览器抽取项目', exact: true }).waitFor();
      assert.equal(fs.readdirSync(fallback).some(file => file.endsWith('.sqlite')), false);
      console.log('PASS: no-preload browser fallback, native localStorage keys, both tools preserved on reload');
    } finally { await quit(); }
  }
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });

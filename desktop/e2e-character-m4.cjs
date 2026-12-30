const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '../work/m4');
const env = { ...process.env };
for (const key of ['ELECTRON_RUN_AS_NODE', 'QISHI_DESKTOP_DEV_URL', 'QISHI_DEV_RESTART_SESSION']) delete env[key];

function sqlite(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const schema = db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();
    const rows = Object.fromEntries(schema.filter(row => row.type === 'table').map(({ name }) => [
      name, db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all()
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    ]));
    return { schema, rows, version: db.prepare('PRAGMA user_version').get().user_version };
  } finally { db.close(); }
}

async function verify() {
  fs.mkdirSync(root, { recursive: true });
  const run = fs.mkdtempSync(path.join(root, 'electron-'));
  const profile = path.join(run, 'synthetic-profile');
  const session = path.join(run, 'synthetic-session');
  fs.mkdirSync(profile);
  fs.mkdirSync(session);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(Date.now() + 86400000));
  fs.writeFileSync(path.join(profile, 'qishi-state.json'), JSON.stringify({
    courses: [], milestones: [{ id: 'seed-m', title: '合成日期', date: day, note: '', annual: false }],
    picker: [{ id: 'seed-p', title: '合成抽取', options: ['甲', '乙'] }],
    tasks: [{ id: 'seed-t', title: '角色验收任务', dueAt: null, note: '', source: 'manual', status: 'in_progress' }],
    events: [{ id: 'seed-e', taskId: 'seed-t', title: '角色验收日程', date: day, startTime: '09:00', endTime: '10:00', note: '' }],
    ai: { endpoint: 'https://fixture.invalid/v1', model: 'fixture', encryptedKey: '' },
  }));

  function stage(name) {
    const target = path.join(run, name);
    fs.cpSync(__dirname, path.join(target, 'desktop'), {
      recursive: true, filter: source => !path.relative(__dirname, source).split(path.sep).includes('node_modules'),
    });
    fs.cpSync(path.join(root, name), path.join(target, 'desktop-dist'), { recursive: true });
    const bootstrap = path.join(target, 'start.cjs');
    fs.writeFileSync(bootstrap, `
      const { app, BrowserWindow, ipcMain, net } = require('electron');
      app.setPath('userData', ${JSON.stringify(profile)});
      app.setPath('sessionData', ${JSON.stringify(session)});
      BrowserWindow.prototype.show = function () {};
      global.characterFixture = { pending: null, requests: 0, failSave: false, blockOther: 0 };
      const fixture = global.characterFixture;
      net.fetch = async (url, options) => {
        if (new URL(url).hostname !== 'fixture.invalid') { fixture.blockOther++; throw new Error('Non-fixture network blocked'); }
        fixture.requests++;
        const body = String(options?.body || '');
        const acceptanceForeground = body.includes('合成对话') && !body.includes('模拟角色失败');
        if (acceptanceForeground) await new Promise(resolve => { fixture.pending = resolve; });
        const turn = body.includes('模拟角色失败') ? { kind: 'reply' } : { kind: 'reply', text: '这是合成角色回答。' };
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(turn) } }] }), { status: 200 });
      };
      const register = ipcMain.handle.bind(ipcMain);
      ipcMain.handle = (channel, handler) => register(channel, (event, ...args) => {
        if (channel === 'qishi:state:save' && fixture.failSave && args[0]?.tasks?.some(task => task.status === 'done')) {
          fixture.failSave = false; throw new Error('合成持久化失败');
        }
        return handler(event, ...args);
      });
      require(${JSON.stringify(path.join(target, 'desktop', 'main.cjs'))});`);
    return bootstrap;
  }
  const migrated = stage('current-desktop');
  const legacy = stage('before-desktop');
  const readDisk = () => ({
    personal: sqlite(path.join(profile, 'qishi-personal-os.sqlite')),
    knowledge: sqlite(path.join(profile, 'qishi-knowledge.sqlite')),
  });

  async function inspect(bootstrap, step, exercise = false) {
    const app = await _electron.launch({ executablePath: require('electron'), args: [bootstrap], env });
    let state, layout, exercised;
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      assert.deepEqual(await app.evaluate(({ app: desktop }) => [desktop.getPath('userData'), desktop.getPath('sessionData')]), [profile, session]);
      await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
      await page.getByRole('region', { name: '近期重要日' }).getByText('合成日期').waitFor();
      state = await page.evaluate(async () => {
        const desktop = window.qishiDesktop;
        const fields = await desktop.loadState();
        delete fields.profileGeneration;
        return { fields, tools: (await desktop.personalTools.read()).values, folders: await desktop.knowledge.listFolders() };
      });
      await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
      const stage = page.locator('.character-motion-stage');
      const image = stage.locator('.character-sprite');
      await image.waitFor();
      const requireState = expected => page.waitForFunction(state =>
        document.querySelector('.character-motion-stage')?.getAttribute('data-semantic-state') === state, expected);
      await requireState('idle');
      await stage.locator('.character-ambient').waitFor();
      layout = [];
      for (const width of [1440, 1060, 940, 680]) {
        const viewport = await app.evaluate(({ BrowserWindow }, value) => {
          const window = BrowserWindow.getAllWindows()[0];
          window.setMinimumSize(0, 0);
          window.setContentSize(value, 850);
          return window.getContentSize();
        }, width);
        assert.equal(viewport[0], width);
        await page.waitForFunction(width => innerWidth === width, width);
        await page.waitForFunction(() => document.querySelector('.character-sprite')?.naturalWidth > 0);
        const dimensions = await stage.evaluate(node => {
          const stage = node.getBoundingClientRect();
          const pane = node.parentElement.getBoundingClientRect();
          return [stage.width, stage.height, pane.width, pane.height].map(value => Math.round(value * 10) / 10);
        });
        assert.ok(dimensions[0] > 0 && dimensions[1] > 0 && dimensions[2] <= width);
        layout.push({ width, dimensions });
      }
      if (exercise) {
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 850));
        const ambient = page.getByRole('button', { name: '角色环境光' });
        await ambient.click();
        await stage.locator('.character-ambient').waitFor({ state: 'detached' });
        await ambient.click();
        await stage.locator('.character-ambient').waitFor();
        const pane = page.getByRole('button', { name: '和 persona 互动' });
        await pane.hover();
        await page.waitForFunction(() => document.querySelector('.character-motion-stage')?.getAttribute('data-attention-level') === '1');
        await pane.click();
        await requireState('curious');
        await requireState('idle');
        const input = page.getByRole('textbox', { name: 'AI 消息' });
        await input.fill('你好，这是合成对话，聊聊今天吧');
        await page.getByRole('button', { name: '发送', exact: true }).click();
        await requireState('thinking');
        for (let attempt = 0; attempt < 100; attempt++) {
          const released = await app.evaluate(() => {
            const pending = global.characterFixture.pending;
            if (!pending) return false;
            global.characterFixture.pending = null;
            pending();
            return true;
          });
          if (released) break;
          if (attempt === 99) throw new Error('Mock provider was not reached');
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        await requireState('speaking');
        await page.getByText('这是合成角色回答。', { exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector('.ai-message-avatar')?.naturalWidth > 0);
        await requireState('idle');
        await input.fill('模拟角色失败');
        await page.getByRole('button', { name: '发送', exact: true }).click();
        await requireState('surprised');
        await page.getByText(/这次没有生成新安排/).waitFor();
        await requireState('idle');
        await page.getByRole('button', { name: '任务', exact: true }).click();
        await page.getByRole('button', { name: '全部', exact: true }).click();
        const task = page.locator('[data-task-id="seed-t"]');
        const complete = task.getByRole('button', { name: '完成任务', exact: true });
        await app.evaluate(() => { global.characterFixture.failSave = true; });
        await complete.click();
        await page.getByText(/任务完成状态保存失败/).waitFor();
        assert.notEqual(await stage.getAttribute('data-semantic-state'), 'celebrating');
        assert.equal(await page.evaluate(async () => (await window.qishiDesktop.loadState()).tasks[0].status), 'in_progress');
        await complete.click();
        await requireState('celebrating');
        assert.equal(await page.evaluate(async () => (await window.qishiDesktop.loadState()).tasks[0].status), 'done');
        await requireState('idle');
        await task.getByRole('button', { name: /查看关联日程/ }).click();
        await page.getByRole('button', { name: '完成这项日程', exact: true }).click();
        await requireState('celebrating');
        assert.equal(await page.evaluate(async () => (await window.qishiDesktop.loadState()).events[0].completed), true);
        const eventDialog = page.getByRole('dialog', { name: '角色验收日程' });
        await eventDialog.getByRole('button', { name: '关闭', exact: true }).click();
        await eventDialog.waitFor({ state: 'hidden' });
        const png = await app.evaluate(async ({ BrowserWindow }) => {
          const contents = BrowserWindow.getAllWindows()[0].webContents;
          const options = { stayHidden: true, stayAwake: true };
          await contents.capturePage(undefined, options);
          return (await contents.capturePage(undefined, options)).toPNG().toString('base64');
        });
        fs.writeFileSync(path.join(run, 'electron-character.png'), Buffer.from(png, 'base64'));
        assert.equal(await app.evaluate(() => global.characterFixture.blockOther), 0);
        exercised = {
          ambientToggle: true, hover: true, click: 'curious',
          ai: ['thinking', 'speaking', 'idle', 'surprised', 'idle'],
          rejectedTaskSave: 'in_progress', committedTaskSave: 'done', committedScheduleCompletion: true,
        };
      }
      assert.deepEqual(errors, []);
    } finally { await app.close(); }
    const result = { state, layout, ...(exercise ? { exercised } : { sqlite: readDisk() }) };
    fs.writeFileSync(path.join(run, step + '.json'), JSON.stringify(result, null, 2));
    return result;
  }
  const first = await inspect(migrated, '01-enabled');
  const withdrawn = await inspect(legacy, '02-withdrawn');
  assert.deepEqual(withdrawn, first);
  // Compare restored reads before intentionally changing any business records.
  const restored = await inspect(migrated, '03-restored');
  assert.deepEqual(restored, first);
  await inspect(migrated, '04-real-lifecycle', true);
  assert.equal(first.sqlite.personal.rows.calendar_blocks[0].task_id, 'seed-t');
  assert.equal(first.sqlite.knowledge.version, 8);
  console.log(`PASS: original and migrated real Electron, same profile/DB/geometry, mocked AI and committed-only feedback. ${run}`);
}

async function verifyArchive(archive, run) {
  const asar = require('@electron/asar');
  const images = asar.listPackage(archive).filter(file => /[/\\]desktop-dist[/\\]assets[/\\][^/\\]+\.png$/.test(file));
  for (const name of ['whale-maid-main-neutral', 'whale-maid-chat-neutral', 'whale-maid-main-interaction', 'whale-maid-thinking', 'whale-maid-avatar-chibi', '透明背景的蓝色云雾光晕']) {
    const entry = images.find(image => image.includes(name));
    assert.ok(entry, name);
    const png = asar.extractFile(archive, path.normalize(entry.replace(/^[/\\]/, '')));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    const original = fs.readFileSync(path.resolve(__dirname, '../modules/character/assets/whale-maid', name + '.png'));
    assert.equal(createHash('sha256').update(png).digest('hex'), createHash('sha256').update(original).digest('hex'));
  }
  const profile = path.join(run, 'asar-profile');
  fs.mkdirSync(profile);
  const start = path.join(run, 'asar.cjs');
  fs.writeFileSync(start, `
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(profile)});
    app.setPath('sessionData', ${JSON.stringify(profile)});
    void app.whenReady().then(() => new BrowserWindow({ show: false, backgroundColor: '#ffffff',
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    }).loadFile(${JSON.stringify(path.join(archive, 'desktop-dist', 'index.html'))}));`);
  const app = await _electron.launch({ executablePath: require('electron'), args: [start], env });
  try {
    const page = await app.firstWindow();
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.character-sprite, .character-ambient')]
      .filter(image => image.naturalWidth > 0 && image.src.includes('app.asar')).length >= 2);
    assert.equal(await page.evaluate(() => typeof window.qishiDesktop), 'undefined');
    console.log(`PASS: all six PNGs present in ASAR, live portrait and ambient load from archive: ${archive}`);
  } finally { await app.close(); }
}

async function runAcceptance() {
  if (process.argv[2] === '--archive-only') {
    fs.mkdirSync(root, { recursive: true });
    await verifyArchive(path.resolve(process.argv[3]), fs.mkdtempSync(path.join(root, 'archive-')));
  } else {
    await verify();
  }
}

void runAcceptance().catch(error => { console.error(error); process.exitCode = 1; });

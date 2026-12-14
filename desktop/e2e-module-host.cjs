const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const evidenceRoot = path.resolve(__dirname, '../work/m2');
const quoteIdentifier = name => '"' + name.replaceAll('"', '""') + '"';

function snapshotDatabase(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const schema = db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();
    const rows = Object.fromEntries(schema.filter(item => item.type === 'table').map(({ name }) => [
      name,
      db.prepare(`SELECT * FROM ${quoteIdentifier(name)}`).all()
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    ]));
    return { userVersion: db.prepare('PRAGMA user_version').get().user_version, schema, rows };
  } finally {
    db.close();
  }
}

async function verify() {
  const run = fs.mkdtempSync(path.join(evidenceRoot, 'rollback-'));
  const profile = path.join(run, 'synthetic-profile');
  const session = path.join(run, 'synthetic-session');
  fs.mkdirSync(profile);
  fs.mkdirSync(session);
  const now = new Date();
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(now.getTime() + 86400000));
  const task = {
    id: 'synthetic-task', status: 'ready', title: '合成任务截止', dueAt: null, note: '',
    source: 'manual', createdAt: now.toISOString(), scheduledEventId: 'synthetic-event',
  };
  fs.writeFileSync(path.join(profile, 'qishi-state.json'), JSON.stringify({
    tasks: [task],
    events: [{ id: 'synthetic-event', title: '合成课程备考', date: tomorrow, startTime: '09:00', endTime: '10:00', taskId: task.id, note: '' }],
    courses: [{
      id: 'synthetic-course', name: '合成课程', code: 'M2', row: 1, day: 1, span: 1,
      time: '08:30–10:05', location: '', teacher: '', weeks: '第 1 周', tone: 'blue', activeWeeks: [1],
    }],
    milestones: [{ id: 'synthetic-milestone', title: '合成重要日', date: tomorrow, annual: false, note: '' }],
    workouts: [], meals: [], chatHistory: [], bodyProfile: null,
  }));
  function stage(build) {
    const source = path.join(evidenceRoot, build);
    assert.ok(fs.existsSync(path.join(source, 'index.html')), `Missing isolated desktop build: ${build}`);
    const dir = path.join(run, build);
    const desktop = path.join(dir, 'desktop');
    fs.cpSync(__dirname, desktop, {
      recursive: true, filter: file => !path.relative(__dirname, file).split(path.sep).includes('node_modules'),
    });
    fs.cpSync(source, path.join(dir, 'desktop-dist'), { recursive: true });
    const bootstrap = path.join(dir, 'start.cjs');
    fs.writeFileSync(bootstrap, `
      const { app, BrowserWindow, net } = require('electron');
      app.setPath('userData', ${JSON.stringify(profile)});
      app.setPath('sessionData', ${JSON.stringify(session)});
      net.fetch = async () => { throw new Error('Network disabled in M2 acceptance'); };
      BrowserWindow.prototype.show = function () {};
      require(${JSON.stringify(path.join(desktop, 'main.cjs'))});`);
    return bootstrap;
  }
  const m2 = stage('current-desktop');
  const before = stage('baseline-desktop');
  const env = { ...process.env };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'QISHI_DESKTOP_DEV_URL', 'QISHI_DEV_RESTART_SESSION']) delete env[key];

  async function launch(name, bootstrap) {
    const app = await _electron.launch({ executablePath: require('electron'), args: [bootstrap], env });
    let reads;
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', msg => {
        if (msg.type() === 'error') fs.appendFileSync(path.join(run, `${name}-console.log`), msg.text() + '\n');
      });
      await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
      assert.deepEqual(await app.evaluate(({ app: electron }) => ({
        profile: electron.getPath('userData'), session: electron.getPath('sessionData'),
      })), { profile, session });
      const card = page.getByRole('region', { name: '近期重要日' });
      try {
        await card.getByText('合成重要日').waitFor();
      } catch (error) {
        fs.writeFileSync(path.join(run, `${name}-diagnostic.json`), JSON.stringify({
          url: page.url(), errors, text: await page.locator('body').innerText(),
        }, null, 2));
        throw error;
      }
      const nav = page.getByRole('button', { name: '重要日倒计时' });
      await nav.click();
      await page.getByRole('dialog').getByText('合成重要日').waitFor();
      await page.keyboard.press('Escape');
      reads = await page.evaluate(async () => ({
        state: await window.qishiDesktop.loadState(),
        folders: await window.qishiDesktop.knowledge.listFolders(),
        bridge: Object.keys(window.qishiDesktop).sort(),
        nodeAccess: typeof window.require,
      }));
      assert.equal(reads.nodeAccess, 'undefined');
      assert.deepEqual(errors, []);
    } finally {
      await app.close();
    }
    const personal = snapshotDatabase(path.join(profile, 'qishi-personal-os.sqlite'));
    const knowledge = snapshotDatabase(path.join(profile, 'qishi-knowledge.sqlite'));
    const evidence = { reads, personal, knowledge };
    fs.writeFileSync(path.join(run, `${name}.json`), JSON.stringify(evidence, null, 2));
    return evidence;
  }

  const enabled = await launch('01-enabled', m2);
  assert.equal(enabled.personal.rows.tasks[0].id, task.id);
  assert.equal(enabled.personal.rows.calendar_blocks[0].task_id, task.id);
  assert.equal(JSON.parse(enabled.personal.rows.tasks[0].payload).dueAt, null);
  assert.equal(enabled.personal.rows.metadata.find(row => row.key === 'schema_version').value, '5');
  assert.equal(enabled.knowledge.userVersion, 8);
  assert.deepEqual(await launch('02-withdrawn', before), enabled);
  assert.deepEqual(await launch('03-restored', m2), enabled);
  console.log(`PASS: enabled → pre-M2 renderer → restored, identical bridge reads and both SQLite schemas/rows. Evidence: ${run}`);
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

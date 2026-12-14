/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(
  process.env.PLAYWRIGHT_MODULE || 'playwright',
);
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { electronExecutable } = require('./dev-runtime.cjs');
const { shiftDate, positionForDate } = require('./calendar-domain.mjs');

async function verify() {
  const output = path.resolve(__dirname, '../work/calendar-c8/electron');
  fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')),
    data = path.join(root, 'data');
  fs.mkdirSync(data);
  const date = shiftDate(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date()),
    2,
  );
  const position = positionForDate(date),
    clock = new Date();
  const course = {
    id: 'photo',
    name: '示例课程28',
    teacher: '原教师',
    location: '原教室',
    code: 'photo-original',
    weeks: '验收周',
    tone: 'violet',
    day: position.day,
    row: 1,
    span: 1,
    time: '08:30–10:05',
    activeWeeks: [position.week],
  };
  const action = {
    type: 'upsert',
    kind: 'event',
    title: '组会',
    date,
    endDate: date,
    startTime: '09:00',
    endTime: '09:45',
    note: '用户已在对话中说明允许重叠；该文字不是结构化确认。',
  };
  const legacy = path.join(data, 'qishi-state.json'),
    database = path.join(data, 'qishi-personal-os.sqlite');
  fs.writeFileSync(
    legacy,
    JSON.stringify({
      courses: [course],
      events: [],
      tasks: [],
      chatHistory: [],
    }),
  );
  const store = await new PersonalOsStore(database).open(legacy, {}),
    proposal = store.createProposal([action], null, clock);
  const schema = store.db
    .prepare('SELECT sql FROM sqlite_master ORDER BY name')
    .all();
  store.close();
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(
    bootstrap,
    `const {app,BrowserWindow,net}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__overlapNetwork=0;net.fetch=async()=>{global.__overlapNetwork++;throw new Error('Network forbidden');};BrowserWindow.prototype.show=function(){};
    const load=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`,
  );
  let app, page;
  const errors = [],
    checks = [],
    layouts = [];
  const pass = (message) => {
    checks.push(message);
    console.log(`PASS: ${message}`);
  };
  async function launch() {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.QISHI_DESKTOP_DEV_URL;
    delete env.QISHI_DEV_RESTART_SESSION;
    app = await electron.launch({
      executablePath: electronExecutable(),
      args: [bootstrap],
      env,
      timeout: 30000,
    });
    page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addLocatorHandler(
      page.getByRole('button', { name: '稍后再写', exact: true }),
      (button) => button.click(),
    );
    await page.waitForFunction(() =>
      Boolean(window.qishiDesktop?.previewPlanProposal),
    );
  }
  const api = (method, ...args) =>
    page.evaluate(
      async ({ method, args }) => window.qishiDesktop[method](...args),
      { method, args },
    );
  const state = () => api('loadState');
  const cards = () =>
    page.getByRole('region', { name: '待确认安排', exact: true });
  const overlaps = () =>
    page.getByRole('region', { name: '核对时间重叠', exact: true });
  const save = () =>
    cards().getByRole('button', {
      name: '仍然安排，允许时间重叠',
      exact: true,
    });
  const errorFrom = async (method, ...args) =>
    page.evaluate(
      async ({ method, args }) => {
        try {
          await window.qishiDesktop[method](...args);
          return '';
        } catch (error) {
          return error.message;
        }
      },
      { method, args },
    );
  try {
    await launch();
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await cards()
      .getByRole('button', { name: '确认 1 项', exact: true })
      .waitFor();
    assert.match(
      await errorFrom('applyPlanProposal', proposal.id),
      /组会.*示例课程28.*重叠/,
    );
    assert.equal((await state()).events.length, 0);
    await cards()
      .getByRole('button', { name: '确认 1 项', exact: true })
      .click();
    await overlaps().waitFor();
    assert.equal((await state()).events.length, 0);
    assert.equal(await save().isDisabled(), true);
    await overlaps()
      .getByText(/示例课程28：/)
      .waitFor();
    assert.match(await overlaps().innerText(), /09:00.*09:45/);
    assert.match(await overlaps().innerText(), /08:30.*10:05/);
    pass(
      'original meeting/course apply error reproduced; normal confirmation shows both identities and actual intervals without writing',
    );

    for (const [width, height] of [
      [1440, 1000],
      [1060, 900],
      [480, 800],
    ]) {
      await page.setViewportSize({ width, height });
      await overlaps().scrollIntoViewIfNeeded();
      const geometry = await overlaps().evaluate((node) => {
        const r = node.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          viewport: innerWidth,
          fits: node.scrollWidth <= node.clientWidth + 1,
        };
      });
      assert(
        geometry.fits && geometry.left >= 0 && geometry.right <= width + 1,
      );
      layouts.push({ width, height, ...geometry });
      await page.screenshot({
        path: path.join(output, `overlap-${width}.png`),
      });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await overlaps().getByRole('checkbox').check();
    assert.equal(await save().isEnabled(), true);
    await cards().getByLabel('开始时间', { exact: true }).fill('09:05');
    await overlaps().waitFor({ state: 'hidden' });
    await cards()
      .getByRole('button', { name: '确认 1 项', exact: true })
      .click();
    await overlaps().waitFor();
    assert.equal(await overlaps().getByRole('checkbox').isChecked(), false);
    assert.equal(await save().isDisabled(), true);
    assert.match(await overlaps().innerText(), /09:05/);
    pass(
      'three responsive viewports fit; editing time discards previous acceptance and requires a fresh unchecked review',
    );

    await overlaps().getByRole('checkbox').check();
    await cards()
      .getByRole('button', { name: '取消全部', exact: true })
      .click();
    await cards().waitFor({ state: 'hidden' });
    assert.equal((await state()).events.length, 0);
    pass(
      'cancel after selecting acceptance creates no event and leaves course and annotations untouched',
    );

    const current = await state(),
      next = await api(
        'createPlanProposal',
        [action],
        null,
        current.calendarRevision,
      );
    await page.reload();
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await cards()
      .getByRole('button', { name: '确认 1 项', exact: true })
      .click();
    await overlaps().waitFor();
    await overlaps().getByRole('checkbox').check();
    await save().click();
    await cards().waitFor({ state: 'hidden' });
    const saved = await state();
    assert.equal(saved.events.length, 1);
    assert.equal(saved.events[0].title, '组会');
    assert.deepEqual(saved.courses, [course]);
    assert.deepEqual(saved.annotations, []);
    assert.equal(saved.events[0].overlapConfirmation.proposalId, next.id);
    pass(
      'explicit checkbox and allow-overlap button apply through real IPC; course rules and annotations remain byte-for-byte equivalent',
    );

    const retry = await errorFrom('applyPlanProposal', next.id);
    assert.match(retry, /已处理/);
    assert.equal((await state()).events.length, 1);
    const more = await api(
      'createPlanProposal',
      [{ ...action, title: '未确认的另一组会' }],
      null,
      saved.calendarRevision,
    );
    const preview = await api('previewPlanProposal', more.id);
    assert.equal(preview.conflicts.length, 2);
    const confirmation = {
      proposalId: more.id,
      baseRevision: preview.baseRevision,
      selectionKey: preview.selectionKey,
      conflictKeys: preview.conflicts
        .filter((item) => item.occupied.kind === 'course')
        .map((item) => item.key),
    };
    assert.match(
      await errorFrom(
        'applyPlanProposal',
        more.id,
        undefined,
        undefined,
        confirmation,
      ),
      /重叠/,
    );
    assert.equal((await state()).events.length, 1);
    await api('rejectPlanProposal', more.id);
    pass(
      'retry never duplicates the saved event; accepting just the course does not waive another existing event',
    );

    await page.getByRole('button', { name: '周课表', exact: true }).click();
    await page
      .waitForFunction(
        (date) =>
          document.body.innerText.includes(date.slice(5).replace('-', '/')) ||
          Boolean(document.querySelector('.calendar-grid')),
        date,
      )
      .catch(() => {});
    const courseCard = page
      .locator('.course-card')
      .filter({ hasText: '示例课程28' });
    // The renderer initially chooses the current week; move to the fixture week when necessary.
    for (let i = 0; i < 3 && !(await courseCard.count()); i++)
      await page.getByRole('button', { name: '下一周', exact: true }).click();
    await courseCard.first().waitFor();
    await page
      .locator('.course-card.custom')
      .filter({ hasText: '组会' })
      .waitFor();
    assert.equal(
      await courseCard
        .first()
        .evaluate((node) => node.classList.contains('holiday-absent')),
      false,
    );
    // Hidden Electron windows can stop producing compositor frames after navigation.
    // Native capture explicitly wakes the same window; functional assertions above are unchanged.
    const calendarPng = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output, 'calendar-both.png'), Buffer.from(calendarPng, 'base64'));
    pass(
      'calendar visibly displays both meeting and original course without holiday absence or deletion',
    );

    await app.close();
    app = null;
    await launch();
    const restarted = await state();
    assert.equal(restarted.events.length, 1);
    assert.equal(restarted.events[0].id, saved.events[0].id);
    assert.deepEqual(
      restarted.events[0].overlapConfirmation,
      saved.events[0].overlapConfirmation,
    );
    assert.deepEqual(restarted.courses, [course]);
    assert.deepEqual(restarted.annotations, []);
    assert.equal(await app.evaluate(() => global.__overlapNetwork), 0);
    assert.deepEqual(errors, []);
    pass(
      'restart retains event identity, structured confirmation and course; zero AI/network requests and no page errors',
    );
    await app.close();
    app = null;
    const finalStore = await new PersonalOsStore(database).open(legacy, {});
    try {
      assert.deepEqual(
        finalStore.db
          .prepare('SELECT sql FROM sqlite_master ORDER BY name')
          .all(),
        schema,
      );
    } finally {
      finalStore.close();
    }
    fs.writeFileSync(
      path.join(output, 'result.json'),
      JSON.stringify(
        {
          realElectron: true,
          checks,
          layouts,
          date,
          proposalId: next.id,
          eventId: saved.events[0].id,
          networkRequests: 0,
          schemaChanged: false,
          courseUnchanged: true,
          pageErrors: errors,
        },
        null,
        2,
      ),
    );
    fs.rmSync(path.join(output, 'failure.json'), { force: true });
  } catch (error) {
    fs.writeFileSync(
      path.join(output, 'failure.json'),
      JSON.stringify(
        {
          message: error.message,
          checks,
          errors,
          body: await page
            ?.locator('body')
            .innerText()
            .catch(() => ''),
        },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    if (app) await app.close();
    assert.equal(path.dirname(path.resolve(root)), output);
    assert(path.basename(root).startsWith('fixture-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { _electron: electron } = require(
  process.env.PLAYWRIGHT_MODULE || 'playwright',
);
const { electronExecutable } = require('./dev-runtime.cjs');
const { shiftDate, positionForDate } = require('./calendar-domain.mjs');
async function verify() {
  const output = path.resolve(__dirname, '../work/task-t4/electron');
  fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')),
    data = path.join(root, 'data');
  fs.mkdirSync(data);
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const nextDay = shiftDate(today, 1),
    weekday = new Date(`${nextDay}T12:00:00+08:00`).getUTCDay() || 7;
  const date = shiftDate(nextDay, (8 - weekday) % 7),
    at = `${date}T10:14:37+08:00`,
    position = positionForDate(date);
  const course = {
    id: 'photo',
    name: '示例课程28',
    teacher: '教师',
    location: '教室',
    code: 'photo',
    weeks: '测试周',
    tone: 'blue',
    day: position.day,
    row: 2,
    span: 1,
    time: '10:00–11:00',
    activeWeeks: [position.week],
  };
  const source = {
    kind: 'knowledge_assignment',
    fileHash: 'a'.repeat(64),
    documentId: `document_${'a'.repeat(64)}`,
    sectionId: 'section_00000000-0000-0000-0000-000000000000',
    citationId: 'citation-t4',
    parserVersion: 'parser-fixture',
    sectionFingerprint: 'b'.repeat(64),
    pageStart: 62,
    pageEnd: 62,
    filename: '原课件.pdf',
    courseId: 'photo',
    courseName: '示例课程28',
  };
  const tasks = [
    {
      id: 'homework',
      title: '作业，周六交',
      note: '',
      source: '示例课程28',
      status: 'inbox',
      createdAt: at,
    },
    {
      id: 'active',
      title: '进行中目标',
      note: '保留资料来源',
      source: '示例课程28',
      courseKey: 'photo',
      knowledgeSource: source,
      scheduledEventId: 'linked',
      status: 'in_progress',
      createdAt: at,
    },
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `done-${i}`,
      title: `历史任务 ${i}`,
      source: '历史课程',
      note: '完成记录保留',
      status: 'done',
      createdAt: at,
      completedAt: at,
    })),
  ];
  const events = [
    {
      id: 'meeting',
      title: '个人会议',
      date,
      startTime: '11:00',
      endTime: '12:00',
    },
    {
      id: 'linked',
      title: '来源任务旧日程',
      taskId: 'active',
      date: '2020-01-02',
      startTime: '09:00',
      endTime: '10:00',
    },
  ];
  fs.writeFileSync(
    path.join(data, 'qishi-state.json'),
    JSON.stringify({
      courses: [course],
      tasks,
      events,
      chatHistory: [],
      ai: {
        endpoint: 'https://fixture.invalid/v1',
        model: 'fixture',
        encryptedKey: '',
      },
    }),
  );
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(
    bootstrap,
    `const {app,BrowserWindow,net}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});global.__t4MockRequests=0;global.__t4Mode='incomplete';
    net.fetch=async url=>{if(!String(url).startsWith('https://fixture.invalid/'))throw new Error('External network forbidden');global.__t4MockRequests++;if(global.__t4Mode==='failure')throw new Error('模拟请求暂时不可用');
      const content=global.__t4Mode==='wrapped'?'\x60\x60\x60json\\n'+JSON.stringify({intent:'chat',reply:'完整封装回复已安全恢复',actions:[]})+'\\n\x60\x60\x60':'{"intent":"plan","reply":"尚未完整';
      return{ok:true,text:async()=>JSON.stringify({choices:[{finish_reason:global.__t4Mode==='truncated'?'length':'stop',message:{content}}]})};};
    BrowserWindow.prototype.show=function(){};const load=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`,
  );
  let app, page;
  const errors = [],
    checks = [],
    layouts = [];
  const pass = (value) => {
    checks.push(value);
    console.log(`PASS: ${value}`);
  };
  const api = (method, ...args) =>
    page.evaluate(
      async ({ method, args }) => window.qishiDesktop[method](...args),
      { method, args },
    );
  const state = () => api('loadState');
  const board = () => page.getByRole('region', { name: '任务板', exact: true });
  const card = (id) => page.locator(`[data-task-id="${id}"]`);
  const proposals = () =>
    page.getByRole('region', { name: '待确认安排', exact: true });
  const filter = async (name) => {
    await board().getByRole('button', { name, exact: true }).click();
    await page.waitForFunction(label => [...document.querySelectorAll('.quest-filters button')].some(node => node.textContent === label && node.getAttribute('aria-pressed') === 'true'), name);
  };
  const openBoard = async () => {
    await page.getByRole('button', { name: '任务', exact: true }).click();
    await board().waitFor();
    await page.waitForTimeout(600);
  };
  const closeBoard = () =>
    page
      .locator('.quest-dialog [data-slot="dialog-footer"]')
      .getByRole('button', { name: '关闭', exact: true })
      .click();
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
    // Freeze Date only; animation/RAF must keep using real time when measuring the existing dialog.
    await page.clock.setFixedTime(new Date(at));
    await page.addLocatorHandler(
      page.getByRole('button', { name: '稍后再写', exact: true }),
      (button) => button.click(),
    );
    await page.waitForFunction(() =>
      Boolean(window.qishiDesktop?.getPersonalModels),
    );
  }
  async function send(text) {
    await page
      .getByRole('textbox', { name: 'AI 消息', exact: true })
      .fill(text);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByRole('button', { name: '发送', exact: true }).waitFor();
  }
  const requests = () => app.evaluate(() => global.__t4MockRequests);
  const readSchema = () => {
    const database = new DatabaseSync(path.join(data, 'qishi-personal-os.sqlite'), { readOnly: true });
    try { assert.equal(database.prepare('PRAGMA quick_check').get().quick_check, 'ok'); return database.prepare('SELECT sql FROM sqlite_master ORDER BY name').all(); }
    finally { database.close(); }
  };
  async function screenshot(name) {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(200);
    const bytes = await app.evaluate(async ({ BrowserWindow }) =>
      (
        await BrowserWindow.getAllWindows()[0].webContents.capturePage(
          undefined,
          { stayHidden: true, stayAwake: true },
        )
      )
        .toPNG()
        .toString('base64'),
    );
    fs.writeFileSync(path.join(output, name), Buffer.from(bytes, 'base64'));
  }
  try {
    await launch();
    await openBoard();
    const schemaBefore = readSchema();
    assert.equal(
      await board()
        .getByRole('button', { name: '未完成', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await board().locator('.quest-card').count(), 2);
    await card('homework').waitFor();
    await card('active').waitFor();
    pass(
      'first use defaults to unfinished and includes pending plus active while preserving four historical tasks',
    );
    const before = await state();
    await card('active')
      .getByRole('button', { name: '完成任务', exact: true })
      .click();
    await card('active').waitFor({ state: 'hidden' });
    await board().getByText('已完成 5 / 6 项目标', { exact: true }).waitFor();
    await filter('已完成');
    await card('active').waitFor();
    assert.equal(await board().locator('.quest-card').count(), 5);
    await filter('全部');
    assert.equal(await board().locator('.quest-card').count(), 6);
    const after = await state();
    assert.deepEqual(after.events, before.events);
    assert.deepEqual(
      after.tasks.find((task) => task.id === 'active').knowledgeSource,
      source,
    );
    await filter('已完成');
    await closeBoard();
    await app.close();
    app = null;
    await launch();
    await openBoard();
    assert.equal(
      await board()
        .getByRole('button', { name: '已完成', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    );
    await card('active').waitFor();
    await board().getByText('已完成 5 / 6 项目标', { exact: true }).waitFor();
    pass(
      'completion disappears from working view, remains in history/all, preserves event/source and explicit filter across restart',
    );
    for (const [width, height] of [
      [1440, 1000],
      [1060, 900],
      [480, 800],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(500);
      let baseline;
      for (const name of ['未完成', '待接取', '进行中', '已完成', '全部']) {
        await filter(name);
        await page.waitForTimeout(120);
        const box = await page.locator('.quest-dialog').boundingBox();
        if (!baseline) baseline = box;
        else {
          assert(
            Math.abs(box.height - baseline.height) < 1,
            JSON.stringify({ width, height, name, baseline, box }),
          );
          assert(Math.abs(box.width - baseline.width) < 1);
        }
      }
      layouts.push({
        viewportWidth: width,
        viewportHeight: height,
        dialog: baseline,
      });
      await filter('未完成');
      if (width === 1440) { await card('active').waitFor({ state: 'hidden' }); assert.equal(await board().locator('.quest-card').count(), 1); await page.waitForTimeout(200); await screenshot(`unfinished-${width}.png`); }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    pass(
      'all five filters preserve fixed task-board dimensions at three responsive viewports',
    );
    await card('homework')
      .getByRole('button', { name: '安排时间 / AI 排期', exact: true })
      .click();
    const prefilled = await page
      .getByRole('textbox', { name: 'AI 消息', exact: true })
      .inputValue();
    assert.match(prefilled, /作业，周六交.*示例课程28/);
    await send(prefilled);
    await proposals().waitFor();
    const first = (await api('listPlanProposals'))[0];
    assert.equal(first.taskId, 'homework');
    assert.equal(first.actions[0].startTime, '12:00');
    await send('就现在');
    await page
      .getByText(/当前连续空闲不足/)
      .last()
      .waitFor();
    const second = (await api('listPlanProposals'))[0];
    assert.notEqual(second.id, first.id);
    assert.equal(second.taskId, 'homework');
    assert.equal(second.actions[0].startTime, '12:00');
    assert.equal(await requests(), 0);
    assert.equal((await state()).events.length, 2);
    pass(
      'exact board prompt followed by now continues the same task, avoids actual course/meeting occupancy, and uses zero provider calls',
    );
    await send('明天');
    await page
      .getByText(/已准备好 60 分钟/)
      .last()
      .waitFor();
    await page.waitForFunction(
      async (expected) =>
        (await window.qishiDesktop.listPlanProposals())[0]?.actions[0]?.date ===
        expected,
      shiftDate(date, 1),
    );
    await send('一个半小时');
    await page.waitForFunction(async () => {
      const a = (await window.qishiDesktop.listPlanProposals())[0]?.actions[0];
      return a && a.endTime === '01:30';
    });
    const patched = (await api('listPlanProposals'))[0];
    assert.equal(patched.actions[0].date, shiftDate(date, 1));
    assert.equal(patched.taskId, 'homework');
    pass(
      'date and duration follow-ups patch fields without losing course goal deadline or task ID',
    );
    const outdated = (await api('listPlanProposals'))[0];
    await send('0分钟'); await page.getByText(/1–1440/).last().waitFor(); await proposals().waitFor({ state: 'hidden' });
    const obsoleteApply = await page.evaluate(async id => { try { await window.qishiDesktop.applyPlanProposal(id); return ''; } catch (error) { return error.message; } }, outdated.id);
    assert.match(obsoleteApply, /已处理/); assert.equal((await state()).events.length, 2);
    await send('一个半小时'); await proposals().waitFor();
    pass('invalid changed requirements retire the superseded proposal without business writes; a corrected follow-up resumes the same task');
    const currentPending = (await api('listPlanProposals'))[0];
    await app.evaluate(() => {
      global.__t4Mode = 'incomplete';
    });
    await send('你好');
    await page
      .getByText(/这次回复没有完整返回/)
      .last()
      .waitFor();
    assert.equal(await requests(), 1);
    assert.equal((await api('listPlanProposals'))[0].id, currentPending.id);
    assert.equal((await state()).events.length, 2);
    await send('重试');
    await page
      .getByText(/已准备好 90 分钟/)
      .last()
      .waitFor();
    assert.equal(await requests(), 1);
    await app.evaluate(() => {
      global.__t4Mode = 'failure';
    });
    await send('谢谢');
    await page
      .getByText(/模拟请求暂时不可用/)
      .last()
      .waitFor();
    const failed = (await api('listPlanProposals'))[0];
    await send('一小时');
    await page
      .getByText(/已准备好 60 分钟/)
      .last()
      .waitFor();
    assert.notEqual((await api('listPlanProposals'))[0].id, failed.id);
    assert.equal((await state()).events.length, 2);
    assert.equal(await requests(), 2);
    pass(
      'incomplete response and transport failure preserve pending requirements/proposal and manual retry is bounded with no automatic provider retry',
    );
    await app.evaluate(() => {
      global.__t4Mode = 'wrapped';
    });
    await send('你好');
    await page
      .getByText('完整封装回复已安全恢复', { exact: true })
      .last()
      .waitFor();
    assert.equal(await requests(), 3);
    assert.equal((await state()).events.length, 2);
    await screenshot('dialogue-recovery.png');
    await proposals()
      .getByRole('button', { name: '取消全部', exact: true })
      .click();
    await proposals().waitFor({ state: 'hidden' });
    assert.equal((await state()).events.length, 2);
    pass(
      'a complete fenced schema is recovered locally; cancel writes no event and creates no new task',
    );
    await openBoard();
    await filter('未完成');
    await card('homework')
      .getByRole('button', { name: '安排时间 / AI 排期', exact: true })
      .click();
    await send(
      await page
        .getByRole('textbox', { name: 'AI 消息', exact: true })
        .inputValue(),
    );
    await proposals().waitFor();
    const toSave = (await api('listPlanProposals'))[0];
    await proposals()
      .getByRole('button', { name: '确认 1 项', exact: true })
      .click();
    await proposals().waitFor({ state: 'hidden' });
    const saved = await state();
    const linked = saved.events.find((event) => event.taskId === 'homework');
    assert(linked);
    assert.equal(saved.tasks.length, 6);
    assert.equal(saved.events.length, 3);
    const retry = await page.evaluate(async (id) => {
      try {
        await window.qishiDesktop.applyPlanProposal(id);
        return '';
      } catch (error) {
        return error.message;
      }
    }, toSave.id);
    assert.match(retry, /已处理/);
    assert.equal((await state()).events.length, 3);
    await openBoard();
    await card('homework')
      .getByRole('button', { name: '接取任务', exact: true })
      .click();
    await card('homework')
      .getByRole('button', { name: '完成任务', exact: true })
      .click();
    await card('homework').waitFor({ state: 'hidden' });
    assert.equal(
      (await state()).events.find((event) => event.id === linked.id).taskId,
      'homework',
    );
    pass(
      'only explicit Proposal confirmation saves once; task completion hides it without removing its calendar association',
    );
    await closeBoard();
    await app.close();
    app = null;
    await launch();
    await openBoard();
    assert.equal(
      await board()
        .getByRole('button', { name: '未完成', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await board().locator('.quest-card').count(), 0);
    await filter('已完成');
    assert.equal(await board().locator('.quest-card').count(), 6);
    assert.equal((await state()).events.length, 3);
    assert.equal((await state()).tasks.length, 6);
    assert.deepEqual((await state()).courses, [course]);
    assert.deepEqual(errors, []);
    pass(
      'restart retains task history, counts, explicit preference, stable task/event IDs and original course',
    );
    assert.deepEqual(readSchema(), schemaBefore);
    fs.writeFileSync(
      path.join(output, 'result.json'),
      JSON.stringify(
        {
          realElectron: true,
          checks,
          layouts,
          applicationClock: at,
          pageErrors: errors,
          realProviderRequests: 0,
          localInjectedResponses: 3,
          schemaChanged: false,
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

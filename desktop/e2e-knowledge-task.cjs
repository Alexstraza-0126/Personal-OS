/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { _electron: electron } = require(
  process.env.PLAYWRIGHT_MODULE || 'playwright',
);
const { electronExecutable } = require('./dev-runtime.cjs');
const { pdfFixture } = require('./knowledge-parser-fixtures.cjs');

async function verify() {
  const real = false,
    output = path.resolve(
      __dirname,
      real ? '../work/task-t2/electron-real' : '../work/task-t2/electron',
    );
  fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')),
    data = path.join(root, 'user-data');
  fs.mkdirSync(data);
  const courseName = real ? '星光场与磁性材料' : '星光场与磁性物理',
    source = path.join(root, courseName),
    filename = real ? '示例章节乙.pdf' : '磁畴课件.pdf',
    original = path.join(source, filename);
  if (!real) {
    fs.mkdirSync(source);
    fs.writeFileSync(
      original,
      pdfFixture([
        'Chapter 1 Homework',
        '1. Explain domains',
        'Chapter 2 Homework',
        '1. Compare materials',
      ]),
    );
  }
  const digest = (file) =>
    createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const snapshot = (directory) =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const target = path.join(directory, entry.name);
      return entry.isSymbolicLink()
        ? []
        : entry.isDirectory()
          ? snapshot(target)
          : [
              {
                path: target,
                hash: digest(target),
                mtime: fs.statSync(target).mtimeMs,
              },
            ];
    });
  const before = snapshot(source),
    hash = digest(original),
    documentId = `document_${hash}`;
  const legacy = {
    id: 'legacy',
    title: '原有独立任务',
    note: '保留旧记录',
    source: '个人任务',
    status: 'inbox',
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(data, 'qishi-state.json'),
    JSON.stringify({
      tasks: [legacy],
      events: [],
      courses: [
        {
          id: 'magnetism',
          name: courseName,
          code: 'EM101',
          teacher: '',
          day: 1,
          row: 1,
          span: 1,
          time: '08:30–10:05',
          activeWeeks: [1],
          location: '',
          weeks: '第1周',
          tone: 'blue',
        },
      ],
    }),
  );
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(
    bootstrap,
    `const {app,BrowserWindow,dialog,net,shell}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__taskKnowledgeNetwork=0;net.fetch=async()=>{global.__taskKnowledgeNetwork++;throw new Error('Network forbidden');};global.__taskKnowledgeOpened=[];
    const actualOpen=shell.openPath.bind(shell);shell.openPath=async target=>{const result=${real && process.env.KNOWLEDGE_TASK_REAL_OPEN === '1' ? 'await actualOpen(target)' : "''"};global.__taskKnowledgeOpened.push({path:target,result});return result;};
    BrowserWindow.prototype.show=function(){};const load=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(source)}]});require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`,
  );
  let app, page;
  const errors = [],
    checks = [];
  const pass = (check) => {
    checks.push(check);
    console.log(`PASS: ${check}`);
  };
  const launch = async () => {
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
    page.setDefaultTimeout(real ? 180000 : 30000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addLocatorHandler(
      page.getByRole('button', { name: '稍后再写', exact: true }),
      async (button) => button.click(),
    );
    await page.waitForFunction(() =>
      Boolean(window.qishiDesktop?.assignmentTasks),
    );
  };
  const state = () => page.evaluate(() => window.qishiDesktop.loadState());
  const api = (method, ...args) =>
    page.evaluate(
      ({ method, args }) => window.qishiDesktop.knowledge[method](...args),
      { method, args },
    );
  const openLibrary = async (name) => {
    await page
      .getByRole('button', { name: '资料库', exact: true })
      .first()
      .click();
    await page.getByLabel('搜索文件', { exact: true }).fill(name);
    await page
      .locator('.knowledge-explorer-table tbody tr')
      .filter({ hasText: name })
      .getByRole('button', { name: /详情/ })
      .click();
    await page.getByRole('region', { name: '文件详情', exact: true }).waitFor();
  };
  const row = (id) => page.locator(`[data-section-id="${id}"]`);
  const board = () => page.getByRole('region', { name: '任务板', exact: true });
  const card = (id) => page.locator(`.quest-card[data-task-id="${id}"]`);
  const closeBoard = () =>
    page
      .locator('.quest-dialog [data-slot="dialog-footer"]')
      .getByRole('button', { name: '关闭', exact: true })
      .click();
  const composer = () =>
    page.getByRole('form', { name: '确认作业任务', exact: true });
  const sourceDetails = (id) => card(id).locator('.task-knowledge-source');
  const showSource = async (id) => {
    const details = sourceDetails(id);
    if (!(await details.evaluate((node) => node.open)))
      await details.locator('summary').click();
    else
      await details
        .getByRole('button', { name: '重新核验来源', exact: true })
        .click();
    return details;
  };
  const tomorrowWindow = '帮我安排明天磁性材料课件作业60分钟，09:00-12:00';
  const send = async (message = tomorrowWindow) => {
    await page
      .getByRole('textbox', { name: 'AI 消息', exact: true })
      .fill(message);
    await page.getByRole('button', { name: '发送', exact: true }).click();
  };
  const proposals = () =>
    page.getByRole('region', { name: '待确认安排', exact: true });
  const business = async () => {
    const current = await state();
    return { tasks: current.tasks, events: current.events, courses: current.courses, calendarRevision: current.calendarRevision };
  };
  try {
    await launch();
    await page
      .getByRole('button', { name: '资料库', exact: true })
      .first()
      .click();
    await page
      .getByRole('button', { name: '添加资料文件夹', exact: true })
      .click();
    await page
      .locator('.knowledge-notice')
      .filter({ hasText: '扫描完成' })
      .waitFor();
    await page.getByLabel('搜索文件', { exact: true }).fill(filename);
    await page
      .locator('.knowledge-explorer-table tbody tr')
      .filter({ hasText: filename })
      .locator('.knowledge-assignment-badge')
      .waitFor();
    const sections = await api('getAssignmentSections', documentId),
      section = sections.find(
        (section) => section.sectionType === 'assignment',
      );
    assert(section);
    if (real) assert.equal(section.pageStart, 62);
    assert.equal((await state()).tasks.length, 1);
    assert.equal((await state()).events.length, 0);
    pass('folder scan/recognition create no tasks or events');
    await openLibrary(filename);
    await row(section.id)
      .getByRole('button', { name: '确认', exact: true })
      .click();
    const citedPage = await api('getPageText', hash, section.pageStart);
    assert(typeof citedPage === 'string' && /作业|课后|习题|homework|assignment/i.test(citedPage.normalize('NFKC').replace(/\s+/g, '')), 'Assignment marker missing from cited page');
    await row(section.id).getByRole('button', { name: '查看作业', exact: true }).click();
    await page.locator('.knowledge-notice').filter({ hasText: '已打开原文件' }).waitFor();
    const initialOpen = (await app.evaluate(() => global.__taskKnowledgeOpened)).at(-1);
    assert.equal(initialOpen.path, original);
    assert.equal(initialOpen.result, '');
    pass('assignment page text checked and original opened before task confirmation');
    await row(section.id)
      .getByRole('button', { name: '添加到任务板', exact: true })
      .waitFor();
    await row(section.id)
      .getByRole('button', { name: '添加到任务板', exact: true })
      .click();
    await composer().waitFor();
    assert(
      (
        await composer()
          .getByRole('textbox', { name: '作业任务标题', exact: true })
          .inputValue()
      ).includes(filename),
    );
    assert.equal(
      await composer().getByLabel('作业截止日期', { exact: true }).inputValue(),
      '',
    );
    await composer()
      .getByRole('button', { name: '取消添加', exact: true })
      .click();
    await composer().waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks.length, 1);
    pass('editable confirmation cancel leaves task store unchanged');
    await row(section.id)
      .getByRole('button', { name: '添加到任务板', exact: true })
      .click();
    await composer()
      .getByRole('textbox', { name: '作业任务标题', exact: true })
      .fill('磁性材料课件作业');
    const description = await composer()
      .getByRole('textbox', { name: '作业任务描述', exact: true })
      .inputValue();
    await composer()
      .getByRole('textbox', { name: '作业任务描述', exact: true })
      .fill(`${description}\n先核对老师要求。`);
    const due = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    await composer().getByLabel('作业截止日期', { exact: true }).fill(due);
    await composer()
      .getByRole('button', { name: '确认添加任务', exact: true })
      .click();
    await row(section.id)
      .getByText('已添加到任务板，尚未创建日程。', { exact: true })
      .waitFor();
    let task = (await state()).tasks.find(
      (task) => task.knowledgeSource?.sectionId === section.id,
    );
    assert(task);
    assert.equal(task.status, 'inbox');
    assert.equal(task.courseKey, 'EM101');
    assert.equal(task.knowledgeSource.courseId, 'magnetism');
    assert.equal(task.knowledgeSource.fileHash, hash);
    assert.equal(task.knowledgeSource.pageStart, section.pageStart);
    assert.equal(task.knowledgeSource.pageEnd, section.pageEnd);
    assert(task.knowledgeSource.citationId);
    assert.equal((await state()).events.length, 0);
    pass(
      'confirmed task has edited fields course hash page range and Citation',
    );
    // A source jump must reveal its task even when the remembered filter excludes it.
    await page.getByRole('button', { name: '任务', exact: true }).click();
    await board().getByRole('button', { name: '已完成', exact: true }).click();
    await closeBoard();
    await openLibrary(filename);
    await row(section.id)
      .getByRole('button', { name: '添加到任务板', exact: true })
      .click();
    await composer()
      .getByRole('button', { name: /查看已有任务/ })
      .click();
    await board().waitFor();
    assert.equal(
      await board().getByRole('button', { name: '全部', exact: true }).getAttribute('aria-pressed'),
      'true',
    );
    await card(task.id)
      .getByRole('heading', { name: '磁性材料课件作业', exact: true })
      .waitFor();
    pass('source jump reveals the existing task despite an incompatible remembered filter');
    await card(task.id)
      .getByRole('button', { name: '接取任务', exact: true })
      .click();
    await card(task.id).getByText('进行中', { exact: true }).waitFor();
    await card(task.id)
      .getByRole('button', { name: '编辑任务', exact: true })
      .click();
    await page
      .getByRole('textbox', { name: '任务描述', exact: true })
      .fill('我编辑过描述；来源关系应保留。');
    await page.getByRole('button', { name: '保存任务', exact: true }).click();
    await page.getByText('任务已更新。', { exact: true }).waitFor();
    assert.equal(
      (await state()).tasks.find((item) => item.id === task.id).knowledgeSource
        .sectionId,
      section.id,
    );
    pass('task board accepts and edits existing assignment task');
    await card(task.id)
      .getByRole('button', { name: '安排时间 / AI 排期', exact: true })
      .click();
    const beforeScheduling = await business();
    await send('帮我安排明天磁性材料课件作业180分钟，09:00-10:00');
    await page.getByText(/没有未来空闲窗口|没有足够长的连续窗口/).last().waitFor();
    assert.deepEqual(await business(), beforeScheduling);
    assert.equal(await proposals().count(), 0);
    pass('failed planning preserves complete task and creates no event/proposal');
    await send();
    await proposals().waitFor();
    assert.equal((await state()).events.length, 0);
    await proposals()
      .getByRole('button', { name: '取消全部', exact: true })
      .click();
    await proposals().waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks.length, 2);
    assert.equal((await state()).events.length, 0);
    assert.deepEqual(await business(), beforeScheduling);
    assert.equal((await page.evaluate(() => window.qishiDesktop.listPlanProposals())).length, 0);
    pass('planning cancellation preserves assignment task');
    await send();
    await proposals().waitFor();
    await proposals()
      .getByRole('button', { name: '确认 1 项', exact: true })
      .click();
    await proposals().waitFor({ state: 'hidden' });
    const event = (await state()).events[0];
    assert.equal(event.taskId, task.id);
    assert.equal((await state()).tasks.length, 2);
    pass('existing Planner Proposal confirmation links stable Task ID');
    const afterScheduling = await business();
    await send('帮我安排明天磁性材料课件作业60分钟，13:00-15:00');
    await page.getByText(/已有日程/).last().waitFor();
    assert.deepEqual(await business(), afterScheduling);
    assert.equal(await proposals().count(), 0);
    pass('repeat scheduling preserves one task and one linked event');
    await page.getByRole('button', { name: '任务', exact: true }).click();
    await card(task.id)
      .getByRole('button', { name: /查看关联日程/ })
      .waitFor();
    await card(task.id).getByRole('button', { name: /查看关联日程/ }).click();
    await page.getByRole('button', { name: '完成这项日程', exact: true }).click();
    await page.getByRole('button', { name: '已完成 · 点击撤销', exact: true }).waitFor();
    assert.equal((await state()).tasks.find(item => item.id === task.id).status, 'in_progress');
    await page.getByRole('button', { name: '已完成 · 点击撤销', exact: true }).click();
    await page.getByRole('button', { name: '完成这项日程', exact: true }).waitFor();
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('button', { name: '任务', exact: true }).click();
    pass('calendar completion and undo keep task in progress');
    let details = await showSource(task.id);
    await details.locator('.task-source-current').waitFor();
    assert((await details.textContent()).includes(original));
    await details
      .getByRole('button', { name: '打开作业来源', exact: true })
      .click();
    await details.getByText(/已打开原文件/).waitFor();
    const opened = await app.evaluate(() => global.__taskKnowledgeOpened);
    assert.equal(opened.at(-1).path, original);
    assert.equal(opened.at(-1).result, '');
    pass('source metadata validates and opens original file');
    await card(task.id)
      .getByRole('button', { name: '完成任务：磁性材料课件作业', exact: true })
      .click();
    await card(task.id).getByText('已完成', { exact: true }).waitFor();
    const completedAt = (await state()).tasks.find(item => item.id === task.id).completedAt;
    assert(Number.isFinite(Date.parse(completedAt)));
    assert.equal((await state()).events[0].completed ?? false, false);
    assert.equal(digest(original), hash);
    pass('task completion retains record and leaves original/event untouched');
    await page.setViewportSize({ width: 1060, height: 900 });
    await card(task.id).evaluate((node) =>
      node.scrollIntoView({ block: 'start' }),
    );
    const image = await app.evaluate(async ({ BrowserWindow }) =>
      (
        await BrowserWindow.getAllWindows()[0].webContents.capturePage(
          undefined,
          { stayHidden: true, stayAwake: true },
        )
      )
        .toPNG()
        .toString('base64'),
    );
    fs.writeFileSync(
      path.join(output, 'assignment-task-source.png'),
      Buffer.from(image, 'base64'),
    );
    await closeBoard();
    await openLibrary(filename);
    await row(section.id)
      .getByRole('button', { name: '添加到任务板', exact: true })
      .click();
    await composer()
      .getByRole('button', { name: /查看已有任务/ })
      .waitFor();
    assert.equal(
      await composer()
        .getByRole('button', { name: '确认添加任务', exact: true })
        .isDisabled(),
      true,
    );
    await composer()
      .getByRole('button', { name: '取消添加', exact: true })
      .click();
    assert.equal((await state()).tasks.length, 2);
    pass('duplicate region shows existing completed task');
    await row(section.id)
      .getByRole('button', { name: '添加到任务板', exact: true })
      .click();
    await composer()
      .getByRole('checkbox', { name: '仍要另建一项独立任务', exact: true })
      .check();
    await composer()
      .getByRole('button', { name: '确认添加任务', exact: true })
      .click();
    await row(section.id)
      .getByText('已添加到任务板，尚未创建日程。', { exact: true })
      .waitFor();
    assert.equal((await state()).tasks.length, 3);
    pass('explicit independent duplicate is allowed');
    if (!real) {
      const second = sections.find(
        (item) => item.id !== section.id && item.sectionType === 'assignment',
      );
      assert(second);
      await row(second.id)
        .getByRole('button', { name: '确认', exact: true })
        .click();
      await row(second.id)
        .getByRole('button', { name: '添加到任务板', exact: true })
        .click();
      await composer()
        .getByRole('button', { name: '确认添加任务', exact: true })
        .click();
      await row(second.id)
        .getByText('已添加到任务板，尚未创建日程。', { exact: true })
        .waitFor();
      assert.equal((await state()).tasks.length, 4);
      pass('second region of same PDF creates separate task');
    }
    if (!real) {
      const moved = path.join(source, '移动后的课件.pdf');
      fs.renameSync(original, moved);
      const folder = (await api('listFolders'))[0];
      await api('scanFolder', folder.id);
      await page.getByRole('button', { name: '任务', exact: true }).click();
      details = await showSource(task.id);
      await details.locator('.task-source-current').waitFor();
      assert((await details.textContent()).includes(moved));
      await details
        .getByRole('button', { name: '打开作业来源', exact: true })
        .click();
      await details.getByText(/已打开原文件/).waitFor();
      assert.equal(
        (await app.evaluate(() => global.__taskKnowledgeOpened)).at(-1).path,
        moved,
      );
      assert.equal(digest(moved), hash);
      pass('moved file resolves and opens at new path');
      const movedBytes = fs.readFileSync(moved);
      fs.unlinkSync(moved);
      await api('scanFolder', folder.id);
      await details.getByRole('button', { name: '重新核验来源', exact: true }).click();
      await details.getByRole('alert').filter({ hasText: '来源不可用' }).waitFor();
      assert.equal(await details.locator('.task-source-current').count(), 0);
      assert.equal(await details.getByRole('button', { name: '打开作业来源', exact: true }).isDisabled(), true);
      assert.equal((await state()).tasks.length, 4);
      fs.writeFileSync(moved, movedBytes);
      await api('scanFolder', folder.id);
      await details.getByRole('button', { name: '重新核验来源', exact: true }).click();
      await details.locator('.task-source-current').waitFor();
      pass('deleted fixture source blocks stale location; restoring same hash restores source');
      await api('reviewAssignmentSection', section.id, 'rejected');
      await details
        .getByRole('button', { name: '重新核验来源', exact: true })
        .click();
      await details
        .getByRole('alert')
        .filter({ hasText: '来源不可用' })
        .waitFor();
      assert.equal(await details.locator('.task-source-current').count(), 0);
      assert.equal(
        await details
          .getByRole('button', { name: '打开作业来源', exact: true })
          .isDisabled(),
        true,
      );
      pass('rejected section blocks stale source/page use');
      await api('reviewAssignmentSection', section.id, 'confirmed');
      fs.appendFileSync(moved, '\n% fixture edit\n');
      await details
        .getByRole('button', { name: '重新核验来源', exact: true })
        .click();
      await details
        .getByRole('alert')
        .filter({ hasText: '来源不可用' })
        .waitFor();
      assert.equal(await details.locator('.task-source-current').count(), 0);
      await api('scanFolder', folder.id);
      assert.equal((await state()).tasks.length, 4);
      pass('changed original invalidates source while tasks remain');
    }
    const expected = (await state()).tasks.length;
    assert.deepEqual(
      (await state()).tasks.find((item) => item.id === 'legacy'),
      legacy,
    );
    assert.equal(await app.evaluate(() => global.__taskKnowledgeNetwork), 0);
    await app.close();
    app = null;
    await launch();
    await page.getByRole('button', { name: '任务', exact: true }).click();
    await card(task.id).getByText('已完成', { exact: true }).waitFor();
    task = (await state()).tasks.find((item) => item.id === task.id);
    assert(task.knowledgeSource.citationId);
    assert.equal(
      (await state()).events.find((item) => item.id === event.id).taskId,
      task.id,
    );
    assert.equal((await state()).tasks.length, expected);
    assert.equal(task.completedAt, completedAt);
    details = await showSource(task.id);
    if (real) {
      await details.locator('.task-source-current').waitFor();
      assert((await details.textContent()).includes(original));
    } else {
      await details.getByRole('alert').filter({ hasText: '来源不可用' }).waitFor();
      assert.equal(await details.locator('.task-source-current').count(), 0);
    }
    assert.equal((await state()).events.length, 1);
    assert.equal((await state()).events[0].completed, false);
    assert.equal(await app.evaluate(() => global.__taskKnowledgeNetwork), 0);
    pass('restart retains completion provenance and calendar association');
    assert.deepEqual(errors, []);
    await app.close();
    app = null;
    const databaseChecks = {};
    for (const name of ['qishi-personal-os.sqlite', 'qishi-knowledge.sqlite']) {
      const db = new DatabaseSync(path.join(data, name), { readOnly: true });
      try {
        assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        databaseChecks[name] = { quickCheck: 'ok', foreignKeyViolations: 0 };
        if (name === 'qishi-personal-os.sqlite') {
          assert.equal(db.prepare('SELECT task_id FROM calendar_blocks WHERE id=?').get(event.id).task_id, task.id);
          assert.deepEqual(db.prepare('SELECT status,COUNT(*) AS n FROM plan_proposals GROUP BY status ORDER BY status').all().map(row => ({ ...row })), [{ status: 'applied', n: 1 }, { status: 'rejected', n: 1 }]);
        }
      } finally { db.close(); }
    }
    pass('reopened SQLite passes integrity/FK checks with one applied and one rejected proposal');
    if (real) assert.deepEqual(snapshot(source), before);
    const names = (directory) =>
      fs
        .readdirSync(directory, { withFileTypes: true })
        .flatMap((entry) =>
          entry.isDirectory()
            ? names(path.join(directory, entry.name))
            : [entry.name],
        );
    assert(!names(data).some((name) => /\.(pdf|docx|pptx)$/i.test(name)));
    fs.writeFileSync(
      path.join(output, 'result.json'),
      JSON.stringify(
        {
          real,
          realElectron: true,
          checks,
          source: original,
          pageStart: section.pageStart,
          pageEnd: section.pageEnd,
          taskCount: expected,
          pageErrors: errors,
          networkRequests: 0,
          noCopies: true,
          originalsUnchanged: real,
          realOsOpen: real && process.env.KNOWLEDGE_TASK_REAL_OPEN === '1',
          completedAt,
          databaseChecks,
        },
        null,
        2,
      ),
    );
    fs.rmSync(path.join(output, 'failure.json'), { force: true });
    console.log('PASS: complete Knowledge → Task → Proposal → Calendar loop');
  } catch (error) {
    fs.writeFileSync(
      path.join(output, 'failure.json'),
      JSON.stringify(
        {
          message: error.message,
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

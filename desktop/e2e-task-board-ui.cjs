/* oxlint-disable typescript/no-require-imports */
// Production renderer/preload/main, isolated SQLite and source fixture, no AI requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { _electron: electron } = require(
  process.env.PLAYWRIGHT_MODULE || 'playwright',
);
const { electronExecutable } = require('./dev-runtime.cjs');

async function verify() {
  const output = path.resolve(__dirname, '../work/task-t3/electron');
  fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')),
    data = path.join(root, 'data');
  fs.mkdirSync(data);
  const runtime = path.resolve(__dirname, '../desktop-dist');
  const { KnowledgeManager } = require(
    path.join(runtime, 'knowledge-core.cjs'),
  );
  const course = {
    id: 'magnetism',
    name: '磁性材料',
    code: 'EM101',
    day: 1,
    row: 1,
    span: 1,
    time: '08:30–10:05',
    activeWeeks: [1],
    location: '',
    weeks: '第1周',
    teacher: '',
    tone: 'blue',
  };
  const source = path.join(root, '磁性材料');
  fs.mkdirSync(source);
  const original = path.join(source, '课件.txt'),
    bytes = Buffer.from('Homework\n1. Explain magnetic domains');
  fs.writeFileSync(original, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const manager = new KnowledgeManager(
    path.join(data, 'qishi-knowledge.sqlite'),
    {
      parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs'),
      getCourses: async () => [course],
    },
  );
  let knowledgeSource;
  try {
    const folder = await manager.addFolder(source);
    await manager.scanFolder(folder.id, { recognize: true });
    await manager.whenIdle();
    const section = manager.getAssignmentSections(`document_${digest}`)[0];
    assert(section);
    await manager.reviewAssignmentSection(section.id, 'confirmed');
    knowledgeSource = await manager.prepareAssignmentTask(section.id);
  } finally {
    await manager.close();
  }
  const createdAt = new Date().toISOString();
  const tasks = Array.from({ length: 30 }, (_, index) => ({
    id: `task-${index}`,
    title: `任务 ${index}${index === 18 ? ' · 长标题'.repeat(35) : ''}`,
    note:
      index === 29
        ? '长描述，完整保留。'.repeat(1000)
        : '当前任务的说明和原有内容。'.repeat(4),
    source: '磁性材料',
    courseKey: 'EM101',
    project: '验收项目',
    priority: 'high',
    status: index % 5 === 0 ? 'in_progress' : 'inbox',
    createdAt,
  }));
  tasks[15].knowledgeSource = knowledgeSource;
  const event = {
    id: 'linked-event',
    taskId: 'task-15',
    title: '已有任务时间安排',
    date: '2030-01-02',
    startTime: '09:00',
    endTime: '10:00',
    completed: false,
  };
  fs.writeFileSync(
    path.join(data, 'qishi-state.json'),
    JSON.stringify({ tasks, events: [event], courses: [course] }),
  );
  const bootstrapFor = (directory) => {
    const file = path.join(directory, 'bootstrap.cjs');
    fs.writeFileSync(
      file,
      `const {app,BrowserWindow,net,ipcMain}=require('electron');app.setPath('userData',${JSON.stringify(directory)});app.setPath('sessionData',${JSON.stringify(directory)});
      global.__uiNetwork=0;net.fetch=async()=>{global.__uiNetwork++;throw new Error('No AI requests');};global.__uiFailSave=false;
      const handle=ipcMain.handle.bind(ipcMain);ipcMain.handle=(name,listener)=>handle(name,async(...args)=>{if(name==='qishi:state:save'&&global.__uiFailSave&&args[1]?.tasks?.some(task=>task.title==='模拟保存失败')){global.__uiFailSave=false;throw new Error('T.3 模拟写入失败');}return listener(...args);});
      BrowserWindow.prototype.show=function(){};const load=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`,
    );
    return file;
  };
  let app, page;
  const errors = [],
    checks = [],
    sizes = [],
    emptySizes = [],
    scrolls = [];
  const pass = (text) => {
    checks.push(text);
    console.log(`PASS: ${text}`);
  };
  const launch = async (directory = data) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.QISHI_DESKTOP_DEV_URL;
    delete env.QISHI_DEV_RESTART_SESSION;
    app = await electron.launch({
      executablePath: electronExecutable(),
      args: [bootstrapFor(directory)],
      env,
      timeout: 30000,
    });
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addLocatorHandler(
      page.getByRole('button', { name: '稍后再写', exact: true }),
      (button) => button.click(),
    );
    await page.waitForFunction(() => Boolean(window.qishiDesktop));
    await page.getByRole('button', { name: '任务', exact: true }).click();
    await page.getByRole('region', { name: '任务板', exact: true }).waitFor();
    await page.waitForTimeout(500);
  };
  const state = () => page.evaluate(() => window.qishiDesktop.loadState());
  const board = () => page.getByRole('region', { name: '任务板', exact: true });
  const card = (id) => page.locator(`.quest-card[data-task-id="${id}"]`);
  const filter = async (name) => {
    await board().getByRole('button', { name, exact: true }).click();
    await page.waitForTimeout(50);
  };
  const metrics = (id) =>
    page.locator('.quest-dialog').evaluate((dialog, id) => {
      // Hidden Electron windows can pause the entry animation; measure its final layout.
      for (const animation of dialog.getAnimations()) animation.finish();
      const rect = (node) => {
        const r = node.getBoundingClientRect();
        return {
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          bottom: r.bottom,
        };
      };
      const scroller =
        dialog.querySelector('.quest-scroll') ||
        dialog.querySelector('.quest-board');
      const task = id ? dialog.querySelector(`[data-task-id="${id}"]`) : null;
      return {
        dialog: rect(dialog),
        header: rect(dialog.querySelector('[data-slot="dialog-header"]')),
        footer: rect(dialog.querySelector('[data-slot="dialog-footer"]')),
        scrollTop: scroller.scrollTop,
        scroll: rect(scroller),
        pageScroll: document.scrollingElement.scrollTop,
        card: task ? rect(task) : null,
        next: task?.nextElementSibling ? rect(task.nextElementSibling) : null,
      };
    }, id);
  const sameBox = (a, b) => {
    for (const key of ['x', 'y', 'width', 'height'])
      assert(Math.abs(a[key] - b[key]) < 2, `${key}: ${a[key]} vs ${b[key]}`);
  };
  const noOverlap = async () => {
    const boxes = await page.locator('.quest-card').evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect();
        return {
          top: r.top,
          bottom: r.bottom,
          children: [...node.children].map((child) => {
            const c = child.getBoundingClientRect();
            return { top: c.top, bottom: c.bottom };
          }),
        };
      }),
    );
    for (let index = 0; index < boxes.length; index++) {
      const box = boxes[index];
      assert(
        box.children.every(
          (child) => child.top >= box.top - 1 && child.bottom <= box.bottom + 1,
        ),
      );
      if (index) assert(boxes[index - 1].bottom <= box.top + 1);
    }
  };
  const screenshot = async (name) => {
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (
        await BrowserWindow.getAllWindows()[0].webContents.capturePage(
          undefined,
          { stayHidden: true, stayAwake: true },
        )
      )
        .toPNG()
        .toString('base64'),
    );
    fs.writeFileSync(path.join(output, name), Buffer.from(png, 'base64'));
  };
  try {
    await launch();
    if (process.env.TASK_UI_AUDIT_ONLY === '1') {
      const dimensions = {};
      for (const name of ['全部', '待接取', '进行中', '已完成']) {
        await filter(name);
        dimensions[name] = (await metrics()).dialog;
      }
      await filter('全部');
      await card('task-15')
        .getByRole('button', { name: '编辑任务', exact: true })
        .click();
      const formInsideCard = await page
        .getByRole('form', { name: '编辑任务', exact: true })
        .evaluate((form) => !!form.closest('.quest-card'));
      await page.getByRole('button', { name: '取消编辑', exact: true }).click();
      const completionButtons = await card('task-15')
        .getByRole('button', { name: '完成任务', exact: true })
        .count();
      await page.mouse.click(100, 400);
      await page.waitForTimeout(500);
      fs.writeFileSync(
        path.join(output, 'before.json'),
        JSON.stringify(
          {
            dimensions,
            formInsideCard,
            completionButtons,
            outsideClosed: !(await board().isVisible()),
          },
          null,
          2,
        ),
      );
      return;
    }
    const originalState = await state();
    for (const [width, height] of [
      [1440, 1000],
      [1060, 900],
      [480, 800],
    ]) {
      await page.setViewportSize({ width, height });
      await filter('全部');
      const baseline = await metrics();
      for (const name of ['全部', '待接取', '进行中', '已完成']) {
        await filter(name);
        const current = await metrics();
        sameBox(current.dialog, baseline.dialog);
        sameBox(current.header, baseline.header);
        sameBox(current.footer, baseline.footer);
        sizes.push({
          viewportWidth: width,
          viewportHeight: height,
          filter: name,
          ...current.dialog,
        });
      }
      await filter('全部');
      await noOverlap();
      assert.equal(
        await page
          .locator('.quest-scroll')
          .evaluate((node) => node.scrollWidth > node.clientWidth + 1),
        false,
      );
      await card('task-15')
        .getByRole('button', { name: '编辑任务', exact: true })
        .scrollIntoViewIfNeeded();
      const before = await metrics('task-15');
      assert(before.scrollTop > 100);
      await card('task-15').evaluate((node) => {
        node.dataset.uiIdentity = 'same-card';
      });
      await card('task-15')
        .getByRole('button', { name: '编辑任务', exact: true })
        .click();
      const form = card('task-15').getByRole('form', {
        name: '编辑任务',
        exact: true,
      });
      await form.waitFor();
      const expanded = await metrics('task-15');
      sameBox(expanded.dialog, before.dialog);
      assert(Math.abs(expanded.scrollTop - before.scrollTop) < 2);
      assert.equal(expanded.pageScroll, before.pageScroll);
      assert(Math.abs(expanded.card.y - before.card.y) < 2);
      assert(expanded.next.y > before.next.y + 100);
      await noOverlap();
      assert.equal(
        await page.getByRole('form', { name: '编辑任务', exact: true }).count(),
        1,
      );
      await form
        .getByRole('textbox', { name: '任务描述', exact: true })
        .fill(`保存后的说明 ${width}`);
      await form.getByRole('button', { name: '保存任务', exact: true }).click();
      await form.waitFor({ state: 'hidden' });
      assert.equal(
        (await state()).tasks.find((task) => task.id === 'task-15').note,
        `保存后的说明 ${width}`,
      );
      assert.equal(
        await card('task-15').getAttribute('data-ui-identity'),
        'same-card',
      );
      const saved = await metrics('task-15');
      sameBox(saved.dialog, before.dialog);
      assert(Math.abs(saved.scrollTop - before.scrollTop) < 2);
      assert(
        saved.card.bottom > saved.scroll.y &&
          saved.card.y < saved.scroll.bottom,
      );
      assert.equal(saved.pageScroll, before.pageScroll);
      await noOverlap();
      await card('task-15')
        .getByRole('button', { name: '编辑任务', exact: true })
        .scrollIntoViewIfNeeded();
      const beforeCancel = await metrics('task-15');
      await card('task-15')
        .getByRole('button', { name: '编辑任务', exact: true })
        .click();
      await form
        .getByRole('textbox', { name: '任务标题', exact: true })
        .fill('取消的修改');
      await form.getByRole('button', { name: '取消编辑', exact: true }).click();
      await form.waitFor({ state: 'hidden' });
      assert.equal(
        (await state()).tasks.find((task) => task.id === 'task-15').title,
        tasks[15].title,
      );
      const cancelled = await metrics('task-15');
      assert(Math.abs(cancelled.scrollTop - beforeCancel.scrollTop) < 2);
      sameBox(cancelled.dialog, before.dialog);
      scrolls.push({
        width,
        height,
        before,
        expanded,
        saved,
        beforeCancel,
        cancelled,
      });
      fs.writeFileSync(
        path.join(output, 'layout-metrics.json'),
        JSON.stringify({ sizes, scrolls }, null, 2),
      );
      if (width === 1060) await screenshot('inline-edit-result-1060.png');
    }
    pass(
      'three window sizes: four filters stable, empty results retain space, rows and footer never overlap',
    );
    pass(
      'middle-card editor grows in place, preserves scroll on expansion and card identity; save/cancel retain position',
    );
    await page.setViewportSize({ width: 1060, height: 900 });
    await filter('进行中');
    await card('task-15')
      .getByRole('button', { name: '编辑任务', exact: true })
      .click();
    const editForm = card('task-15').getByRole('form', {
      name: '编辑任务',
      exact: true,
    });
    await editForm
      .getByRole('textbox', { name: '任务标题', exact: true })
      .fill('   ');
    const draftText = '长描述输入必须保留。'.repeat(1000);
    await editForm
      .getByRole('textbox', { name: '任务描述', exact: true })
      .fill(draftText);
    await editForm
      .getByRole('button', { name: '保存任务', exact: true })
      .click();
    await editForm
      .getByRole('alert')
      .filter({ hasText: '请填写任务标题' })
      .waitFor();
    assert.equal(
      await editForm
        .getByRole('textbox', { name: '任务描述', exact: true })
        .inputValue(),
      draftText,
    );
    assert.equal(
      (await state()).tasks.find((task) => task.id === 'task-15').note,
      '保存后的说明 480',
    );
    await editForm
      .getByRole('button', { name: '取消编辑', exact: true })
      .click();
    assert.equal(
      await board()
        .getByRole('button', { name: '进行中', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    );
    pass(
      'validation failure keeps long draft and selected filter; cancel writes nothing',
    );
    await card('task-15')
      .getByRole('button', { name: '完成任务', exact: true })
      .click();
    await card('task-15').waitFor({ state: 'hidden' });
    await board().getByText('已完成 1 / 30 项目标', { exact: true }).waitFor();
    await filter('已完成');
    await card('task-15').getByText('已完成', { exact: true }).waitFor();
    assert.equal(
      await card('task-15')
        .getByRole('button', { name: '完成任务', exact: true })
        .count(),
      0,
    );
    const completed = (await state()).tasks.find(
      (task) => task.id === 'task-15',
    );
    assert(completed.completedAt);
    assert.deepEqual(completed.knowledgeSource, knowledgeSource);
    assert.equal(completed.courseKey, 'EM101');
    assert.deepEqual((await state()).events, originalState.events);
    assert.equal(
      (
        await page.evaluate(
          (id) => window.qishiDesktop.assignmentTasks.resolve(id),
          'task-15',
        )
      ).valid,
      true,
    );
    pass(
      'explicit completion updates active/done filters and count, preserving calendar/course/valid source',
    );
    await filter('待接取');
    assert.equal(
      await card('task-1').locator('.task-check').isDisabled(),
      true,
    );
    assert.equal(
      await card('task-1')
        .getByRole('button', { name: '完成任务', exact: true })
        .count(),
      0,
    );
    await card('task-1')
      .getByRole('button', { name: '接取任务', exact: true })
      .click();
    await card('task-1').waitFor({ state: 'hidden' });
    await filter('进行中');
    await card('task-1')
      .getByRole('button', { name: '完成任务', exact: true })
      .waitFor();
    pass('pending tasks must be accepted before completion');
    const unchanged = (await state()).tasks;
    await page.mouse.click(80, 450);
    await page.waitForTimeout(500);
    assert(await board().isVisible());
    await board()
      .locator('.quest-board-message')
      .click({ position: { x: 2, y: 2 } });
    assert(await board().isVisible());
    await page.locator('.quest-dialog > [data-slot="dialog-close"]').click();
    await board().waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '待办', exact: true }).click();
    await board().waitFor();
    assert.deepEqual((await state()).tasks, unchanged);
    assert.equal(
      await board()
        .getByRole('button', { name: '进行中', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    );
    await page.keyboard.press('Escape');
    await board().waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '任务', exact: true }).click();
    await board().waitFor();
    pass(
      'outside/blank clicks do not dismiss; close button and Escape work; reopening retains data',
    );
    for (const name of ['全部', '待接取', '进行中', '已完成']) {
      await filter(name);
      await page
        .locator('.quest-dialog > [data-slot="dialog-footer"]')
        .getByRole('button', { name: '关闭', exact: true })
        .click();
      await board().waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '待办', exact: true }).click();
      await board().waitFor();
      assert.equal(
        await board()
          .getByRole('button', { name, exact: true })
          .getAttribute('aria-pressed'),
        'true',
      );
      assert.deepEqual((await state()).tasks, unchanged);
    }
    pass(
      'all four filter selections survive explicit close and reopen without business writes',
    );
    await filter('全部');
    await card('task-29')
      .getByRole('button', { name: '编辑任务', exact: true })
      .scrollIntoViewIfNeeded();
    const bottomBefore = await metrics('task-29');
    await card('task-29')
      .getByRole('button', { name: '编辑任务', exact: true })
      .click();
    const bottomForm = card('task-29').getByRole('form', {
      name: '编辑任务',
      exact: true,
    });
    const bottomExpanded = await metrics('task-29');
    assert(Math.abs(bottomExpanded.scrollTop - bottomBefore.scrollTop) < 2);
    assert.equal(bottomExpanded.pageScroll, bottomBefore.pageScroll);
    await noOverlap();
    assert.equal(
      await bottomForm
        .getByRole('textbox', { name: '任务描述', exact: true })
        .inputValue(),
      tasks[29].note,
    );
    await bottomForm
      .getByRole('textbox', { name: '任务描述', exact: true })
      .fill(`${tasks[29].note}\n待取消的补充`);
    await bottomForm
      .getByRole('button', { name: '取消编辑', exact: true })
      .click();
    assert.equal(
      (await state()).tasks.find((task) => task.id === 'task-29').note,
      tasks[29].note,
    );
    scrolls.push({
      position: 'bottom',
      before: bottomBefore,
      expanded: bottomExpanded,
      cancelled: await metrics('task-29'),
    });
    pass(
      'bottom card retains full long description and scroll while expanding; cancel keeps saved content',
    );
    await card('task-20')
      .getByRole('button', { name: '编辑任务', exact: true })
      .click();
    const failedForm = card('task-20').getByRole('form', {
      name: '编辑任务',
      exact: true,
    });
    await failedForm
      .getByRole('textbox', { name: '任务标题', exact: true })
      .fill('模拟保存失败');
    await failedForm
      .getByRole('textbox', { name: '任务描述', exact: true })
      .fill(draftText);
    const preFailure = (await state()).tasks.find(
      (task) => task.id === 'task-20',
    );
    await app.evaluate(() => {
      global.__uiFailSave = true;
    });
    await failedForm
      .getByRole('button', { name: '保存任务', exact: true })
      .click();
    await failedForm.getByRole('alert').waitFor();
    assert.equal(
      await failedForm
        .getByRole('textbox', { name: '任务标题', exact: true })
        .inputValue(),
      '模拟保存失败',
    );
    assert.equal(
      await failedForm
        .getByRole('textbox', { name: '任务描述', exact: true })
        .inputValue(),
      draftText,
    );
    assert.deepEqual(
      (await state()).tasks.find((task) => task.id === 'task-20'),
      preFailure,
    );
    await screenshot('save-failure-draft-1060.png');
    await failedForm
      .getByRole('button', { name: '取消编辑', exact: true })
      .click();
    pass(
      'injected save rejection keeps form/draft visible and does not change saved task',
    );
    assert.equal(await app.evaluate(() => global.__uiNetwork), 0);
    await app.close();
    app = null;
    await launch();
    await filter('已完成');
    await card('task-15').getByText('已完成', { exact: true }).waitFor();
    const restarted = await state();
    assert.equal(
      restarted.tasks.find((task) => task.id === 'task-15').completedAt,
      completed.completedAt,
    );
    assert.deepEqual(restarted.events, originalState.events);
    assert.equal(
      (
        await page.evaluate(
          (id) => window.qishiDesktop.assignmentTasks.resolve(id),
          'task-15',
        )
      ).valid,
      true,
    );
    assert.deepEqual(
      restarted.tasks.find((task) => task.id === 'task-20'),
      preFailure,
    );
    pass(
      'restart preserves completion, failed-save original, linked event and resolvable source',
    );
    await app.close();
    app = null;
    const empty = path.join(root, 'empty-data');
    fs.mkdirSync(empty);
    fs.writeFileSync(
      path.join(empty, 'qishi-state.json'),
      JSON.stringify({ tasks: [], events: [], courses: [] }),
    );
    await launch(empty);
    for (const [width, height] of [
      [1440, 1000],
      [1060, 900],
      [480, 800],
    ]) {
      await page.setViewportSize({ width, height });
      const expected = sizes.find(
        (item) => item.viewportWidth === width && item.filter === '全部',
      );
      await filter('全部');
      // Compare layout dimensions: a hidden window may still have its entry scale applied.
      const actual = await page.locator('.quest-dialog').evaluate((node) => ({
        width: node.offsetWidth,
        height: node.offsetHeight,
      }));
      assert(Math.abs(actual.width - expected.width) < 2);
      assert(Math.abs(actual.height - expected.height) < 2);
      emptySizes.push({
        viewportWidth: width,
        viewportHeight: height,
        ...actual,
      });
      assert.equal(await page.locator('.quest-card').count(), 0);
    }
    pass(
      'completely empty task store uses the same responsive dialog dimensions',
    );
    assert.deepEqual(errors, []);
    assert.equal(await app.evaluate(() => global.__uiNetwork), 0);
    assert.deepEqual(fs.readFileSync(original), bytes);
    await app.close();
    app = null;
    const db = new DatabaseSync(path.join(data, 'qishi-personal-os.sqlite'), {
      readOnly: true,
    });
    try {
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      db.close();
    }
    fs.writeFileSync(
      path.join(output, 'result.json'),
      JSON.stringify(
        {
          checks,
          sizes,
          emptySizes,
          scrolls,
          networkRequests: 0,
          pageErrors: errors,
          originalsUnchanged: true,
          realElectron: true,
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
    assert.equal(path.dirname(root), output);
    assert(path.basename(root).startsWith('fixture-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

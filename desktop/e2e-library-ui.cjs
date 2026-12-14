/* oxlint-disable typescript/no-require-imports */
// Real Electron UI audit with isolated files, SQLite, and test-only failure injection.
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
  const audit = process.env.LIBRARY_UI_AUDIT_ONLY === '1';
  const output = path.resolve(__dirname, '../work/task-t3-followup/electron');
  fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-'));
  assert.equal(path.dirname(root), output);
  const data = path.join(root, 'data'),
    source = path.join(root, '大学课程资料');
  fs.mkdirSync(data);
  fs.mkdirSync(source);
  const courseDirectory = path.join(source, '星光场与磁性材料');
  for (const name of ['课件', '笔记'])
    fs.mkdirSync(path.join(courseDirectory, name), { recursive: true });
  const pdfName = '磁畴课件.pdf';
  fs.writeFileSync(
    path.join(courseDirectory, '课件', pdfName),
    pdfFixture([
      'Introduction',
      'Homework',
      '1. Explain magnetic domains',
      'Answers',
    ]),
  );
  fs.writeFileSync(
    path.join(courseDirectory, '笔记', '普通笔记.md'),
    '# 磁畴课堂笔记\n课程资料。',
  );
  for (let index = 0; index < 53; index++)
    fs.writeFileSync(
      path.join(source, `sample-${String(index).padStart(2, '0')}.bin`),
      `unknown-${index}`,
    );
  for (let index = 0; index < 40; index++)
    fs.mkdirSync(path.join(source, `目录-${String(index).padStart(2, '0')}`));
  const longName =
    'LongDirectoryName没有空格也必须完整显示并保持箭头与文件夹图标对齐'.repeat(
      3,
    );
  fs.mkdirSync(path.join(source, longName));
  let deep = path.join(courseDirectory, '笔记');
  for (let index = 0; index < 5; index++) {
    deep = path.join(deep, `第${index + 1}层长目录名称`);
    fs.mkdirSync(deep);
  }
  const snapshot = (directory) =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const target = path.join(directory, entry.name);
      return entry.isDirectory()
        ? snapshot(target)
        : [
            {
              path: target,
              size: fs.statSync(target).size,
              mtime: fs.statSync(target).mtimeMs,
              hash: createHash('sha256')
                .update(fs.readFileSync(target))
                .digest('hex'),
            },
          ];
    });
  const originals = snapshot(source);
  const sentinel = {
    tasks: [
      {
        id: 'audit-task',
        title: '已有任务',
        status: 'in_progress',
        source: '课程',
        note: '保持不变',
        createdAt: new Date().toISOString(),
      },
    ],
    events: [
      {
        id: 'audit-event',
        taskId: 'audit-task',
        title: '已有日程',
        date: '2030-01-02',
        startTime: '09:00',
        endTime: '10:00',
      },
    ],
    courses: [],
  };
  fs.writeFileSync(
    path.join(data, 'qishi-state.json'),
    JSON.stringify(sentinel),
  );
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(
    bootstrap,
    `const {app,BrowserWindow,dialog,net,shell,ipcMain}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__libraryNetwork=0;net.fetch=async()=>{global.__libraryNetwork++;throw Error('Network forbidden');};
    global.__libraryOpen=[];global.__libraryOpenError=false;shell.openPath=async target=>{global.__libraryOpen.push(target);return global.__libraryOpenError?'隔离验收：没有默认打开程序':'';};
    global.__libraryFailure='';global.__libraryDetailCalls=0;const handle=ipcMain.handle.bind(ipcMain);
    ipcMain.handle=(name,listener)=>handle(name,async(...args)=>{if(name==='qishi:knowledge:explorer-file'){global.__libraryDetailCalls++;const failure=global.__libraryFailure;if(failure==='throw')throw Error('隔离验收：详情读取失败');if(failure==='missing')return null;if(failure==='slow')await new Promise(resolve=>setTimeout(resolve,700));}return listener(...args);});
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(source)}]});
    BrowserWindow.prototype.show=function(){};const load=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`,
  );
  let app, page;
  const errors = [],
    checks = [],
    sizes = [],
    findings = {};
  const pass = (text) => {
    checks.push(text);
    console.log(`PASS: ${text}`);
  };
  const library = () => page.locator('.knowledge-library');
  const explorer = () =>
    page.getByRole('region', { name: '智能文件资源管理器', exact: true });
  const detail = () =>
    page.getByRole('region', { name: '文件详情', exact: true });
  const api = (method, ...args) =>
    page.evaluate(
      ({ method, args }) => window.qishiDesktop.knowledge[method](...args),
      { method, args },
    );
  const business = () =>
    page.evaluate(async () => {
      const state = await window.qishiDesktop.loadState();
      return {
        tasks: state.tasks,
        events: state.events,
        courses: state.courses,
        calendarRevision: state.calendarRevision,
      };
    });
  const capture = async (name) => {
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
    fs.writeFileSync(path.join(output, name), Buffer.from(image, 'base64'));
  };
  const visibility = (locator) =>
    locator.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      const ancestors = [];
      for (
        let parent = node.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent),
          r = parent.getBoundingClientRect();
        if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
          clip.top = Math.max(clip.top, r.top);
          clip.bottom = Math.min(clip.bottom, r.bottom);
        }
        if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
          clip.left = Math.max(clip.left, r.left);
          clip.right = Math.min(clip.right, r.right);
        }
        ancestors.push({
          className: parent.className,
          height: parent.clientHeight,
          scrollHeight: parent.scrollHeight,
          scrollTop: parent.scrollTop,
          overflowY: style.overflowY,
        });
      }
      return {
        visibleY: box.top >= clip.top - 2 && box.bottom <= clip.bottom + 2,
        visible:
          box.top >= clip.top - 2 &&
          box.bottom <= clip.bottom + 2 &&
          box.left >= clip.left - 2 &&
          box.right <= clip.right + 2,
        box: {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
        },
        clip,
        ancestors,
      };
    });
  const resetScroll = () =>
    library().evaluate((node) => {
      for (let current = node; current; current = current.parentElement)
        current.scrollTop = 0;
      document.scrollingElement.scrollTop = 0;
    });
  const wheelToEnd = async () => {
    const box = await page.locator('.knowledge-explorer-main').boundingBox();
    await page.mouse.move(
      Math.min(page.viewportSize().width - 24, box.x + box.width * 0.7),
      Math.min(page.viewportSize().height - 70, Math.max(180, box.y + 140)),
    );
    for (let count = 0; count < 3; count++) {
      await page.mouse.wheel(0, 10000);
      await page.waitForTimeout(100);
    }
  };
  const search = async (text) => {
    await page.getByLabel('搜索文件', { exact: true }).fill(text);
    await page.waitForTimeout(400);
  };
  const row = (name) =>
    page
      .locator('.knowledge-explorer-table tbody tr')
      .filter({ hasText: name });
  const openDetails = async (name, buttonName = '详情') => {
    await search(name);
    await row(name)
      .getByRole('button', { name: buttonName, exact: true })
      .click();
  };
  try {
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
    page.setDefaultTimeout(30000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addLocatorHandler(
      page.getByRole('button', { name: '稍后再写', exact: true }),
      (button) => button.click(),
    );
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.knowledge));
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
    const folder = (await api('listFolders'))[0];
    await page.waitForFunction(
      async (id) =>
        !(await window.qishiDesktop.knowledge.browseExplorer({ folderId: id }))
          .recognition.running,
      folder.id,
    );
    const initialBusiness = await business();
    const schema = new DatabaseSync(path.join(data, 'qishi-knowledge.sqlite'), {
      readOnly: true,
    });
    const schemaBefore = schema
      .prepare(
        'SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name',
      )
      .all();
    schema.close();
    for (const [width, height] of [
      [1440, 1000],
      [1060, 900],
      [480, 800],
    ]) {
      await page.setViewportSize({ width, height });
      await resetScroll();
      await search('sample-');
      await page.getByText('共 53 项 · 第 1 页', { exact: true }).waitFor();
      await wheelToEnd();
      const last = await visibility(
        page.locator('.knowledge-explorer-table tbody tr').last(),
      );
      const next = await visibility(
        explorer().getByRole('button', { name: '下一页', exact: true }),
      );
      sizes.push({ width, height, last, next });
      if (!audit) {
        assert(last.visibleY, `Last row clipped at ${width}`);
        assert(next.visible, `Pagination clipped at ${width}`);
      }
      await capture(`${audit ? 'before' : 'after'}-list-${width}.png`);
      // Playwright can programmatically reveal clipped controls; the wheel assertions above cannot.
      await explorer()
        .getByRole('button', { name: '下一页', exact: true })
        .click();
      await page.getByText('共 53 项 · 第 2 页', { exact: true }).waitFor();
      await explorer()
        .getByRole('button', { name: '下一页', exact: true })
        .click();
      await page.getByText('共 53 项 · 第 3 页', { exact: true }).waitFor();
      await wheelToEnd();
      const end = await visibility(row('sample-52.bin'));
      sizes[sizes.length - 1].lastFile = end;
      if (!audit) assert(end.visibleY, `Last file unreachable at ${width}`);
      await search('ordinary-reset');
      await search('sample-');
    }
    if (!audit)
      pass(
        'three viewport sizes: native wheel reaches last row, pagination and final file',
      );
    await page.setViewportSize({ width: 1060, height: 900 });
    await search('sample-');
    await resetScroll();
    await row('sample-00.bin')
      .getByRole('button', { name: '详情', exact: true })
      .click();
    await detail()
      .getByRole('heading', { name: 'sample-00.bin', exact: true })
      .waitFor();
    findings.longListDetailVisible = (
      await visibility(detail().locator('header'))
    ).visible;
    if (!audit) {
      assert(findings.longListDetailVisible);
      pass(
        'detail click brings the panel into view even below a full page of rows',
      );
    }
    await openDetails('普通笔记.md');
    await detail()
      .getByRole('heading', { name: '普通笔记.md', exact: true })
      .waitFor();
    findings.ordinaryDetailVisible = (
      await visibility(detail().locator('header'))
    ).visible;
    if (!audit)
      assert(
        findings.ordinaryDetailVisible,
        'Detail header is not brought into view',
      );
    await openDetails('sample-00.bin');
    await detail()
      .getByText('暂不支持预览；可以使用系统默认程序打开原文件。', {
        exact: true,
      })
      .waitFor();
    if (!audit)
      pass(
        'ordinary and unsupported file detail buttons show the requested source in view',
      );
    await openDetails(pdfName, '详情 / 作业');
    await detail()
      .getByRole('button', { name: '查看作业', exact: true })
      .waitFor();
    findings.assignmentDetailVisible = (
      await visibility(detail().locator('header'))
    ).visible;
    if (!audit) assert(findings.assignmentDetailVisible);
    await detail()
      .getByRole('button', { name: '查看作业', exact: true })
      .click();
    await page
      .locator('.knowledge-notice')
      .filter({ hasText: '已打开原文件' })
      .waitFor();
    assert.equal(
      (await app.evaluate(() => global.__libraryOpen)).at(-1),
      path.join(courseDirectory, '课件', pdfName),
    );
    const file = (await api('listFiles', { limit: 100 })).files.find(
      (file) => file.filename === pdfName,
    );
    const section = (
      await api('getAssignmentSections', `document_${file.hash}`)
    ).find((section) => section.sectionType === 'assignment');
    const resolved = await api(
      'resolveCitation',
      await api('createAssignmentCitation', section.id),
    );
    assert.equal(resolved.valid, true);
    assert.equal(
      resolved.file.path,
      path.join(courseDirectory, '课件', pdfName),
    );
    if (!audit)
      pass(
        'assignment detail reuses Section and Citation to open the original source',
      );
    if (!audit) {
      await app.evaluate(() => {
        global.__libraryOpenError = true;
      });
      await detail()
        .getByRole('button', { name: '查看作业', exact: true })
        .click();
      const sourceError = explorer()
        .getByRole('alert')
        .filter({ hasText: '系统未能打开原文件' });
      await sourceError.waitFor();
      findings.sourceOpenErrorVisible = (await visibility(sourceError)).visible;
      assert(findings.sourceOpenErrorVisible);
      await app.evaluate(() => {
        global.__libraryOpenError = false;
      });
      await detail()
        .getByRole('button', { name: '查看作业', exact: true })
        .click();
      await sourceError.waitFor({ state: 'hidden' });
      pass(
        'source open failure is visible in the viewport and a subsequent retry succeeds',
      );
    }
    await app.evaluate(() => {
      global.__libraryFailure = 'throw';
    });
    await openDetails('普通笔记.md');
    await page.waitForTimeout(650);
    findings.thrownErrorShown =
      (await explorer().getByRole('alert').count()) > 0;
    if (!audit) {
      await detail()
        .getByRole('alert')
        .filter({ hasText: '详情读取失败' })
        .waitFor();
      await app.evaluate(() => {
        global.__libraryFailure = '';
      });
      await detail()
        .getByRole('button', { name: '重试详情', exact: true })
        .click();
      await detail()
        .getByRole('heading', { name: '普通笔记.md', exact: true })
        .waitFor();
      await detail()
        .locator('.knowledge-path')
        .filter({ hasText: '普通笔记.md' })
        .waitFor();
      pass('detail read rejection displays a clear error and retry succeeds');
    }
    await app.evaluate(() => {
      global.__libraryFailure = 'missing';
    });
    await openDetails('sample-01.bin');
    await page.waitForTimeout(650);
    findings.missingErrorShown =
      (await explorer().getByRole('alert').count()) > 0;
    if (!audit) {
      await detail()
        .getByRole('alert')
        .filter({ hasText: /不存在|不可用/ })
        .waitFor();
      pass(
        'missing index detail shows an explicit unavailable source instead of silent no-op',
      );
    }
    if (!audit) {
      await app.evaluate(() => {
        global.__libraryFailure = 'slow';
      });
      await openDetails('sample-02.bin');
      await detail().getByText('正在读取文件详情…', { exact: true }).waitFor();
      await app.evaluate(() => {
        global.__libraryFailure = '';
      });
      await openDetails('普通笔记.md');
      await detail()
        .locator('.knowledge-path')
        .filter({ hasText: '普通笔记.md' })
        .waitFor();
      await page.waitForTimeout(800);
      await detail()
        .getByRole('heading', { name: '普通笔记.md', exact: true })
        .waitFor();
      const calls = await app.evaluate(() => global.__libraryDetailCalls);
      await row('普通笔记.md')
        .getByRole('button', { name: '详情', exact: true })
        .click();
      await page.waitForTimeout(150);
      assert((await app.evaluate(() => global.__libraryDetailCalls)) > calls);
      pass(
        'loading is visible; late responses cannot replace a newer selection; repeated clicks reload details',
      );
    }
    await app.evaluate(() => {
      global.__libraryFailure = '';
    });
    await resetScroll();
    await search('');
    const sidebar = page.getByRole('complementary', {
      name: '文件夹树',
      exact: true,
    });
    const toggle = sidebar.getByRole('button', {
      name: /^(展开|折叠) 星光场与磁性材料$/,
      exact: true,
    });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true')
      await toggle.click();
    await sidebar
      .getByRole('button', { name: /^(📁 )?课件$/, exact: true })
      .click();
    const arrowBox = await toggle.boundingBox();
    findings.arrowSize = arrowBox;
    await toggle.click();
    findings.selectedAncestorCanCollapse =
      (await toggle.getAttribute('aria-expanded')) === 'false';
    if (!audit) {
      assert(arrowBox.width >= 32 && arrowBox.height >= 32);
      assert(findings.selectedAncestorCanCollapse);
      const beforePath = await page
        .getByRole('navigation', { name: '当前文件夹', exact: true })
        .textContent();
      const box = await toggle.boundingBox();
      await page.mouse.click(box.x + 2, box.y + box.height / 2);
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      assert.equal(
        await page
          .getByRole('navigation', { name: '当前文件夹', exact: true })
          .textContent(),
        beforePath,
      );
      const leafRows = await sidebar
        .locator('.knowledge-directory-row')
        .evaluateAll((nodes) =>
          nodes
            .filter((node) =>
              ['课件', '笔记'].includes(
                node.querySelector('.knowledge-directory-name')?.textContent,
              ),
            )
            .map((node) => ({
              icon: node
                .querySelector('.knowledge-format-icon')
                .getBoundingClientRect().left,
              text: node
                .querySelector('.knowledge-directory-name')
                .getBoundingClientRect().left,
            })),
        );
      assert.equal(leafRows.length, 2);
      assert(Math.abs(leafRows[0].icon - leafRows[1].icon) < 1);
      assert(Math.abs(leafRows[0].text - leafRows[1].text) < 1);
      const parentIcon = await toggle
        .locator('..')
        .locator('.knowledge-format-icon')
        .evaluate((node) => node.getBoundingClientRect().left);
      assert(Math.abs(leafRows[0].icon - parentIcon - 14) < 1);
      const long = sidebar.getByRole('button', { name: longName, exact: true });
      await long.scrollIntoViewIfNeeded();
      assert.equal(
        await long.getAttribute('title'),
        path.join(source, longName),
      );
      assert.equal(
        await sidebar.evaluate(
          (node) => node.scrollWidth > node.clientWidth + 1,
        ),
        false,
      );
      pass(
        'tree arrows have 32px targets, selected ancestors collapse, labels/icons align and long names wrap',
      );
      await sidebar.scrollIntoViewIfNeeded();
      const scrollBox = await sidebar.boundingBox();
      const libraryBox = await library().boundingBox();
      const libraryBefore = await library().evaluate((node) => node.scrollTop);
      await sidebar.evaluate((node) => {
        node.scrollTop = 0;
      });
      const point = {
        x: scrollBox.x + scrollBox.width / 2,
        y:
          (Math.max(scrollBox.y, libraryBox.y) +
            Math.min(
              scrollBox.y + scrollBox.height,
              libraryBox.y + libraryBox.height,
            )) /
          2,
      };
      findings.treeWheel = await sidebar.evaluate(
        (node, point) => ({
          point,
          hitInsideTree: node.contains(
            document.elementFromPoint(point.x, point.y),
          ),
          clientHeight: node.clientHeight,
          scrollHeight: node.scrollHeight,
          scrollTop: node.scrollTop,
        }),
        point,
      );
      assert(
        findings.treeWheel.hitInsideTree,
        JSON.stringify(findings.treeWheel),
      );
      await page.mouse.move(point.x, point.y);
      await page.mouse.wheel(0, 10000);
      await page.waitForFunction(
        () =>
          document.querySelector('.knowledge-explorer-sidebar').scrollTop > 0,
        undefined,
        { timeout: 3000 },
      );
      assert(await sidebar.evaluate((node) => node.scrollTop > 0));
      assert.equal(
        await library().evaluate((node) => node.scrollTop),
        libraryBefore,
      );
      await page.mouse.wheel(0, 10000);
      await page.waitForTimeout(150);
      assert.equal(
        await library().evaluate((node) => node.scrollTop),
        libraryBefore,
      );
      pass(
        'tree wheel scrolling stays in its own pane and does not move file list at either boundary',
      );
      await capture('after-tree-1060.png');
    }
    assert.deepEqual(await business(), initialBusiness);
    assert.deepEqual(snapshot(source), originals);
    const dataPaths = (directory) =>
      fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const target = path.join(directory, entry.name);
        return entry.isSymbolicLink()
          ? []
          : entry.isDirectory()
            ? dataPaths(target)
            : [target];
      });
    assert(
      !dataPaths(data).some((file) =>
        /\.(pdf|docx?|pptx?|txt|md|bin)$/i.test(file),
      ),
      'User data must not contain copies of source documents',
    );
    assert.equal(await app.evaluate(() => global.__libraryNetwork), 0);
    assert.deepEqual(errors, []);
    await app.close();
    app = null;
    const db = new DatabaseSync(path.join(data, 'qishi-knowledge.sqlite'), {
      readOnly: true,
    });
    assert.deepEqual(
      db
        .prepare(
          'SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name',
        )
        .all(),
      schemaBefore,
    );
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.close();
    if (!audit)
      pass(
        'source bytes/mtime, task/calendar/course data and SQLite schema unchanged; no AI requests',
      );
    fs.writeFileSync(
      path.join(output, audit ? 'before.json' : 'result.json'),
      JSON.stringify(
        {
          realElectron: true,
          auditOnly: audit,
          checks,
          sizes,
          findings,
          pageErrors: errors,
          networkRequests: 0,
          originalsUnchanged: true,
          noCopies: true,
          businessDataUnchanged: true,
          schemaChanged: false,
        },
        null,
        2,
      ),
    );
    if (!audit) fs.rmSync(path.join(output, 'failure.json'), { force: true });
  } catch (error) {
    fs.writeFileSync(
      path.join(output, 'failure.json'),
      JSON.stringify(
        {
          message: error.message,
          checks,
          sizes,
          findings,
          pageErrors: errors,
          html: await page?.content().catch(() => ''),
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

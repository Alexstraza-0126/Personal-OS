/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { _electron: electron } = require(
  process.env.PLAYWRIGHT_MODULE || 'playwright',
);
const { electronExecutable } = require('./dev-runtime.cjs');
const {
  pdfFixture,
  docxFixture,
  pptxFixture,
} = require('./knowledge-parser-fixtures.cjs');
async function verify() {
  const output = path.resolve(__dirname, '../work/knowledge-k3-2/electron');
  fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')),
    data = path.join(root, 'data'),
    source = path.join(root, '大学课程资料'),
    external = path.join(root, '星光场与磁性物理补充资料');
  fs.mkdirSync(data);
  fs.mkdirSync(source);
  fs.mkdirSync(external);
  const formal = path.join(source, '星光场与磁性材料'),
    notes = path.join(source, '星光场与磁性物理笔记-25年秋');
  const write = (name, bytes) => {
    const target = path.join(source, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    return target;
  };
  const pages = Array.from(
    { length: 84 },
    (_, index) => `Lecture page ${index + 1}`,
  );
  pages[61] = 'Homework\n1. Explain magnetic domains';
  pages[74] = 'Exercises\n1. Compare energy';
  pages[75] = '2. Explain domains';
  pages[76] = '3. Compare materials';
  pages[79] = 'Answers\n1. Energy';
  pages[80] = '2. Solution';
  pages[81] = '3. Solution';
  const lecture = write(
    '星光场与磁性材料/课件/磁畴课件.pdf',
    pdfFixture(pages),
  );
  write(
    '星光场与磁性材料/课件/single-review.pdf',
    pdfFixture(['Reading for review']),
  );
  write('星光场与磁性材料/课件/单元/章节/deep.txt', 'Deep content');
  write('星光场与磁性物理笔记-25年秋/笔记/note.md', '# Personal notes');
  fs.writeFileSync(path.join(external, 'external-note.md'), 'external notes');
  for (const [name, bytes] of [
    ['format-pdf.pdf', pdfFixture(['Reading'])],
    ['format-ppt.ppt', 'old ppt'],
    ['format-pptx.pptx', pptxFixture()],
    ['format-word.doc', 'old doc'],
    ['format-wordx.docx', docxFixture()],
    ['format-txt.txt', 'Text'],
    ['format-markdown.md', '# Markdown'],
    ['format-archive.zip', 'zip'],
    ['format-image.png', 'image'],
    ['format-other.bin', 'binary'],
  ])
    write(name, bytes);
  for (const name of ['batch-a.bin', 'batch-b.bin', 'batch-c.bin'])
    write(name, name);
  for (let index = 0; index < 30; index++)
    fs.mkdirSync(path.join(source, `目录${index}`));
  const ignored = write(
      'ignored.pdf',
      pdfFixture(['Homework\n1. Ignore this region']),
    ),
    invalid = write('invalid.pdf', pdfFixture(['Homework\n1. Stale parse']));
  const hash = (file) =>
    createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const snapshot = (directory) =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const target = path.join(directory, entry.name);
      return entry.isDirectory()
        ? snapshot(target)
        : [
            {
              path: target,
              hash: hash(target),
              mtime: fs.statSync(target).mtimeMs,
            },
          ];
    });
  const originals = [...snapshot(source), ...snapshot(external)];
  const course = {
    id: 'magnetism',
    name: '星光场与磁性物理',
    code: 'EM101',
    day: 1,
    row: 1,
    span: 1,
    time: '08:30–10:05',
    activeWeeks: [1],
    weeks: '1周',
    location: '',
    teacher: '',
    tone: 'blue',
  };
  fs.writeFileSync(
    path.join(data, 'qishi-state.json'),
    JSON.stringify({
      courses: [course],
      tasks: [
        {
          id: 'sentinel',
          title: '保留任务',
          source: '课程',
          note: '',
          status: 'in_progress',
          createdAt: new Date().toISOString(),
        },
      ],
      events: [
        {
          id: 'sentinel-event',
          taskId: 'sentinel',
          title: '保留日程',
          date: '2030-01-02',
          startTime: '09:00',
          endTime: '10:00',
        },
      ],
    }),
  );
  const runtime = path.resolve(__dirname, '../desktop-dist'),
    { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
  const manager = new KnowledgeManager(
    path.join(data, 'qishi-knowledge.sqlite'),
    {
      parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs'),
      getCourses: async () => [course],
    },
  );
  const folders = [];
  try {
    await manager.listKnowledgeCourses();
    for (const target of [source, external]) {
      const folder = await manager.addFolder(target);
      folders.push(folder);
      await manager.scanFolder(folder.id, { recognize: true });
    }
    await manager.whenIdle();
    for (const section of manager.getAssignmentSections(
      `document_${hash(lecture)}`,
    ))
      if (section.sectionType !== 'exercise')
        await manager.reviewAssignmentSection(section.id, 'confirmed');
    for (const section of manager.getAssignmentSections(
      `document_${hash(ignored)}`,
    ))
      await manager.reviewAssignmentSection(section.id, 'rejected');
  } finally {
    await manager.close();
  }
  const readDb = (operation) => {
    const db = new DatabaseSync(path.join(data, 'qishi-knowledge.sqlite'));
    try {
      return operation(db);
    } finally {
      db.close();
    }
  };
  readDb((db) =>
    db
      .prepare(
        'UPDATE knowledge_document_pages SET content=? WHERE document_id=?',
      )
      .run('Stale parsed text', `document_${hash(invalid)}`),
  );
  const schemaBefore = readDb((db) =>
    db
      .prepare(
        'SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name',
      )
      .all(),
  );
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(
    bootstrap,
    `const {app,BrowserWindow,net,shell,dialog,ipcMain}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__reviewNetwork=0;net.fetch=async()=>{global.__reviewNetwork++;throw Error('No network');};global.__reviewOpened=[];shell.openPath=async target=>{global.__reviewOpened.push(target);return '';};global.__reviewFailBatch=false;
    const handle=ipcMain.handle.bind(ipcMain);ipcMain.handle=(name,listener)=>handle(name,async(...args)=>{if(name==='qishi:knowledge:set-profile-overrides'&&global.__reviewFailBatch){global.__reviewFailBatch=false;throw Error('Isolated batch rejection');}return listener(...args);});
    let choices=0;dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(source)},${JSON.stringify(external)}][choices++%2]?[ [${JSON.stringify(source)},${JSON.stringify(external)}][(choices-1)%2] ]:[]});
    BrowserWindow.prototype.show=function(){};const load=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`,
  );
  let app, page;
  const checks = [],
    errors = [],
    layouts = [];
  const pass = (text) => {
    checks.push(text);
    console.log(`PASS: ${text}`);
  };
  const api = (method, ...args) =>
    page.evaluate(
      ({ method, args }) => window.qishiDesktop.knowledge[method](...args),
      { method, args },
    );
  const row = (name) =>
    page
      .locator('.knowledge-explorer-table tbody tr')
      .filter({ hasText: name });
  const search = async (name) => {
    await page.getByLabel('搜索文件', { exact: true }).fill(name);
    await page.waitForTimeout(450);
  };
  const business = () =>
    page.evaluate(async () => {
      const state = await window.qishiDesktop.loadState();
      return {
        tasks: state.tasks,
        events: state.events,
        courses: state.courses,
        revision: state.calendarRevision,
      };
    });
  const capture = async (name) => {
    try {
      await page.screenshot({
        path: path.join(output, name),
        animations: 'disabled',
        timeout: 5000,
      });
      return;
    } catch {
      /* Native fallback for hosts without CDP screenshots. */
    }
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
  };
  const panel = () =>
    page.getByRole('region', { name: '核对待确认', exact: true });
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
    await page.waitForFunction(() =>
      Boolean(window.qishiDesktop?.knowledge?.setProfileOverrides),
    );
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
    await page
      .getByRole('button', { name: '添加资料文件夹', exact: true })
      .click();
    await page
      .locator('.knowledge-notice')
      .filter({ hasText: '扫描完成' })
      .waitFor();
    const beforeBusiness = await business();
    const sidebar = page.getByRole('complementary', {
      name: '文件夹树',
      exact: true,
    });
    await sidebar
      .getByRole('button', { name: '大学课程资料', exact: true })
      .click();
    await search('format-');
    await row('format-other.bin').waitFor();
    const kinds = await page
      .locator('.knowledge-explorer-table [data-file-kind]')
      .evaluateAll((nodes) =>
        nodes.map((node) => ({
          kind: node.dataset.fileKind,
          icon: node.querySelector('svg').getAttribute('class'),
        })),
      );
    assert.deepEqual(
      new Set(kinds.map((row) => row.kind)),
      new Set([
        'pdf',
        'ppt',
        'pptx',
        'doc',
        'docx',
        'txt',
        'md',
        'archive',
        'image',
        'other',
      ]),
    );
    assert(new Set(kinds.map((row) => row.icon)).size >= 8);
    assert(
      await row('format-pptx.pptx')
        .locator('.knowledge-category-label')
        .textContent(),
    );
    pass(
      'ten format mappings use distinct project icons; format and business category remain separate',
    );
    for (const [width, height] of [
      [1440, 1000],
      [1060, 900],
      [480, 800],
    ]) {
      await page.setViewportSize({ width, height });
      await search('磁畴课件.pdf');
      await row('磁畴课件.pdf')
        .getByRole('button', { name: '作业：第 62 页', exact: true })
        .waitFor();
      assert.equal(
        await row('磁畴课件.pdf')
          .getByRole('button', {
            name: '待核对 · 课后习题：第 75–77 页',
            exact: true,
          })
          .count(),
        1,
      );
      assert.equal(
        await row('磁畴课件.pdf')
          .getByRole('button', { name: '参考答案：第 80–82 页', exact: true })
          .count(),
        1,
      );
      const geometry = await row('磁畴课件.pdf').evaluate((node) => {
        const box = node.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          childrenInside: [
            ...node.querySelectorAll('button,small,strong'),
          ].every((child) => {
            const r = child.getBoundingClientRect();
            return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
          }),
        };
      });
      assert(geometry.childrenInside);
      const bounds = await page
        .locator('.knowledge-explorer')
        .evaluate((node) => ({
          right: node.getBoundingClientRect().right,
          viewport: innerWidth,
          overflow: node.scrollWidth > node.clientWidth + 1,
        }));
      assert(
        bounds.right <= bounds.viewport + 1 && !bounds.overflow,
        JSON.stringify(bounds),
      );
      layouts.push({ width, height, ...geometry });
      await capture(`locations-${width}.png`);
    }
    pass(
      'three responsive layouts show real page 62, candidate 75–77 and confirmed answers 80–82 without overlap',
    );
    await page.setViewportSize({ width: 1060, height: 900 });
    await row('磁畴课件.pdf')
      .getByRole('button', { name: '作业：第 62 页', exact: true })
      .click();
    await page
      .locator('.knowledge-notice')
      .filter({ hasText: '已打开原文件' })
      .waitFor();
    assert.equal(
      (await app.evaluate(() => global.__reviewOpened)).at(-1),
      lecture,
    );
    const lectureEntry = (
      await api('browseExplorer', {
        folderId: folders[0].id,
        query: '磁畴课件.pdf',
      })
    ).entries[0];
    const citation = await api(
      'createAssignmentCitation',
      lectureEntry.assignmentLocations[0].id,
    );
    assert.equal((await api('resolveCitation', citation)).valid, true);
    await search('ignored.pdf');
    assert.equal(
      await row('ignored.pdf').locator('[data-assignment-location]').count(),
      0,
    );
    await search('invalid.pdf');
    assert.equal(
      await row('invalid.pdf').locator('[data-assignment-location]').count(),
      0,
    );
    pass(
      'rejected and invalid sections are hidden; confirmed page action resolves Citation and opens the original',
    );
    await sidebar.getByRole('button', { name: /^星光场与磁性物理 \(/ }).click();
    const group = (await api('browseExplorer', { folderId: '' })).groups.find(
      (group) => group.course === course.name,
    );
    assert(group.sources.length >= 3);
    const formalSource = group.sources.find(
        (source) => source.source.path === formal,
      ),
      noteSource = group.sources.find((source) => source.source.path === notes);
    for (const source of [formalSource, noteSource]) {
      await sidebar
        .getByRole('button', {
          name: new RegExp(`^来源：${source.source.name} \\(`),
        })
        .click();
      const result = await api('browseExplorer', {
        folderId: '',
        course: course.name,
        sourceKey: source.source.key,
      });
      await page.waitForFunction(
        (expected) =>
          document.querySelectorAll('.knowledge-explorer-table tbody tr')
            .length === expected,
        result.total,
      );
      const rows = await page
        .locator('.knowledge-explorer-table tbody tr')
        .count();
      assert(rows > 0);
      assert.equal(rows, result.total);
      assert(
        result.entries.every((entry) => entry.source.key === source.source.key),
      );
    }
    pass(
      'same-course sources from nested directories and a separate registered root stay separately browseable',
    );
    const courseToggle = sidebar.getByRole('button', {
      name: `折叠课程 ${course.name}`,
      exact: true,
    });
    const listBefore = await page
      .locator('.knowledge-explorer-table tbody')
      .textContent();
    await courseToggle.click();
    assert.equal(
      await sidebar.getByRole('button', { name: /^来源：/ }).count(),
      0,
    );
    assert.equal(
      await page.locator('.knowledge-explorer-table tbody').textContent(),
      listBefore,
    );
    await sidebar
      .getByRole('button', { name: '大学课程资料', exact: true })
      .click();
    for (const name of ['星光场与磁性材料', '课件', '单元']) {
      const button = sidebar.getByRole('button', {
        name: `展开 ${name}`,
        exact: true,
      });
      await button.click();
    }
    await sidebar.getByRole('button', { name: '章节', exact: true }).click();
    await row('deep.txt').waitFor();
    const listDeep = await page
      .locator('.knowledge-explorer-table tbody')
      .textContent();
    await sidebar
      .getByRole('button', { name: '折叠 课件', exact: true })
      .click();
    assert.equal(
      await sidebar.getByRole('button', { name: '章节', exact: true }).count(),
      0,
    );
    assert.equal(
      await page.locator('.knowledge-explorer-table tbody').textContent(),
      listDeep,
    );
    await sidebar
      .getByRole('button', { name: '展开 课件', exact: true })
      .click();
    assert.equal(
      await sidebar.getByRole('button', { name: '章节', exact: true }).count(),
      1,
    );
    await sidebar
      .getByRole('button', { name: '折叠 大学课程资料', exact: true })
      .click();
    assert.equal(
      await sidebar.getByRole('button', { name: '章节', exact: true }).count(),
      0,
    );
    assert.equal(
      await page.locator('.knowledge-explorer-table tbody').textContent(),
      listDeep,
    );
    await sidebar
      .getByRole('button', { name: '展开 大学课程资料', exact: true })
      .click();
    assert.equal(
      await sidebar.getByRole('button', { name: '章节', exact: true }).count(),
      1,
    );
    pass(
      'course/source groups and deep physical folders collapse independently, descendants hide and reopen, list selection stays stable',
    );
    await sidebar
      .getByRole('button', { name: '大学课程资料', exact: true })
      .click();
    await search('single-review.pdf');
    await row('single-review.pdf')
      .getByRole('button', { name: '核对', exact: true })
      .click();
    let editor = page.getByRole('region', {
      name: '核对 single-review.pdf',
      exact: true,
    });
    await editor.waitFor();
    const single = (
      await api('browseExplorer', {
        folderId: folders[0].id,
        query: 'single-review.pdf',
      })
    ).entries[0];
    const prior = await api('getDocumentProfile', single.hash);
    await editor
      .getByRole('button', { name: '保留待确认', exact: true })
      .click();
    assert.deepEqual(await api('getDocumentProfile', single.hash), prior);
    await row('single-review.pdf')
      .getByRole('button', { name: '核对', exact: true })
      .click();
    editor = page.getByRole('region', {
      name: '核对 single-review.pdf',
      exact: true,
    });
    await editor
      .getByLabel('核对资料类别', { exact: true })
      .selectOption('note');
    await editor.getByLabel('核对关联课程', { exact: true }).fill(course.name);
    await editor
      .getByRole('button', { name: '确认并保存', exact: true })
      .click();
    await editor.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '扫描资料库', exact: true }).click();
    await page
      .locator('.knowledge-notice')
      .filter({ hasText: '扫描完成' })
      .waitFor();
    const corrected = (
      await api('browseExplorer', {
        folderId: folders[0].id,
        query: 'single-review.pdf',
      })
    ).entries[0];
    assert.equal(corrected.category, 'note');
    assert.equal(corrected.needsReview, false);
    pass(
      'single review keeps pending without writes or explicitly corrects metadata; user overrides survive rescan',
    );
    const beforeCount = (await api('browseExplorer', { folderId: '' }))
      .reviewCount;
    await page
      .getByRole('button', {
        name: `核对待确认（${beforeCount}）`,
        exact: true,
      })
      .click();
    await panel().getByLabel('搜索待确认', { exact: true }).fill('batch-');
    await page.waitForTimeout(450);
    const batchEntries = (
      await api('browseExplorer', {
        folderId: '',
        pendingOnly: true,
        query: 'batch-',
      })
    ).entries;
    assert.equal(batchEntries.length, 3);
    await panel()
      .getByLabel('核对来源目录', { exact: true })
      .selectOption(batchEntries[0].source.key);
    await panel()
      .getByLabel('核对课程筛选', { exact: true })
      .selectOption('待确认');
    await panel()
      .getByLabel('核对类别筛选', { exact: true })
      .selectOption('other');
    await page.waitForTimeout(450);
    assert.equal(
      await panel().locator('.knowledge-review-list > li').count(),
      3,
    );
    for (const name of ['batch-a.bin', 'batch-b.bin'])
      await panel()
        .getByRole('checkbox', { name: `选择 ${name}`, exact: true })
        .check();
    await panel()
      .getByLabel('批量目标类别', { exact: true })
      .selectOption('note');
    await panel().getByLabel('批量目标课程', { exact: true }).fill(course.name);
    await panel()
      .getByRole('button', { name: '预览批量确认（2）', exact: true })
      .click();
    const preview = panel().getByRole('region', {
      name: '批量核对确认预览',
      exact: true,
    });
    await preview.waitFor();
    assert((await preview.textContent()).includes('batch-a.bin'));
    assert(!(await preview.textContent()).includes('batch-c.bin'));
    await preview
      .getByRole('button', { name: '取消批量确认', exact: true })
      .click();
    assert(
      batchEntries.every(
        (entry) =>
          readDb((db) =>
            db
              .prepare(
                'SELECT * FROM knowledge_document_profile_overrides WHERE file_hash=?',
              )
              .get(entry.hash),
          ) === undefined,
      ),
    );
    pass(
      'batch queue counts and source/course/category filters are correct; preview and cancel write nothing',
    );
    await panel()
      .getByRole('button', { name: '预览批量确认（2）', exact: true })
      .click();
    await app.evaluate(() => {
      global.__reviewFailBatch = true;
    });
    await preview
      .getByRole('button', { name: '确认保存所选资料', exact: true })
      .click();
    await panel()
      .getByRole('alert')
      .filter({ hasText: '没有标记为全部成功' })
      .waitFor();
    assert(await preview.isVisible());
    await preview
      .getByRole('button', { name: '确认保存所选资料', exact: true })
      .click();
    await preview.waitFor({ state: 'hidden' });
    await page.waitForTimeout(500);
    assert.equal(
      (await api('browseExplorer', { folderId: '' })).reviewCount,
      beforeCount - 2,
    );
    assert.equal(
      await panel().locator('.knowledge-review-list > li').count(),
      1,
    );
    const c = batchEntries.find((entry) => entry.name === 'batch-c.bin');
    assert.equal((await api('getDocumentProfile', c.hash)).override, null);
    assert.equal((await api('resolveCitation', citation)).valid, true);
    pass(
      'batch failure preserves the preview and never claims success; retry confirms only selected identities and updates pending count',
    );
    await panel()
      .getByRole('button', { name: '返回资料库', exact: true })
      .click();
    await sidebar
      .getByRole('button', { name: '大学课程资料', exact: true })
      .click();
    const moved = path.join(notes, '笔记', 'moved-lecture.pdf');
    fs.renameSync(lecture, moved);
    await api('scanFolder', folders[0].id, { recognize: true });
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await search('moved-lecture.pdf');
    const movedEntry = (
      await api('browseExplorer', {
        folderId: folders[0].id,
        query: 'moved-lecture.pdf',
      })
    ).entries[0];
    assert.equal(movedEntry.hash, lectureEntry.hash);
    assert.equal(movedEntry.source.path, notes);
    assert.equal((await api('resolveCitation', citation)).file.path, moved);
    await row('moved-lecture.pdf')
      .getByRole('button', { name: '作业：第 62 页', exact: true })
      .click();
    await page
      .locator('.knowledge-notice')
      .filter({ hasText: '已打开原文件' })
      .waitFor();
    assert.equal(
      (await app.evaluate(() => global.__reviewOpened)).at(-1),
      moved,
    );
    pass(
      'moving a fixture recomputes source grouping and Citation opens the latest path with the same identity',
    );
    const openedBefore = (await app.evaluate(() => global.__reviewOpened))
      .length;
    fs.appendFileSync(moved, '\n% changed');
    await row('moved-lecture.pdf')
      .getByRole('button', { name: '作业：第 62 页', exact: true })
      .click();
    await page
      .getByRole('alert')
      .filter({ hasText: /变化|修改|重新/ })
      .first()
      .waitFor();
    assert.equal(
      (await app.evaluate(() => global.__reviewOpened)).length,
      openedBefore,
    );
    pass(
      'changed source is blocked by existing Citation verification and reports an explicit error',
    );
    assert.deepEqual(await business(), beforeBusiness);
    assert.equal(await app.evaluate(() => global.__reviewNetwork), 0);
    assert.deepEqual(errors, []);
    // Move/edit simulations affect only two explicitly tracked fixture paths.
    const current = [...snapshot(source), ...snapshot(external)];
    for (const file of originals.filter((file) => file.path !== lecture))
      assert.deepEqual(
        current.find((item) => item.path === file.path),
        file,
      );
    await app.close();
    app = null;
    assert.deepEqual(
      readDb((db) =>
        db
          .prepare(
            'SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name',
          )
          .all(),
      ),
      schemaBefore,
    );
    assert.equal(
      readDb((db) => db.prepare('PRAGMA quick_check').get().quick_check),
      'ok',
    );
    const names = (directory) =>
      fs
        .readdirSync(directory, { withFileTypes: true })
        .flatMap((entry) =>
          entry.isDirectory()
            ? names(path.join(directory, entry.name))
            : [entry.name],
        );
    assert(
      !names(data).some((name) =>
        /\.(pdf|docx?|pptx?|txt|md|zip|png|bin)$/i.test(name),
      ),
    );
    pass(
      'task/calendar/course data and schema stay unchanged; zero AI requests and no document copies',
    );
    fs.writeFileSync(
      path.join(output, 'result.json'),
      JSON.stringify(
        {
          realElectron: true,
          checks,
          layouts,
          icons: kinds,
          sources: group.sources.map((source) => source.source),
          networkRequests: 0,
          schemaChanged: false,
          noCopies: true,
          businessUnchanged: true,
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

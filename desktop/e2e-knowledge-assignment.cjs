const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { pdfFixture } = require('./knowledge-parser-fixtures.cjs');

async function verify() {
  const real = false, output = path.resolve(__dirname, real ? '../work/knowledge-assignment-real-e2e' : '../work/knowledge-assignment-e2e'); fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')), data = path.join(root, 'user-data'); fs.mkdirSync(data);
  const source = path.join(root, '星光场与磁性物理');
  const name = real ? '示例章节乙.pdf' : 'lecture.pdf';
  if (!real) { fs.mkdirSync(source); fs.writeFileSync(path.join(source, name), pdfFixture(['Introduction', 'Homework', '1. Explain magnetic domains', '2. Calculate energy', 'Answers'])); }
  const snapshot = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) return [];
    const target = path.join(directory, entry.name); if (entry.isDirectory()) return snapshot(target);
    return /\.(pdf|docx|pptx|txt|md)$/i.test(entry.name) ? [{ path: target, hash: createHash('sha256').update(fs.readFileSync(target)).digest('hex'), mtime: fs.statSync(target).mtimeMs }] : [];
  });
  const before = snapshot(source), bootstrap = path.join(root, 'bootstrap.cjs');
  const compatibleCourse = process.argv[2] && process.argv[2] !== '-' ? { code: 'm6-fixture' } : {};
  fs.writeFileSync(path.join(data, 'qishi-state.json'), JSON.stringify({ courses: [{ id: 'magnetism', name: '星光场与磁性物理', teacher: '', day: 1, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1], location: '', weeks: '1周', tone: 'blue', ...compatibleCourse }] }));
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow,dialog,net,shell}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__assignmentNetworkCalls=0;net.fetch=async()=>{global.__assignmentNetworkCalls++;throw new Error('No AI/network authorized in K.2.6');};
    global.__assignmentFolder=${JSON.stringify(source)};global.__assignmentOpened=[];
    const actualOpen=shell.openPath.bind(shell);shell.openPath=async target=>{const result=${real && process.env.KNOWLEDGE_E2E_REAL_OPEN === '1' ? 'await actualOpen(target)' : "''"};global.__assignmentOpened.push({path:target,result});return result;};
    BrowserWindow.prototype.show=function(){};const loadFile=BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return loadFile.apply(this,args);};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[global.__assignmentFolder]});
    require(process.env.KNOWLEDGE_TEST_MAIN || ${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  let application, page; const errors = [];
  const launch = async (entry = process.argv[3]) => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
    if (entry) env.KNOWLEDGE_TEST_MAIN = path.resolve(entry);
    else delete env.KNOWLEDGE_TEST_MAIN;
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 }); page = await application.firstWindow(); page.setDefaultTimeout(60000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), async button => { await button.click(); });
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.knowledge?.detectAssignmentSections));
    await page.getByRole('button', { name: '资料库', exact: true }).first().click(); await page.getByRole('button', { name: 'Indexed Folder · 外部资料库', exact: true }).click();
    await page.getByText('高级资料工具 · AI 分析与旧分类设置', { exact: true }).click();
  };
  try {
    await launch(); await page.getByRole('button', { name: '添加资料目录', exact: true }).click();
    await page.getByLabel('搜索已索引文件', { exact: true }).fill(name);
    const row = () => page.locator('.knowledge-files > li').filter({ hasText: name });
    await row().getByRole('button', { name: '解析文本', exact: true }).click(); await row().locator('.knowledge-parse-status.completed').waitFor();
    const file = (await page.evaluate(() => window.qishiDesktop.knowledge.listFiles({ limit: 500 }))).files.find(file => file.filename === name); let importedCache = null;
    if (!real) {
      const found = await page.evaluate(() => window.qishiDesktop.knowledge.searchDocuments({ query: 'magnetic' }));
      assert(found.hits.some(hit => hit.fileHash === file.hash && hit.pageNumber === 3 && hit.highlights.length > 0));
      console.log('PASS: parsed PDF text, search worker and page highlight');
    }
    if (real) {
      // Prior real AI verification saved only observation metadata, not its disposable database.
      // Import that observation explicitly as a fixture; never represent it as a new AI request.
      const artifact = path.resolve(__dirname, '../work/knowledge-analysis-real-e2e/result.json'), prior = JSON.parse(fs.readFileSync(artifact, 'utf8')).observed.find(item => item.filename === name);
      assert.equal(prior.category, 'lecture_slide');
      const now = new Date().toISOString(), values = { id: 'imported-k2-5-observation', file_hash: file.hash, parser_version: file.document.parserVersion, analysis_version: 'knowledge-profile-v1',
        category: prior.category, confidence: prior.confidence, course_name: prior.course.courseName, subject: '物理', title: name, language: 'zh', has_assignment: Number(prior.hasAssignment), has_exercises: Number(prior.hasExercises), has_solution: Number(prior.hasSolution),
        candidate_pages_json: JSON.stringify(prior.assignmentCandidatePages), evidence_json: '[]', status: 'completed', provider_key: 'imported-prior-verification', model: 'prior-stage-observation', service: '上阶段验收元数据（离线导入）',
        attempt_id: 'fixture-import', source_stamp: 'imported-observation-not-a-new-analysis', hints_json: JSON.stringify({ categories: [], folderNames: ['星光场与磁性材料'], filenameCourse: null, contentCourses: [] }),
        sampled_pages_json: JSON.stringify(prior.sampledPages), sampled_characters: prior.sampledCharacters, partial: 1, passes: prior.passes, created_at: now, updated_at: now };
      const db = new DatabaseSync(path.join(data, 'qishi-knowledge.sqlite')); try { db.prepare(`INSERT INTO knowledge_document_profiles(${Object.keys(values).join(',')}) VALUES(${Object.keys(values).map(() => '?').join(',')})`).run(...Object.values(values)); } finally { db.close(); }
      importedCache = { artifact, category: prior.category, candidatePages: prior.assignmentCandidatePages, provenance: 'offline import of prior K.2.5 verification observation; hash not retained by prior artifact' };
      await page.getByRole('button', { name: '刷新列表', exact: true }).click(); await row().getByText('类别：课件', { exact: true }).waitFor();
    }
    const candidates = await page.evaluate(id => window.qishiDesktop.knowledge.detectPageCandidates(id), `document_${file.hash}`);
    console.log(JSON.stringify({ stage: 'candidates', pages: candidates.map(item => ({ page: item.pageNumber, type: item.sectionType, reasons: item.reasons })) }));
    await row().getByRole('button', { name: '定位作业区域', exact: true }).click();
    await row().locator('.knowledge-assignment-sections > ul > li').first().waitFor();
    let sections = await page.evaluate(id => window.qishiDesktop.knowledge.getAssignmentSections(id), `document_${file.hash}`);
    console.log(JSON.stringify({ stage: 'sections', sections: sections.map(s => ({ type: s.sectionType, start: s.pageStart, end: s.pageEnd, confidence: s.confidence })) }));
    const assignment = sections.find(item => item.sectionType === 'assignment'); assert(assignment, 'Real/local text must contain a locally detected assignment heading');
    if (!real) assert.deepEqual(sections.map(s => [s.sectionType, s.pageStart, s.pageEnd]), [['assignment', 2, 4], ['solution', 5, 5]]);
    const sectionRow = () => row().locator(`[data-section-id="${assignment.id}"]`);
    await sectionRow().getByRole('button', { name: '确认', exact: true }).click(); await row().getByText('📝 包含作业', { exact: true }).waitFor();
    await sectionRow().getByRole('button', { name: '查看作业', exact: true }).click(); await page.locator('.knowledge-notice').filter({ hasText: '已打开原文件' }).waitFor();
    if (!real) {
      await sectionRow().getByRole('button', { name: '添加到任务板', exact: true }).click();
      const confirmation = page.getByRole('form', { name: '确认作业任务' });
      await confirmation.getByLabel('作业任务标题').fill('M6 合成 PDF 作业');
      await confirmation.getByRole('button', { name: '确认添加任务', exact: true }).click();
      await sectionRow().getByText('已添加到任务板，尚未创建日程。').waitFor();
      const verified = await page.evaluate(async () => {
        const api = window.qishiDesktop;
        const state = await api.loadState();
        const task = state.tasks.find(item => item.title === 'M6 合成 PDF 作业');
        const source = await api.assignmentTasks.resolve(task.id);
        return { related: task.knowledgeSource.pageStart === 2, valid: source.valid };
      });
      assert.deepEqual(verified, { related: true, valid: true });
    }
    const opened = await application.evaluate(() => global.__assignmentOpened); assert.equal(opened[0].path, path.join(source, name)); assert.equal(opened[0].result, '');
    console.log('PASS: assignment confirmed, visible, opens original, and creates an independently verified Task source');
    const citation = await page.evaluate(id => window.qishiDesktop.knowledge.createAssignmentCitation(id), assignment.id);
    assert.equal((await page.evaluate(citation => window.qishiDesktop.knowledge.resolveCitation(citation), citation)).pageNumber, assignment.pageStart);
    const courseBefore = (await page.evaluate(() => window.qishiDesktop.loadState())).courses;
    await page.setViewportSize({ width: 1440, height: 1000 }); await row().locator('.knowledge-assignment-sections').scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
    assert.equal(await page.locator('.knowledge-panel').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1)), true);
    const capture = await application.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output, 'assignment-1440.png'), Buffer.from(capture, 'base64'));
    await page.setViewportSize({ width: 1060, height: 900 });
    assert.equal(await page.locator('.knowledge-panel').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1)), true);
    if (!real && process.argv[2] && process.argv[2] !== '-') {
      const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      const managed = path.join(data, 'course-materials', 'synthetic-materials');
      fs.mkdirSync(managed, { recursive: true });
      const originalManaged = path.join(managed, 'fixture.txt');
      fs.writeFileSync(originalManaged, 'M6 managed fixture');
      const sync = async () => page.evaluate(async () => {
        const desktop = window.qishiDesktop, current = await desktop.loadState();
        return desktop.syncMaterials(current.materialCollections ?? [], current.materialCollections ?? []);
      });
      await sync();
      console.log('PASS: M6 saved managed inventory before legacy switch');
      const guards = await page.evaluate(async () => {
        const api = window.qishiDesktop;
        const check = async action => {
          try { await action(); return ''; } catch (error) { return error.message; }
        };
        return {
          stale: await check(() => api.syncMaterials([], [])),
          legacy: await check(() => api.saveState({ materials: [], chatHistory: [] })),
        };
      });
      assert.match(guards.stale, /VERSION_CONFLICT/);
      assert.match(guards.legacy, /OWNER_CHANGED/);
      const domain = async () => page.evaluate(async () => {
        const api = window.qishiDesktop, current = await api.loadState();
        const { materials, materialCollections, tasks } = current;
        const task = tasks.find(item => item.title === 'M6 合成 PDF 作业');
        const checked = await api.assignmentTasks.resolve(task.id);
        return { materials, materialCollections, task, sourceValid: checked.valid };
      });
      const schemas = () => ['qishi-personal-os.sqlite', 'qishi-knowledge.sqlite'].map(name => {
        const db = new DatabaseSync(path.join(data, name), { readOnly: true });
        try {
          assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
          assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
          return db.prepare('SELECT name,sql FROM sqlite_schema ORDER BY name').all();
        } finally { db.close(); }
      });
      const beforeUndo = await domain(), originalSha = sha(originalManaged);
      assert.equal(beforeUndo.sourceValid, true);
      await application.close(); application = null;
      const beforeSchema = schemas();
      await launch(process.argv[2]);
      assert.deepEqual(await domain(), beforeUndo);
      const oldWrite = path.join(managed, 'M5 compatible write.txt');
      fs.writeFileSync(oldWrite, 'M5 managed fixture');
      const synced = await sync();
      assert(synced.materials.some(item => item.name === 'M5 compatible write.txt'));
      const newIndexed = path.join(source, 'M5 indexed write.txt');
      fs.writeFileSync(newIndexed, 'Compatible external index row');
      const oldIndexCount = await page.evaluate(async () => {
        const api = window.qishiDesktop.knowledge;
        await api.scanFolder((await api.listFolders())[0].id);
        return (await api.listFiles()).total;
      });
      const legacyFacts = await domain();
      await application.close(); application = null;
      assert.deepEqual(schemas(), beforeSchema);
      await launch();
      assert.deepEqual(await domain(), legacyFacts);
      assert.equal((await page.evaluate(() => window.qishiDesktop.knowledge.listFiles())).total, oldIndexCount);
      assert.equal(sha(originalManaged), originalSha);
      assert.equal(fs.readFileSync(oldWrite, 'utf8'), 'M5 managed fixture');
      assert.equal(fs.readFileSync(newIndexed, 'utf8'), 'Compatible external index row');
      await page.getByLabel('搜索已索引文件', { exact: true }).fill(name);
      console.log('PASS: M6 → original M5 reads and writes → M6, both schemas, indexed records, managed hashes and valid Task source');
    }
    if (!real) {
      const destination = path.join(root, 'moved'); fs.mkdirSync(destination); const moved = path.join(destination, name); fs.renameSync(file.path, moved);
      const folder = (await page.evaluate(() => window.qishiDesktop.knowledge.listFolders()))[0]; await page.evaluate(id => window.qishiDesktop.knowledge.scanFolder(id), folder.id);
      await application.evaluate((_electron, destination) => { global.__assignmentFolder = destination; }, destination);
      await page.getByRole('button', { name: '添加资料目录', exact: true }).click(); await row().getByText('📝 包含作业', { exact: true }).waitFor();
      await sectionRow().getByRole('button', { name: '查看作业', exact: true }).click(); await page.locator('.knowledge-notice').filter({ hasText: '已打开原文件' }).waitFor();
      assert.equal((await application.evaluate(() => global.__assignmentOpened)).at(-1).path, moved);
      await sectionRow().getByRole('button', { name: '忽略', exact: true }).click(); await sectionRow().getByText('已忽略', { exact: true }).waitFor();
      await row().getByRole('button', { name: '重新检测', exact: true }).click(); await row().getByText('待确认', { exact: true }).first().waitFor();
      sections = await page.evaluate(id => window.qishiDesktop.knowledge.getAssignmentSections(id), `document_${file.hash}`); assert(sections.every(item => item.status === 'candidate'));
    }
    assert.deepEqual((await page.evaluate(() => window.qishiDesktop.loadState())).courses, courseBefore);
    sections = await page.evaluate(id => window.qishiDesktop.knowledge.getAssignmentSections(id), `document_${file.hash}`);
    assert.equal(await application.evaluate(() => global.__assignmentNetworkCalls), 0); assert.deepEqual(errors, []);
    await application.close(); application = null; await launch(); await page.getByLabel('搜索已索引文件', { exact: true }).fill(name);
    if (real) await row().getByText('📝 包含作业', { exact: true }).waitFor();
    assert.equal(await application.evaluate(() => global.__assignmentNetworkCalls), 0); await application.close(); application = null;
    if (real) assert.deepEqual(snapshot(source), before, 'Original course documents and paths/mtime remain unchanged');
    const filesUnder = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      if (directory === data && entry.name === 'course-materials') return [];
      return entry.isDirectory() ? filesUnder(path.join(directory, entry.name)) : [entry.name];
    });
    assert(!filesUnder(data).some(name => /\.(pdf|docx|pptx|md|txt)$/i.test(name)));
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ real, originalFile: path.join(source, name), pageCount: file.document.pageCount, indexedFiles: before.length, importedCache,
      candidates: candidates.map(({ pageNumber, sectionType, reasons }) => ({ pageNumber, sectionType, reasons })), sections: sections.map(({ sectionType, pageStart, pageEnd, status }) => ({ sectionType, pageStart, pageEnd, status })),
      opened, realOsOpen: real && process.env.KNOWLEDGE_E2E_REAL_OPEN === '1', networkCalls: 0, noCopies: true, originalsUnchanged: real, layouts: [1440, 1060] }, null, 2));
    console.log(`PASS: Electron ${real ? 'real course + offline imported prior observation + actual original source' : 'local fixtures + move + ignore + redetect'}; zero network, Citation, restart, layouts, no original copies`);
  } catch (error) {
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ message: error.message, errors, html: await page?.content().catch(() => '') }, null, 2)); throw error;
  } finally {
    if (application) await application.close();
    assert.equal(path.dirname(path.resolve(root)), output); assert(path.basename(root).startsWith('fixture-')); fs.rmSync(root, { recursive: true, force: true });
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

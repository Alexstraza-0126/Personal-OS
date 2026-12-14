const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { pdfFixture, docxFixture, pptxFixture } = require('./knowledge-parser-fixtures.cjs');

async function verify() {
  const output = path.resolve(__dirname, '../work/knowledge-citation-e2e'); fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')), data = path.join(root, 'user-data'), source = path.join(root, '课程资料'), destination = path.join(root, '移动后的资料');
  fs.mkdirSync(data); fs.mkdirSync(source); fs.mkdirSync(destination);
  const originals = { 'lecture.pdf': pdfFixture(['Introduction to physics.', 'Magnetic domain structure and energy.']),
    'reference.pdf': pdfFixture(['Reference material for verified sources.']), 'notes.docx': docxFixture(), 'slides.pptx': pptxFixture(),
    'notes.md': Buffer.from('第一行\n磁畴结构与学习笔记。\n第三行') };
  for (const [name, bytes] of Object.entries(originals)) fs.writeFileSync(path.join(source, name), bytes);
  const modified = Buffer.from('modified source fixture');
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow,dialog,net,shell}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__knowledgeNetworkCalls=0;net.fetch=async()=>{global.__knowledgeNetworkCalls++;throw new Error('Network forbidden');};
    global.__knowledgeFolder=${JSON.stringify(source)};global.__knowledgeOpened=[];global.__realNext=false;global.__realOpenResult=null;
    const actualOpen=shell.openPath.bind(shell);shell.openPath=async target=>{
      global.__knowledgeOpened.push(target);
      if(global.__realNext){global.__realNext=false;global.__realOpenResult=await actualOpen(target);return global.__realOpenResult;}
      return '';
    };
    BrowserWindow.prototype.show=function(){};
    const loadFile=BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return loadFile.apply(this,args);};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[global.__knowledgeFolder]});
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  let application, currentPage; const errors = [];
  const launch = async () => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    const page = await application.firstWindow(); currentPage = page; page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), async button => { await button.click(); });
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.knowledge?.createCitation));
    await page.getByRole('button', { name: '资料库', exact: true }).first().click();
    await page.getByRole('button', { name: 'Indexed Folder · 外部资料库', exact: true }).click(); return page;
  };
  try {
    let page = await launch();
    const region = () => page.getByRole('region', { name: '本地正文检索', exact: true });
    const row = name => page.locator('.knowledge-files > li').filter({ hasText: name });
    const search = async (query, count = 1) => {
      await region().getByLabel('正文关键词', { exact: true }).fill(query);
      await region().getByRole('button', { name: '搜索正文', exact: true }).click();
      await region().locator('.knowledge-search-count').filter({ hasText: `找到 ${count} 个命中页` }).filter({ hasText: `关键词：${query}` }).waitFor();
    };
    const open = async () => {
      await region().getByRole('button', { name: '查看来源', exact: true }).click();
      await region().getByText('已打开原文件；请在默认应用中按所示页码或文本位置定位。', { exact: true }).waitFor();
    };
    await page.getByRole('button', { name: '添加资料目录', exact: true }).click();
    await page.getByText('共 5 个不同文件（按内容去重）', { exact: true }).waitFor();
    for (const name of Object.keys(originals)) {
      await row(name).getByRole('button', { name: '解析文本', exact: true }).click();
      await row(name).locator('.knowledge-parse-status.completed').waitFor();
    }
    await search('Magnetic'); await region().getByText('第 2 页', { exact: true }).waitFor(); await open();
    const citation = await page.evaluate(async () => {
      const api = window.qishiDesktop.knowledge; return api.createCitation((await api.searchDocuments({ query: 'Magnetic' })).hits[0].source);
    });
    assert.equal(citation.pageNumber, 2); assert.equal(citation.locator.kind, 'page');
    await region().getByText('引用信息', { exact: true }).click(); await region().getByText(`引用：${citation.citationId}`, { exact: true }).waitFor();
    assert.deepEqual(await application.evaluate(() => global.__knowledgeOpened), [path.join(source, 'lecture.pdf')]);
    const moved = path.join(destination, 'moved-lecture.pdf'); fs.renameSync(path.join(source, 'lecture.pdf'), moved);
    const folder = (await page.evaluate(() => window.qishiDesktop.knowledge.listFolders()))[0];
    await page.evaluate(id => window.qishiDesktop.knowledge.scanFolder(id), folder.id);
    assert.equal((await page.evaluate(c => window.qishiDesktop.knowledge.validateCitation(c), citation)).status, 'missing_document');
    await application.evaluate((_electron, target) => { global.__knowledgeFolder = target; }, destination);
    await page.getByRole('button', { name: '添加资料目录', exact: true }).click(); await row('moved-lecture.pdf').locator('.knowledge-parse-status.completed').waitFor();
    await search('Magnetic'); await open();
    const resolved = await page.evaluate(c => window.qishiDesktop.knowledge.resolveCitation(c), citation);
    assert.equal(resolved.valid, true); assert.equal(resolved.file.path, moved); assert.equal(resolved.fragment.text.includes('Magnetic domain'), true);
    assert.equal((await application.evaluate(() => global.__knowledgeOpened)).at(-1), moved);
    assert.equal((await page.evaluate(async () => window.qishiDesktop.knowledge.createCitation((await window.qishiDesktop.knowledge.searchDocuments({ query: 'Magnetic' })).hits[0].source))).citationId, citation.citationId);
    await page.setViewportSize({ width: 1440, height: 1000 }); await region().scrollIntoViewIfNeeded();
    assert.equal(await region().evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    const capture = await application.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output, 'citation-1440.png'), Buffer.from(capture, 'base64'));
    await page.setViewportSize({ width: 1060, height: 900 }); assert.equal(await page.locator('.knowledge-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await application.close(); application = null; page = await launch();
    assert.deepEqual(await page.evaluate(id => window.qishiDesktop.knowledge.getCitation(id), citation.citationId), citation);
    assert.equal((await page.evaluate(c => window.qishiDesktop.knowledge.resolveCitation(c), citation)).file.path, moved);
    await search('Magnetic'); await open(); const calls = (await application.evaluate(() => global.__knowledgeOpened)).length;
    const forged = { ...citation, fileHash: 'a'.repeat(64), path: path.join(root, 'arbitrary.exe') };
    assert.equal((await page.evaluate(c => window.qishiDesktop.knowledge.openCitation(c), forged)).opened, false);
    fs.writeFileSync(moved, modified); await region().getByRole('button', { name: '查看来源', exact: true }).click();
    await region().getByText('原文件 SHA-256 或大小已变化', { exact: true }).waitFor();
    assert.equal((await application.evaluate(() => global.__knowledgeOpened)).length, calls);
    assert.equal((await page.evaluate(c => window.qishiDesktop.knowledge.validateCitation(c), citation)).status, 'invalid_file_changed');
    const folders = await page.evaluate(() => window.qishiDesktop.knowledge.listFolders());
    await page.evaluate(id => window.qishiDesktop.knowledge.scanFolder(id), folders.find(folder => folder.path === destination).id);
    assert.equal((await page.evaluate(c => window.qishiDesktop.knowledge.validateCitation(c), citation)).status, 'invalid_file_changed');
    await search('Reference');
    if (process.env.KNOWLEDGE_E2E_REAL_OPEN === '1') await application.evaluate(() => { global.__realNext = true; });
    await open();
    if (process.env.KNOWLEDGE_E2E_REAL_OPEN === '1') assert.equal(await application.evaluate(() => global.__realOpenResult), '', 'OS accepted opening original fixture');
    assert.equal(await application.evaluate(() => global.__knowledgeNetworkCalls), 0);
    for (const [name, bytes] of Object.entries(originals)) assert.deepEqual(fs.readFileSync(name === 'lecture.pdf' ? moved : path.join(source, name)), name === 'lecture.pdf' ? modified : bytes);
    assert.deepEqual(errors, []); await application.close(); application = null;
    const allFiles = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? allFiles(path.join(directory, entry.name)) : [entry.name]);
    assert(!allFiles(data).some(name => /\.(pdf|docx|pptx|md|txt)$/i.test(name)));
    console.log(`PASS: real Electron search -> citation -> verified source -> shell.openPath; PDF page 2, metadata, cross-folder source-first move, unchanged citation ID, restart, hash change blocks opening, forged input blocks opening, Unicode layouts and no original copies/writes/network; real OS opening=${process.env.KNOWLEDGE_E2E_REAL_OPEN === '1'}`);
  } catch (error) {
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ message: error.message, errors, html: await currentPage?.content().catch(() => '') }, null, 2)); throw error;
  } finally { if (application) await application.close(); }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

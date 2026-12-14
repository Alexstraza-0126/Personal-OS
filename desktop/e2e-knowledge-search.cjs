const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { pdfFixture, docxFixture, pptxFixture } = require('./knowledge-parser-fixtures.cjs');

async function verify() {
  const output = path.resolve(__dirname, '../work/knowledge-search-e2e'); fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')), data = path.join(root, 'user-data'), source = path.join(root, '大学资料');
  fs.mkdirSync(data); fs.mkdirSync(source);
  const originals = {
    'course.pdf': pdfFixture(['Semiconductor devices and band theory.', 'Semiconductor circuits and measurements.']),
    'notes.docx': docxFixture(), 'slides.pptx': pptxFixture(),
    'notes.md': Buffer.from('背景'.repeat(300) + '\n半导体学习笔记与能带理论。 <img src=x onerror=window.__searchUnsafe=1>\n' + '尾部'.repeat(300) + '全文私密尾标记'),
  };
  for (const [name, bytes] of Object.entries(originals)) fs.writeFileSync(path.join(source, name), bytes);
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow,dialog,net}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__knowledgeNetworkCalls=0;net.fetch=async()=>{global.__knowledgeNetworkCalls++;throw new Error('Unexpected network call in local search');};
    BrowserWindow.prototype.show=function(){};
    const loadFile=BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return loadFile.apply(this,args);};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(source)}]});
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  let application, currentPage; const errors = [];
  const launch = async () => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    const page = await application.firstWindow(); currentPage = page; page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), async button => { await button.click(); });
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.knowledge?.searchDocuments));
    await page.getByRole('button', { name: '资料库', exact: true }).first().click();
    await page.getByRole('button', { name: 'Indexed Folder · 外部资料库', exact: true }).click();
    return page;
  };
  try {
    let page = await launch();
    await page.getByRole('button', { name: '添加资料目录', exact: true }).click();
    await page.getByText('共 4 个不同文件（按内容去重）', { exact: true }).waitFor();
    const row = name => page.locator('.knowledge-files > li').filter({ hasText: name });
    for (const name of Object.keys(originals)) {
      await row(name).getByRole('button', { name: '解析文本', exact: true }).click();
      await row(name).locator('.knowledge-parse-status.completed').waitFor();
    }
    const search = () => page.getByRole('region', { name: '本地正文检索', exact: true });
    await search().getByText('可检索：4 个文件 · 6 页', { exact: true }).waitFor();
    const submit = async (query, pages, files, category = 'all') => {
      await search().getByLabel('正文关键词', { exact: true }).fill(query);
      await search().getByLabel('资料类别', { exact: true }).selectOption(category);
      await search().getByRole('button', { name: '搜索正文', exact: true }).click();
      await search().locator('.knowledge-search-count').filter({ hasText: `找到 ${pages} 个命中页，来自 ${files} 个文件` }).waitFor();
      if (query) await search().locator('.knowledge-search-count').filter({ hasText: `关键词：${query}` }).waitFor();
    };
    await submit('SEMICONDUCTOR', 2, 1);
    assert.equal(await search().locator('.knowledge-search-results > li').count(), 2);
    await search().getByText('第 2 页', { exact: true }).waitFor();
    assert.equal(await search().locator('mark').count(), 2);
    await submit('能带', 2, 2); await search().getByText('第 1 张幻灯片', { exact: true }).waitFor();
    await row('notes.md').getByLabel('手动类别', { exact: true }).selectOption('reference');
    await row('notes.md').getByRole('button', { name: '保存类别', exact: true }).click();
    await row('notes.md').getByText('已确认：参考资料', { exact: true }).waitFor();
    await submit('半导体', 1, 1, 'reference');
    await search().getByText('参考资料 · 人工确认', { exact: true }).waitFor();
    await search().getByRole('button', { name: '检查来源', exact: true }).click();
    await search().getByText('原文件可用（已核对大小和修改时间）', { exact: true }).waitFor();
    assert.equal(await page.getByText('全文私密尾标记', { exact: false }).count(), 0);
    await submit('<img', 1, 1); assert.equal(await page.evaluate(() => window.__searchUnsafe), undefined);
    assert.equal(await search().locator('.knowledge-search-snippet img').count(), 0);
    const files = await page.evaluate(() => window.qishiDesktop.knowledge.listFiles()), md = files.files.find(file => file.filename === 'notes.md');
    fs.renameSync(path.join(source, 'notes.md'), path.join(source, 'renamed.md'));
    await search().getByRole('button', { name: '检查来源', exact: true }).click();
    await search().getByText('原文件缺失或已移动，请重新扫描', { exact: true }).waitFor();
    await page.getByRole('button', { name: '重新扫描', exact: true }).click();
    await row('renamed.md').getByText('已确认：参考资料', { exact: true }).waitFor();
    await submit('半导体', 1, 1, 'reference');
    await search().getByText('renamed.md', { exact: true }).waitFor();
    await search().getByRole('button', { name: '重建检索索引', exact: true }).click();
    await search().getByText('检索索引已重建，原文件与解析结果保留。', { exact: true }).waitFor();
    await search().locator('.knowledge-search-count').filter({ hasText: '找到 1 个命中页，来自 1 个文件' }).waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 }); await search().scrollIntoViewIfNeeded();
    assert.equal(await search().evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    const capture = await application.evaluate(async ({ BrowserWindow }) => {
      const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      return image.toPNG().toString('base64');
    });
    fs.writeFileSync(path.join(output, 'search-1440.png'), Buffer.from(capture, 'base64'));
    await page.setViewportSize({ width: 1060, height: 900 });
    assert.equal(await page.locator('.knowledge-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.getByRole('button', { name: '资料库设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'AI 与应用设置', exact: true });
    await dialog.getByText('可检索：4 个文件 · 6 页', { exact: true }).waitFor();
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    assert.equal(await application.evaluate(() => global.__knowledgeNetworkCalls), 0);
    await application.close(); application = null; page = await launch(); await submit('半导体', 1, 1, 'reference');
    assert.equal((await page.evaluate(hash => window.qishiDesktop.knowledge.getClassification(hash), md.hash)).review.category, 'reference');
    await page.getByRole('button', { name: '移除索引', exact: true }).click();
    await search().getByText('可检索：0 个文件 · 0 页', { exact: true }).waitFor();
    await search().locator('.knowledge-search-count').filter({ hasText: '找到 0 个命中页，来自 0 个文件' }).waitFor();
    assert.equal(await application.evaluate(() => global.__knowledgeNetworkCalls), 0);
    for (const [name, bytes] of Object.entries(originals)) assert.deepEqual(fs.readFileSync(path.join(source, name === 'notes.md' ? 'renamed.md' : name)), bytes);
    assert.deepEqual(errors, []); await application.close(); application = null;
    const allFiles = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? allFiles(path.join(directory, entry.name)) : [entry.name]);
    assert(!allFiles(data).some(name => /\.(pdf|docx|pptx|md|txt)$/i.test(name)));
    console.log('PASS: real Electron PDF/DOCX/PPTX/MD parsing + read-only search Worker; Chinese/English queries, page provenance/highlighting, human category, source status, rename/rebuild/restart/delete, safe text rendering, zero network requests and no original copies/writes; screenshot/layout');
  } catch (error) {
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ message: error.message, errors, html: await currentPage?.content().catch(() => '') }, null, 2));
    throw error;
  } finally { if (application) await application.close(); }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

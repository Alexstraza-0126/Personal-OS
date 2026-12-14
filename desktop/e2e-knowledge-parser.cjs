const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { pdfFixture, docxFixture, pptxFixture } = require('./knowledge-parser-fixtures.cjs');

async function verify() {
  const output = path.resolve(__dirname, '../work/knowledge-parser-e2e'); fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')), data = path.join(root, 'user-data'), source = path.join(root, '大学资料');
  fs.mkdirSync(data); fs.mkdirSync(source);
  const originals = { 'course.pdf': pdfFixture(), 'notes.docx': docxFixture(), 'slides.pptx': pptxFixture(),
    'notes.md': Buffer.from('# 秘密全文标记\n完整笔记内容'), 'encrypted.pdf': pdfFixture(['secret'], true) };
  for (const [name, bytes] of Object.entries(originals)) fs.writeFileSync(path.join(source, name), bytes);
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow,dialog}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    BrowserWindow.prototype.show=function(){};
    const loadFile=BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return loadFile.apply(this,args);};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(source)}]});
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  let application;
  const errors = [];
  const launch = async () => {
    const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE; delete environment.QISHI_DESKTOP_DEV_URL; delete environment.QISHI_DEV_RESTART_SESSION;
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env: environment, timeout: 30000 });
    const page = await application.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.knowledge?.parseFile));
    await page.getByRole('button', { name: '资料库', exact: true }).first().click();
    await page.getByRole('button', { name: 'Indexed Folder · 外部资料库', exact: true }).click();
    return page;
  };
  try {
    let page = await launch(); await page.getByRole('button', { name: '添加资料目录', exact: true }).click();
    await page.getByText('共 5 个不同文件（按内容去重）', { exact: true }).waitFor();
    assert.equal(await page.getByText('未解析', { exact: true }).count(), 5);
    const row = name => page.locator('.knowledge-files > li').filter({ hasText: name });
    for (const name of Object.keys(originals)) {
      await row(name).getByRole('button', { name: '解析文本', exact: true }).click();
      await row(name).locator('.knowledge-parse-status').filter({ hasText: name === 'encrypted.pdf' ? '失败' : '已完成' }).waitFor();
    }
    await row('course.pdf').getByText('已完成 · 2 页', { exact: true }).waitFor();
    await row('slides.pptx').getByText('已完成 · 2 张幻灯片', { exact: true }).waitFor();
    await row('notes.docx').getByText('已完成 · 1 个文本页', { exact: true }).waitFor();
    assert.match(await row('encrypted.pdf').textContent(), /PDF 已加密/);
    assert.equal(await page.getByText('秘密全文标记', { exact: false }).count(), 0, 'UI must not render extracted full text');
    const files = await page.evaluate(() => window.qishiDesktop.knowledge.listFiles());
    assert.equal(files.total, 5); assert(files.files.every(file => !('pages' in file.document)));
    const pdf = files.files.find(file => file.filename === 'course.pdf');
    assert.match(await page.evaluate(hash => window.qishiDesktop.knowledge.getPageText(hash, 1), pdf.hash), /First page text/);
    assert.equal((await page.evaluate(hash => window.qishiDesktop.knowledge.parseFile(hash), pdf.hash)).status, 'completed');
    for (const width of [1440, 1060]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.locator('.knowledge-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      // Hidden Windows windows can stall repeated compositor captures after resizing.
      if (width === 1440) await page.screenshot({ path: path.join(output, 'parser-1440.png'), fullPage: true });
    }
    await page.getByRole('button', { name: '资料库设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'AI 与应用设置', exact: true });
    await dialog.getByText('已完成 · 2 页', { exact: true }).waitFor();
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    await application.close(); application = null;
    page = await launch(); await page.getByText('已完成 · 2 页', { exact: true }).waitFor();
    await page.getByRole('button', { name: '移除索引', exact: true }).click();
    await page.getByText('尚未添加资料目录。选择现有文件夹即可开始索引。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(hash => window.qishiDesktop.knowledge.getDocumentContent(hash), pdf.hash), null);
    for (const [name, bytes] of Object.entries(originals)) assert.deepEqual(fs.readFileSync(path.join(source, name)), bytes);
    assert.deepEqual(errors, []);
    await application.close(); application = null;
    const allFiles = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? allFiles(path.join(directory, entry.name)) : [entry.name]);
    assert(!allFiles(data).some(name => /\.(pdf|docx|pptx|md|txt)$/i.test(name)), 'No copies of source documents');
    console.log('PASS: real Electron parser Worker + IPC + SQLite; PDF/DOCX/PPTX/MD status/pages, encrypted failure, hash cache, restart, no full text UI, no source writes/copies; 1440 screenshot and 1440/1060/settings layout bounds');
  } finally { if (application) await application.close(); }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

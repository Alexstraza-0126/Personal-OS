const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { DatabaseSync } = require('node:sqlite');

async function verify() {
  const output = path.resolve(__dirname, '../work/knowledge-e2e'); fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-'));
  const data = path.join(root, 'user-data'), source = path.join(root, '大学资料'); fs.mkdirSync(data); fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, '半导体.pdf'), 'synthetic-course');
  fs.writeFileSync(path.join(source, '同内容备份.pdf'), 'synthetic-course');
  fs.writeFileSync(path.join(source, '笔记.md'), 'synthetic-notes');
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `
    const {app, BrowserWindow, dialog}=require('electron');
    app.setPath('userData',${JSON.stringify(data)}); app.setPath('sessionData',${JSON.stringify(data)});
    BrowserWindow.prototype.show=function(){};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(source)}]});
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});
  `);
  let application;
  const errors = [];
  const launch = async () => {
    const environment = { ...process.env };
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.QISHI_DESKTOP_DEV_URL;
    delete environment.QISHI_DEV_RESTART_SESSION;
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], timeout: 30000,
      env: environment });
    const page = await application.firstWindow(); page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.knowledge));
    await page.getByRole('button', { name: '资料库', exact: true }).first().click();
    await page.getByRole('button', { name: 'Indexed Folder · 外部资料库', exact: true }).click();
    return page;
  };
  try {
    let page = await launch();
    assert.equal(await page.getByRole('button', { name: '添加到当前分类', exact: true }).count(), 0);
    await page.getByRole('button', { name: '添加资料目录', exact: true }).click();
    await page.getByText('扫描完成：2 个不同文件，3 个文件位置。', { exact: true }).waitFor();
    assert.equal(await page.getByText('0 MB 复制空间', { exact: true }).count(), 1);
    let indexed = await page.evaluate(() => window.qishiDesktop.knowledge.listFiles());
    assert.equal(indexed.total, 2);
    const originalId = indexed.files.find(file => file.extension === 'pdf').id;
    await page.getByRole('textbox', { name: '搜索已索引文件', exact: true }).fill('备份');
    await page.getByText('共 1 个不同文件匹配搜索（按内容去重）', { exact: true }).waitFor();
    await page.getByRole('textbox', { name: '搜索已索引文件', exact: true }).fill('');
    await page.getByText('共 2 个不同文件（按内容去重）', { exact: true }).waitFor();
    for (const width of [1440, 1060]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.locator('.knowledge-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
      await page.screenshot({ path: path.join(output, `library-${width}.png`), fullPage: true });
    }
    fs.renameSync(path.join(source, '半导体.pdf'), path.join(source, '移动后的课件.pdf'));
    fs.unlinkSync(path.join(source, '同内容备份.pdf'));
    fs.writeFileSync(path.join(source, '笔记.md'), 'changed-notes');
    await page.getByRole('button', { name: '重新扫描', exact: true }).click();
    await page.getByText('扫描完成：2 个不同文件，2 个文件位置。', { exact: true }).waitFor();
    indexed = await page.evaluate(() => window.qishiDesktop.knowledge.listFiles());
    assert.equal(indexed.files.find(file => file.extension === 'pdf').id, originalId);
    assert.equal(indexed.files.find(file => file.extension === 'pdf').filename, '移动后的课件.pdf');
    await page.getByRole('button', { name: '暂停', exact: true }).click();
    await page.getByRole('button', { name: '恢复', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '重新扫描', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '恢复', exact: true }).click();
    await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
    await page.getByRole('button', { name: '资料库设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'AI 与应用设置', exact: true });
    await dialog.getByText('0 MB 复制空间', { exact: true }).waitFor();
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.screenshot({ path: path.join(output, 'settings.png'), fullPage: true });
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Local Copy · 本地副本', exact: true }).click();
    await page.locator('.materials-view').waitFor();
    assert.equal(await page.getByRole('button', { name: '添加到当前分类', exact: true }).count(), 1);
    await application.close(); application = null;

    page = await launch();
    await page.getByText('共 2 个不同文件（按内容去重）', { exact: true }).waitFor();
    fs.unlinkSync(path.join(source, '笔记.md'));
    await page.getByRole('button', { name: '重新扫描', exact: true }).click();
    await page.getByText('扫描完成：1 个不同文件，1 个文件位置。', { exact: true }).waitFor();
    await page.getByRole('button', { name: '移除索引', exact: true }).click();
    await page.getByText('尚未添加资料目录。选择现有文件夹即可开始索引。', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.qishiDesktop.knowledge.listFiles())).total, 0);
    assert.equal(fs.readFileSync(path.join(source, '移动后的课件.pdf'), 'utf8'), 'synthetic-course');
    assert.deepEqual(errors, []);
    await application.close(); application = null;
    const db = new DatabaseSync(path.join(data, 'qishi-knowledge.sqlite'), { readOnly: true });
    try { assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok'); assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0); }
    finally { db.close(); }
    const collect = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? collect(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
    assert(!collect(data).some(file => /\.(pdf|md|docx|pptx|txt)$/i.test(file)), 'No source files copied to app data');
    console.log('PASS: real Electron + preload + SQLite; add/scan/search/dedupe/edit/move/delete/pause/remove/restart; Local Copy and settings; no file copying; 1440/1060 screenshots');
  } finally { if (application) await application.close(); }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

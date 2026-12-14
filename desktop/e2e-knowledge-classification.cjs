const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const events = require('node:events');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { pdfFixture } = require('./knowledge-parser-fixtures.cjs');

async function verify() {
  const output = path.resolve(__dirname, '../work/knowledge-classification-e2e'); fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')), data = path.join(root, 'user-data'), source = path.join(root, '大学资料');
  fs.mkdirSync(data); fs.mkdirSync(source);
  const originals = { 'course.pdf': pdfFixture(), 'notes.md': Buffer.from('# 课堂笔记\n晶体结构的学习记录。\n全文保留标记_不应展示'),
    'failure.txt': Buffer.from('用于测试失败重试的文件') };
  for (const [name, bytes] of Object.entries(originals)) fs.writeFileSync(path.join(source, name), bytes);
  const requests = []; let failNext = false;
  const server = http.createServer(async (request, response) => {
    let raw = ''; for await (const bytes of request) raw += bytes;
    const body = JSON.parse(raw); requests.push(body);
    if (failNext) { failNext = false; response.writeHead(503); response.end('fixture server unavailable'); return; }
    const input = JSON.parse(body.messages[1].content);
    const result = { category: input.totalPages === 2 ? 'courseware' : 'notes', confidence: 0.86, rationale: '片段展示了教学材料。',
      evidence: [{ pageNumber: input.chunks[0].pageNumber, quote: input.chunks[0].text.slice(0, 12) }] };
    response.end(JSON.stringify({ model: `${body.model}-resolved`, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] }));
  });
  server.listen(0, '127.0.0.1'); await events.once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow,dialog}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    BrowserWindow.prototype.show=function(){};
    const loadFile=BrowserWindow.prototype.loadFile;
    BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return loadFile.apply(this,args);};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(source)}]});
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  let application, currentPage; const errors = [];
  const launch = async (configure = false) => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    const page = await application.firstWindow(); page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
    currentPage = page;
    // Existing time-based course review can cover the navigation during evening test runs.
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), async button => { await button.click(); });
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.knowledge?.classifyFile));
    if (configure) await page.evaluate(endpoint => window.qishiDesktop.saveAiConfig({ endpoint, model: 'fixture-model', apiKey: '' }), endpoint);
    await page.getByRole('button', { name: '资料库', exact: true }).first().click();
    await page.getByRole('button', { name: 'Indexed Folder · 外部资料库', exact: true }).click();
    return page;
  };
  try {
    let page = await launch(true);
    await page.getByRole('button', { name: '添加资料目录', exact: true }).click();
    await page.getByText('共 3 个不同文件（按内容去重）', { exact: true }).waitFor();
    const row = name => page.locator('.knowledge-files > li').filter({ hasText: name });
    for (const name of Object.keys(originals)) {
      await row(name).getByRole('button', { name: '解析文本', exact: true }).click();
      await row(name).locator('.knowledge-parse-status.completed').waitFor();
    }
    assert.equal(requests.length, 0, 'No automatic AI calls after indexing/parsing');
    assert.match(await page.locator('.knowledge-ai-disclosure').textContent(), /127\.0\.0\.1.*fixture-model/);
    await row('course.pdf').getByRole('button', { name: 'AI 分类', exact: true }).click();
    await row('course.pdf').getByText('AI 建议：课件 · 待确认', { exact: true }).waitFor();
    await row('course.pdf').getByRole('button', { name: '确认建议', exact: true }).click();
    await row('course.pdf').getByText('已确认：课件', { exact: true }).waitFor();
    await row('course.pdf').getByLabel('手动类别', { exact: true }).selectOption('reference');
    await row('course.pdf').getByRole('button', { name: '保存类别', exact: true }).click();
    await row('course.pdf').getByText('已确认：参考资料', { exact: true }).waitFor();
    await row('course.pdf').locator('summary').filter({ hasText: '查看分类依据' }).click();
    await row('course.pdf').getByText(/First page/).waitFor();
    const files = await page.evaluate(() => window.qishiDesktop.knowledge.listFiles()), pdf = files.files.find(file => file.filename === 'course.pdf');
    assert.equal((await page.evaluate(hash => window.qishiDesktop.knowledge.classifyFile(hash), pdf.hash)).status, 'completed');
    assert.equal(requests.length, 1, 'Repeated requests use cache');
    await row('notes.md').getByRole('button', { name: 'AI 分类', exact: true }).click();
    await row('notes.md').getByText('AI 建议：笔记 · 待确认', { exact: true }).waitFor();
    assert.equal(await page.getByText('全文保留标记_不应展示', { exact: false }).count(), 0);
    failNext = true;
    await row('failure.txt').getByRole('button', { name: 'AI 分类', exact: true }).click();
    await row('failure.txt').getByText('分类失败', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.qishiDesktop.knowledge.listFiles())).total, 3);
    await row('failure.txt').getByRole('button', { name: '重试分类', exact: true }).click();
    await row('failure.txt').getByText('分类完成', { exact: true }).waitFor();
    await page.evaluate(endpoint => window.qishiDesktop.saveAiConfig({ endpoint, model: 'fixture-model-v2', apiKey: '' }), endpoint);
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    await page.getByText(/当前 AI 接口.*fixture-model-v2/).waitFor();
    await row('course.pdf').getByRole('button', { name: 'AI 分类', exact: true }).click();
    await page.waitForFunction(async hash => {
      const view = await window.qishiDesktop.knowledge.getClassification(hash);
      return view.suggestion?.status === 'completed' && view.suggestion.modelVersion === 'fixture-model-v2';
    }, pdf.hash);
    assert.equal((await page.evaluate(hash => window.qishiDesktop.knowledge.getClassification(hash), pdf.hash)).review.category, 'reference');
    assert.equal(requests.length, 5); assert(requests.every(body => !JSON.stringify(body).includes(source)));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await row('course.pdf').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('.knowledge-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    // Electron's capture API can wake the hidden window without showing it on the user's desktop.
    const capture = await application.evaluate(async ({ BrowserWindow }) => {
      const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      return image.toPNG().toString('base64');
    });
    fs.writeFileSync(path.join(output, 'classification-1440.png'), Buffer.from(capture, 'base64'));
    await page.setViewportSize({ width: 1060, height: 900 });
    assert.equal(await page.locator('.knowledge-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.getByRole('button', { name: '资料库设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'AI 与应用设置', exact: true });
    await dialog.getByText('已确认：参考资料', { exact: true }).waitFor();
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    await application.close(); application = null;
    page = await launch(); await row('course.pdf').getByText('已确认：参考资料', { exact: true }).waitFor();
    assert.equal(requests.length, 5, 'Restart does not submit classification');
    await row('course.pdf').getByRole('button', { name: '清除人工类别', exact: true }).click();
    await row('course.pdf').getByText('AI 建议：课件 · 待确认', { exact: true }).waitFor();
    await page.getByRole('button', { name: '移除索引', exact: true }).click();
    await page.getByText('尚未添加资料目录。选择现有文件夹即可开始索引。', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(hash => window.qishiDesktop.knowledge.getClassification(hash), pdf.hash), { suggestion: null, review: null });
    for (const [name, bytes] of Object.entries(originals)) assert.deepEqual(fs.readFileSync(path.join(source, name)), bytes);
    assert.deepEqual(errors, []); await application.close(); application = null;
    const allFiles = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? allFiles(path.join(directory, entry.name)) : [entry.name]);
    assert(!allFiles(data).some(name => /\.(pdf|docx|pptx|md|txt)$/i.test(name)), 'No raw document copies');
    console.log('PASS: real Electron parse/classify IPC + local mock AI; statuses/evidence, confirmation/correction, hash cache, model change, failure/retry, restart, no auto uploads, no source copies/writes; screenshot and layout bounds');
  } catch (error) {
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ message: error.message, errors,
      url: currentPage?.url(), html: await currentPage?.content().catch(() => '') }, null, 2));
    throw error;
  } finally {
    if (application) await application.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

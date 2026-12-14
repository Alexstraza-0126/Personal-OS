const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const events = require('node:events');
const { createHash } = require('node:crypto');

const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { pdfFixture } = require('./knowledge-parser-fixtures.cjs');

async function verify() {
  const real = false;
  const output = path.resolve(__dirname, real ? '../work/knowledge-analysis-real-e2e' : '../work/knowledge-analysis-e2e'); fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')), data = path.join(root, 'user-data'); fs.mkdirSync(data);
  const source = path.join(root, '星光场与磁性物理');
  if (!real) { fs.mkdirSync(source); fs.writeFileSync(path.join(source, 'lecture.pdf'), pdfFixture()); fs.writeFileSync(path.join(source, 'notes.md'), '# 笔记\n磁畴结构与物理课堂笔记。'); fs.writeFileSync(path.join(source, 'failure.txt'), '磁畴 失败隔离测试'); }
  const names = ['lecture.pdf', 'notes.md', 'failure.txt'];
  const originals = names.map(name => { const filename = path.join(source, name), bytes = fs.readFileSync(filename); return { name, hash: createHash('sha256').update(bytes).digest('hex'), mtime: fs.statSync(filename).mtimeMs }; });
  const budgetPath = path.resolve(__dirname, '../work/knowledge-k2-5/real-request-budget.json');
  const requests = []; let failNext = false, server;
  let courses = [{ id: 'magnetism', name: '星光场与磁性物理', teacher: '', day: 1, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [1], location: '', weeks: '1周', tone: 'blue' }], ai;
  {
    server = http.createServer(async (request, response) => {
      let raw = ''; for await (const chunk of request) raw += chunk; const body = JSON.parse(raw), input = JSON.parse(body.messages[1].content); requests.push(input);
      if (failNext) { failNext = false; response.writeHead(503); response.end('fixture unavailable'); return; }
      const result = { category: input.filename.endsWith('.md') ? 'note' : 'lecture_slide', confidence: 0.9, courseName: '星光场与磁性物理', subject: '物理', title: input.title.slice(0, 300), language: 'zh',
        hasAssignment: true, hasSolution: false, hasExercises: true, assignmentCandidatePages: [input.sampledPages.at(-1)], evidence: [{ pageNumber: input.chunks[0].pageNumber, quote: input.chunks[0].text.slice(0, 18) }] };
      response.end(JSON.stringify({ model: 'fixture-resolved', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] }));
    });
    server.listen(0, '127.0.0.1'); await events.once(server, 'listening'); ai = { endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: 'fixture-model', encryptedKey: '' };
  }
  // Only synthetic courses and the loopback fixture server are used.
  fs.writeFileSync(path.join(data, 'qishi-state.json'), JSON.stringify({ ai, courses }));
  const bootstrap = path.join(root, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow,dialog,net,shell}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__analysisRequests=[];global.__openedSources=[];global.__analysisDiagnostics=[];
    const fetch=net.fetch.bind(net);net.fetch=async(url,options)=>{
      const body=JSON.parse(options.body),input=JSON.parse(body.messages[1].content);
      if(${real} && (new URL(url).origin!=='https://api.deepseek.com'||!${JSON.stringify(names)}.includes(input.filename)||input.sampledCharacters>14400))throw new Error('Outside authorized verification scope');
      if(${real}){const fs=require('node:fs'),budget=JSON.parse(fs.readFileSync(${JSON.stringify(budgetPath)},'utf8'));if(budget.used>=budget.limit)throw new Error('Authorized total request limit reached');budget.used++;fs.writeFileSync(${JSON.stringify(budgetPath)},JSON.stringify(budget));}
      if(!body.messages[0].content.includes('独立的课程文档分析器'))throw new Error('Unexpected AI operation');
      if(global.__analysisRequests.length>=4)throw new Error('Real verification request budget exceeded');
      global.__analysisRequests.push({sampledPages:input.sampledPages,sampledCharacters:input.sampledCharacters,stage:input.stage,filename:input.filename});
      const response=await fetch(url,options);
      if(${real}&&response.ok){try{const envelope=await response.clone().json(),result=JSON.parse(envelope.choices[0].message.content);
        global.__analysisDiagnostics.push({keys:Object.keys(result),category:result.category,confidenceType:typeof result.confidence,confidence:result.confidence,
          courseNameType:typeof result.courseName,subjectType:typeof result.subject,titleLength:result.title?.length,languageType:typeof result.language,
          hasAssignmentType:typeof result.hasAssignment,hasSolutionType:typeof result.hasSolution,hasExercisesType:typeof result.hasExercises,
          candidates:result.assignmentCandidatePages,evidence:Array.isArray(result.evidence)?result.evidence.map(item=>({page:item.pageNumber,length:item.quote?.length,
            exact:input.chunks.some(chunk=>chunk.pageNumber===item.pageNumber&&typeof item.quote==='string'&&chunk.text.includes(item.quote)),
            whitespace:input.chunks.some(chunk=>chunk.pageNumber===item.pageNumber&&typeof item.quote==='string'&&chunk.text.replace(/\\s+/g,' ').includes(item.quote.replace(/\\s+/g,' ')))})):null});
      }catch{global.__analysisDiagnostics.push({responseFormat:'invalid'});}}
      return response;
    };
    const actualOpen=shell.openPath.bind(shell);shell.openPath=async target=>{global.__openedSources.push(target);return ${real ? 'actualOpen(target)' : "''"};};
    BrowserWindow.prototype.show=function(){};
    const loadFile=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return loadFile.apply(this,args);};
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(source)}]});
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  let application; const errors = [], observed = [];
  const launch = async () => {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
    application = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    const page = await application.firstWindow(); page.setDefaultTimeout(real ? 90000 : 60000); page.on('pageerror', error => errors.push(error.message));
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), async button => { await button.click(); });
    await page.waitForFunction(() => Boolean(window.qishiDesktop?.knowledge?.analyzeFile));

    await page.getByRole('button', { name: '资料库', exact: true }).first().click(); await page.getByRole('button', { name: 'Indexed Folder · 外部资料库', exact: true }).click(); return page;
  };
  try {
    let page = await launch();
    const row = name => page.locator('.knowledge-files > li').filter({ hasText: name });
    await page.getByRole('button', { name: '添加资料目录', exact: true }).click();
    for (const name of names) {
      await row(name).getByRole('button', { name: '解析文本', exact: true }).click(); await row(name).locator('.knowledge-parse-status.completed').waitFor();
    }
    assert.equal((await application.evaluate(() => global.__analysisRequests)).length, 0, 'No AI on scan/parse');
    const courseBefore = await page.evaluate(() => window.qishiDesktop.loadState()).catch(() => null);
    for (const name of names.slice(0, real && process.env.KNOWLEDGE_REAL_VERIFY_LIMIT === '1' ? 1 : 2)) {
      const file = (await page.evaluate(() => window.qishiDesktop.knowledge.listFiles())).files.find(file => file.filename === name);
      await row(name).getByRole('button', { name: '分析此文件', exact: true }).click();
      await row(name).locator('.knowledge-analysis-status').filter({ hasText: /^(已分析|分析失败)$/ }).waitFor();
      const settled=await page.evaluate(hash=>window.qishiDesktop.knowledge.getDocumentProfile(hash),file.hash);
      assert.equal(settled.analysis.status,'completed',settled.analysis.errorMessage||'Document analysis failed');
      await row(name).locator('.knowledge-analysis-status').filter({ hasText: '已分析' }).waitFor();
      const profile = await page.evaluate(hash => window.qishiDesktop.knowledge.getDocumentProfile(hash), file.hash);
      assert(profile.analysis.profile); assert(profile.category); assert(profile.course.courseName);
      observed.push({ filename: name, category: profile.category, course: profile.course, confidence: profile.analysis.profile.confidence,
        sampledPages: profile.analysis.sampledPages, sampledCharacters: profile.analysis.sampledCharacters, passes: profile.analysis.passes,
        hasAssignment: profile.analysis.profile.hasAssignment, hasSolution: profile.analysis.profile.hasSolution, hasExercises: profile.analysis.profile.hasExercises,
        assignmentCandidatePages: profile.analysis.profile.assignmentCandidatePages });
      assert(!await row(name).locator('.knowledge-document-profile').textContent().then(text => /置信度：[01]\.\d/.test(text)));
    }
    const first = row(names[0]); await first.getByLabel('修正资料类别', { exact: true }).selectOption('note');
    await first.getByLabel('修正关联课程', { exact: true }).fill('半导体物理'); await first.getByRole('button', { name: '保存资料修正', exact: true }).click();
    await first.getByText('类别：笔记', { exact: true }).waitFor(); await first.getByText('课程：半导体物理 · 人工关联', { exact: true }).waitFor();
    const count = (await application.evaluate(() => global.__analysisRequests)).length;
    await page.getByRole('button', { name: '重新扫描', exact: true }).click(); await first.getByText('类别：笔记', { exact: true }).waitFor();
    await first.getByRole('button', { name: '分析此文件', exact: true }).click(); await page.getByText('已复用当前文件与版本的分析结果。', { exact: true }).waitFor();
    assert.equal((await application.evaluate(() => global.__analysisRequests)).length, count);
    if (!real) {
      failNext = true; await row('failure.txt').getByRole('button', { name: '分析此文件', exact: true }).click(); await row('failure.txt').getByText('分析失败', { exact: true }).waitFor();
      await row('failure.txt').locator('.knowledge-parse-status.completed').waitFor();
    }
    const search = page.getByRole('region', { name: '本地正文检索', exact: true }); await search.getByLabel('正文关键词', { exact: true }).fill('磁畴');
    await search.getByRole('button', { name: '搜索正文', exact: true }).click(); await search.locator('.knowledge-search-count').filter({ hasText: /找到 [1-9]\d* 个命中页/ }).waitFor();
    await search.getByRole('button', { name: '查看来源', exact: true }).first().click();
    await search.getByText('已打开原文件；请在默认应用中按所示页码或文本位置定位。', { exact: true }).first().waitFor();
    assert((await application.evaluate(() => global.__openedSources)).every(target => target.startsWith(source + path.sep)));
    await page.setViewportSize({ width: 1440, height: 1000 }); await first.scrollIntoViewIfNeeded();
    assert.equal(await page.locator('.knowledge-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    const capture = await application.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output, 'analysis-1440.png'), Buffer.from(capture, 'base64'));
    await page.setViewportSize({ width: 1060, height: 900 }); assert.equal(await page.locator('.knowledge-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    const requestMetadata = await application.evaluate(() => global.__analysisRequests);
    if (courseBefore) { const after = await page.evaluate(() => window.qishiDesktop.loadState()); assert.deepEqual(after.courses, courseBefore.courses); }
    assert.deepEqual(errors, []); await application.close(); application = null; page = await launch();
    await row(names[0]).getByText('类别：笔记', { exact: true }).waitFor(); assert.equal((await application.evaluate(() => global.__analysisRequests)).length, 0, 'Restart does not call AI');
    await application.close(); application = null;
    for (const original of originals) { const filename = path.join(source, original.name); assert.equal(createHash('sha256').update(fs.readFileSync(filename)).digest('hex'), original.hash); assert.equal(fs.statSync(filename).mtimeMs, original.mtime); }
    const allFiles = directory => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? allFiles(path.join(directory, entry.name)) : [entry.name]);
    assert(!allFiles(data).some(name => /\.(pdf|docx|pptx|md|txt)$/i.test(name)));
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ real, source, observed, requests: requestMetadata, verifiedFiles: originals.map(file => file.name), noCopies: true, originalsUnchanged: true }, null, 2));
    fs.rmSync(path.join(output, 'failure.json'), { force: true });
    console.log(`PASS: Electron ${real ? 'user-authorized real folder + configured AI + actual OS source opening' : 'synthetic course folder + local mock AI'}; parse/analyze/category/course/status/confidence, manual override/rescan/cache/restart, 磁畴 search, citation source, bounded requests, no source copies/writes; ${requestMetadata.length} requests`);
  } catch (error) {
    let diagnostics = [];
    if (application) { try { diagnostics = await Promise.resolve(application.evaluate(() => global.__analysisDiagnostics)); } catch { /* Diagnostics never affect cleanup. */ } }
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ message: error.message, errors, diagnostics }, null, 2)); throw error;
  }
  finally {
    if (application) await application.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (real) { assert.equal(path.dirname(path.resolve(root)), output); assert(path.basename(root).startsWith('fixture-')); fs.rmSync(root, { recursive: true, force: true }); }
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

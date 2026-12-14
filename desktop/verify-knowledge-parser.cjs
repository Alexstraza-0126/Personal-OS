const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { pdfFixture, docxFixture, pptxFixture, officeZip } = require('./knowledge-parser-fixtures.cjs');

void (async () => {
const runtime = path.resolve(__dirname, '../work/knowledge-parser-runtime');
const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs');
await buildKnowledgeRuntime(runtime);
const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
const runtimeOptions = { parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs') };

async function fixture(run, executeDocument) {
  const workspace = path.resolve(__dirname, '../work/knowledge-parser-tests'); fs.mkdirSync(workspace, { recursive: true });
  const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, 'source'), data = path.join(root, 'data');
  fs.mkdirSync(source); fs.mkdirSync(data);
  const filename = path.join(data, 'knowledge.sqlite');
  const manager = new KnowledgeManager(filename, { ...runtimeOptions, executeDocument });
  const add = async (name, content) => {
    fs.writeFileSync(path.join(source, name), content);
    const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
    return manager.listFiles().files.find(file => file.filename === name);
  };
  try { await run({ manager, source, data, filename, add }); }
  finally { await manager.close(); assert.equal(path.dirname(root), workspace); fs.rmSync(root, { recursive: true, force: true }); }
}
async function parsed(manager, file) {
  const status = manager.parseFile(file.hash); assert.equal(status.status, 'pending');
  await manager.whenIdle(); return manager.getDocumentContent(file.hash);
}
void test('PDF real page count, metadata title and page text are persisted without source writes/copies', () => fixture(async ({ manager, add, source, data }) => {
  const bytes = pdfFixture(), file = await add('course.pdf', bytes), stat = fs.statSync(file.path);
  const content = await parsed(manager, file);
  assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
  assert.equal(content.title, 'Parser fixture title'); assert.equal(content.pageCount, 2);
  assert.match(manager.getPageText(file.hash, 1), /First page text/); assert.match(manager.getPageText(file.hash, 2), /Second page text/);
  assert.equal(manager.getPageText(file.hash, 3), null);
  assert.deepEqual(fs.readFileSync(file.path), bytes); assert.equal(fs.statSync(file.path).mtimeMs, stat.mtimeMs);
  assert.deepEqual(fs.readdirSync(source), ['course.pdf']); assert.deepEqual(fs.readdirSync(data).sort(), ['knowledge.sqlite', 'knowledge.sqlite-shm', 'knowledge.sqlite-wal']);
}));
void test('DOCX title, paragraphs, entities, tabs, line breaks and table text', () => fixture(async ({ manager, add }) => {
  const file = await add('notes.docx', docxFixture()), content = await parsed(manager, file);
  assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
  assert.equal(content.title, '半导体笔记'); assert.equal(content.pageCount, 1);
  assert.equal(content.pages[0].text, '第一段：半导体 & 电路\n第二段\t重点\n换行\n表格文字');
}));
void test('PPTX preserves presentation order instead of slide filename order', () => fixture(async ({ manager, add }) => {
  const file = await add('slides.pptx', pptxFixture()), content = await parsed(manager, file);
  assert.equal(content.status, 'completed', JSON.stringify(manager.getStatus(file.hash)));
  assert.equal(content.pageCount, 2); assert.equal(content.pages[0].text, '第一张：能带理论'); assert.equal(content.pages[1].text, '第二张：总结');
}));
void test('TXT and MD preserve Unicode text; UTF-16 BOM is supported', () => fixture(async ({ manager, add }) => {
  for (const [name, bytes, expected, type] of [
    ['notes.txt', Buffer.from('中文\r\n正文'), '中文\r\n正文', 'txt'],
    ['notes.md', Buffer.from('# 标题\n**内容**'), '# 标题\n**内容**', 'markdown'],
    ['utf16.txt', Buffer.concat([Buffer.from([255, 254]), Buffer.from('Unicode 文本', 'utf16le')]), 'Unicode 文本', 'txt'],
  ]) {
    const file = await add(name, bytes), content = await parsed(manager, file);
    assert.equal(content.status, 'completed'); assert.equal(content.parserType, type); assert.equal(content.pages[0].text, expected);
  }
}));
void test('same hash dedupes completed and concurrent requests; DB pages are generated once', () => fixture(async ({ manager, add, source, filename }) => {
  const file = await add('course.pdf', pdfFixture()); fs.writeFileSync(path.join(source, 'duplicate.pdf'), pdfFixture());
  await manager.scanFolder(manager.listFolders()[0].id); assert.equal(manager.listFiles().total, 1);
  manager.parseFile(file.hash); const second = manager.parseFile(file.hash); assert(['pending', 'processing'].includes(second.status));
  await manager.whenIdle(); const before = manager.getDocumentContent(file.hash); assert.equal(manager.parseFile(file.hash).status, 'completed');
  await manager.whenIdle(); assert.deepEqual(manager.getDocumentContent(file.hash), before);
  const db = new DatabaseSync(filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_documents').get().count, 1); assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_document_pages').get().count, 2); }
  finally { db.close(); }
}));
void test('password-encrypted PDF and malformed Office files fail without removing index', () => fixture(async ({ manager, add }) => {
  const encrypted = await add('encrypted.pdf', pdfFixture(['secret page'], true)); await parsed(manager, encrypted);
  assert.equal(manager.getStatus(encrypted.hash).status, 'failed'); assert.equal(manager.getStatus(encrypted.hash).errorCode, 'ENCRYPTED_PDF');
  for (const name of ['bad.pdf', 'bad.docx', 'bad.pptx']) {
    const file = await add(name, Buffer.from(`broken-${name}`)); await parsed(manager, file);
    assert.equal(manager.getStatus(file.hash).status, 'failed'); assert.equal(manager.getDocumentContent(file.hash).pages.length, 0);
  }
  assert.equal(manager.listFiles().total, 4);
}));
void test('changed source hash is rejected; rescan removes old derived pages and permits new parse', () => fixture(async ({ manager, add }) => {
  const file = await add('notes.txt', 'first'); fs.writeFileSync(file.path, 'other'); await parsed(manager, file);
  assert.equal(manager.getStatus(file.hash).errorCode, 'SOURCE_CHANGED'); assert.equal(manager.listFiles().total, 1);
  await manager.scanFolder(manager.listFolders()[0].id); assert.equal(manager.getStatus(file.hash), null);
  const next = manager.listFiles().files[0]; assert.equal((await parsed(manager, next)).pages[0].text, 'other');
}));
void test('duplicate path fallback, rename cache reuse, index removal cascades extracted text', () => fixture(async ({ manager, add, source, filename }) => {
  const file = await add('a.txt', 'same'); fs.writeFileSync(path.join(source, 'b.txt'), 'same'); await manager.scanFolder(manager.listFolders()[0].id);
  fs.unlinkSync(file.path); const content = await parsed(manager, file); assert.equal(content.status, 'completed');
  fs.renameSync(path.join(source, 'b.txt'), path.join(source, 'renamed.txt')); await manager.scanFolder(manager.listFolders()[0].id);
  assert.equal(manager.getStatus(file.hash).status, 'completed');
  await manager.removeFolder(manager.listFolders()[0].id); assert.equal(manager.getDocumentContent(file.hash), null);
  assert.equal(fs.readFileSync(path.join(source, 'renamed.txt'), 'utf8'), 'same');
  const db = new DatabaseSync(filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_document_pages').get().count, 0); assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0); }
  finally { db.close(); }
}));
void test('page persistence is atomic; DB write failure marks job failed and retry succeeds', () => fixture(async ({ manager, add, filename }) => {
  const file = await add('course.pdf', pdfFixture()), db = new DatabaseSync(filename);
  try {
    db.exec("CREATE TRIGGER fail_page BEFORE INSERT ON knowledge_document_pages WHEN NEW.page_number=2 BEGIN SELECT RAISE(ABORT,'injected page failure'); END;");
    await parsed(manager, file); assert.equal(manager.getStatus(file.hash).status, 'failed');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_document_pages').get().count, 0); assert.equal(manager.listFiles().total, 1);
    db.exec('DROP TRIGGER fail_page'); assert.equal((await parsed(manager, file)).status, 'completed');
  } finally { db.close(); }
}));
void test('queue exposes processing, serializes jobs, discards late results after index removal', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; }); let running = 0, max = 0;
  await fixture(async ({ manager, add }) => {
    const file = await add('notes.txt', 'notes'); manager.parseFile(file.hash); await new Promise(resolve => setImmediate(resolve));
    assert.equal(manager.getStatus(file.hash).status, 'processing');
    const other = await add('other.txt', 'other'); manager.parseFile(other.hash); assert.equal(manager.getStatus(other.hash).status, 'pending');
    await manager.removeFolder(manager.listFolders()[0].id); release(); await manager.whenIdle();
    assert.equal(manager.getStatus(file.hash), null); assert.equal(manager.listFiles().total, 0); assert.equal(max, 1);
  }, async file => {
    running++; max = Math.max(max, running); await wait; running--;
    return { fileHash: file.hash, title: 'test', parserType: 'txt', status: 'completed', pageCount: 1, pages: [{ pageNumber: 1, text: 'text' }] };
  });
});
void test('v1 migration, completed cache restart, interrupted processing recovery', () => fixture(async ({ manager, add, filename }) => {
  const file = await add('notes.txt', 'notes'); await manager.close();
  let db = new DatabaseSync(filename); db.exec('DROP TABLE knowledge_document_pages; DROP TABLE knowledge_documents; PRAGMA user_version=1;'); db.close();
  let reopened = new KnowledgeManager(filename, runtimeOptions);
  try {
    assert.equal(reopened.listFiles().total, 1); await parsed(reopened, file);
  } finally { await reopened.close(); }
  db = new DatabaseSync(filename); assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
  db.exec("DELETE FROM knowledge_document_pages; UPDATE knowledge_documents SET status='processing',page_count=0;"); db.close();
  reopened = new KnowledgeManager(filename, runtimeOptions);
  try { await reopened.whenIdle(); assert.equal(reopened.getStatus(file.hash).status, 'completed'); }
  finally { await reopened.close(); }
  reopened = new KnowledgeManager(filename, runtimeOptions);
  try { const before = reopened.getDocumentContent(file.hash); assert.equal(reopened.parseFile(file.hash).status, 'completed'); assert.deepEqual(reopened.getDocumentContent(file.hash), before); }
  finally { await reopened.close(); }
}));
void test('Office XML declarations and invalid query inputs fail without partial data', () => fixture(async ({ manager, add }) => {
  const file = await add('entity.docx', officeZip({ 'word/document.xml': '<!DOCTYPE test [<!ENTITY e "text">]><w:document xmlns:w="test"><w:p>&e;</w:p></w:document>' }));
  await parsed(manager, file); assert.equal(manager.getStatus(file.hash).status, 'failed'); assert.equal(manager.listFiles().total, 1);
  assert.throws(() => manager.parseFile('invalid'), /hash/); assert.throws(() => manager.getPageText(file.hash, 0), /页码/);
}));
void test('close cancels an active Worker, persists pending status and recovers on restart', () => fixture(async ({ manager, add, filename, data }) => {
  const file = await add('notes.txt', 'notes'); await manager.close();
  const workerPath = path.join(data, 'waiting-worker.cjs'); fs.writeFileSync(workerPath, 'setInterval(() => {}, 1000);');
  const interrupted = new KnowledgeManager(filename, { parserWorkerPath: workerPath });
  interrupted.parseFile(file.hash); await new Promise(resolve => setImmediate(resolve));
  assert.equal(interrupted.getStatus(file.hash).status, 'processing');
  const started = Date.now(); await interrupted.close(); assert(Date.now() - started < 5000);
  const db = new DatabaseSync(filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT status FROM knowledge_documents').get().status, 'pending'); }
  finally { db.close(); }
  const resumed = new KnowledgeManager(filename, runtimeOptions);
  try { await resumed.whenIdle(); assert.equal(resumed.getStatus(file.hash).status, 'completed'); }
  finally { await resumed.close(); }
}));
void test('Worker failure and invalid results never produce pages or remove indexed files', async () => {
  await fixture(async ({ manager, add, filename, data }) => {
    const file = await add('notes.txt', 'notes'); await manager.close();
    const workerPath = path.join(data, 'broken-worker.cjs'); fs.writeFileSync(workerPath, 'throw new Error("test worker crash");');
    const broken = new KnowledgeManager(filename, { parserWorkerPath: workerPath });
    try {
      await parsed(broken, file); assert.equal(broken.getStatus(file.hash).errorCode, 'WORKER_FAILED'); assert.equal(broken.listFiles().total, 1);
    } finally { await broken.close(); }
  });
  await fixture(async ({ manager, add }) => {
    const file = await add('notes.txt', 'notes'); await parsed(manager, file);
    assert.equal(manager.getStatus(file.hash).errorCode, 'INVALID_RESULT'); assert.equal(manager.getDocumentContent(file.hash).pages.length, 0);
  }, async file => ({ fileHash: file.hash, parserType: 'txt', title: 'bad result', status: 'completed', pageCount: 2, pages: [{ pageNumber: 1, text: 'partial' }] }));
});
void test('PDF text extraction runs from shipped assets without installed parser dependencies', () => fixture(async ({ manager, add, filename }) => {
  const file = await add('portable.pdf', pdfFixture(['portable PDF text'])); await manager.close();
  const standalone = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-parser-runtime-'));
  fs.copyFileSync(path.join(runtime, 'knowledge-parser-worker.cjs'), path.join(standalone, 'knowledge-parser-worker.cjs'));
  fs.cpSync(path.join(runtime, 'pdfjs'), path.join(standalone, 'pdfjs'), { recursive: true });
  const portable = new KnowledgeManager(filename, { parserWorkerPath: path.join(standalone, 'knowledge-parser-worker.cjs') });
  try { const content = await parsed(portable, file); assert.equal(content.status, 'completed'); assert.match(content.pages[0].text, /portable PDF text/); }
  finally {
    await portable.close(); assert.equal(path.dirname(standalone), path.resolve(os.tmpdir()));
    assert(path.basename(standalone).startsWith('qishi-parser-runtime-')); fs.rmSync(standalone, { recursive: true, force: true });
  }
}));
})().catch(error => { console.error(error); process.exitCode = 1; });

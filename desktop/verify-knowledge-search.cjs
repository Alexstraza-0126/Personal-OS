const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { docxFixture } = require('./knowledge-parser-fixtures.cjs');

void (async () => {
const runtime = path.resolve(__dirname, '../work/knowledge-search-runtime');
const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs'); await buildKnowledgeRuntime(runtime);
const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
const defaults = { searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs') };

async function fixture(run, extra = {}) {
  const workspace = path.resolve(__dirname, '../work/knowledge-search-tests'); fs.mkdirSync(workspace, { recursive: true });
  const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, 'source'), data = path.join(root, 'data');
  fs.mkdirSync(source); fs.mkdirSync(data); const database = path.join(data, 'knowledge.sqlite');
  let calls = 0;
  const options = { ...defaults,
    executeDocument: async file => {
      const text = fs.readFileSync(file.locations[0].path, 'utf8');
      if (text === 'broken document') throw new Error('fixture failure');
      const pages = text.split('\f').map((text, index) => ({ pageNumber: index + 1, text }));
      return { fileHash: file.hash, title: '检索测试资料', parserType: 'txt', pageCount: pages.length, status: 'completed', pages };
    },
    classificationProvider: {
      getProfile: async () => ({ key: 'fixture', model: 'fixture', service: 'local-fixture' }),
      classify: async input => { calls++; return { model: 'fixture', result: { category: 'notes', confidence: 0.8, rationale: 'fixture',
        evidence: [{ pageNumber: input.chunks[0].pageNumber, quote: input.chunks[0].text.slice(0, 30) }] } }; },
    }, ...extra,
  };
  let manager = new KnowledgeManager(database, options);
  const ctx = { root, source, data, database, options, get calls() { return calls; }, get manager() { return manager; },
    restart: async () => { await manager.close(); manager = new KnowledgeManager(database, options); },
    add: async (text = '半导体材料的能带理论。 Semiconductor physics.', name = 'notes.txt', parse = true) => {
      fs.writeFileSync(path.join(source, name), text); const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
      const file = manager.listFiles().files.find(item => item.filename === name);
      if (parse) { manager.parseFile(file.hash); await manager.whenIdle(); }
      return file;
    },
    search: (query, options = {}) => manager.searchDocuments({ query, ...options }),
  };
  try { await run(ctx); }
  finally { await manager.close(); assert.equal(path.dirname(path.resolve(root)), workspace); fs.rmSync(root, { recursive: true, force: true }); }
}

void test('distant terms retain independent Unicode offsets and citations', () => fixture(async ctx => {
  const page = '起始词' + '星🌙'.repeat(200) + '\n' + '结尾词 相邻词';
  await ctx.add(page);
  const result = await ctx.search('起始词 结尾词 相邻词');
  assert.equal(result.totalPages, 1);
  const [hit] = result.hits;
  assert.equal(hit.additional.length, 1);
  const [extra] = hit.additional;
  assert.equal(extra.highlights.length, 2);
  assert.notEqual(extra.fragment.fragmentId, hit.fragment.fragmentId);
  assert.equal(extra.snippet, Array.from(page).slice(344).join(''));
  assert.equal((await ctx.search('相邻词 结尾词')).hits[0].additional, undefined);
}));

void test('Chinese trigrams, two-character fallback, English substrings and same-page AND preserve page provenance', () => fixture(async ctx => {
  const file = await ctx.add('半导体材料的能带理论。 Semiconductor physics.\f半导体器件与模拟电路。');
  const full = await ctx.search('半导体'); assert.equal(full.totalPages, 2); assert.equal(full.totalFiles, 1);
  assert.deepEqual(full.hits.map(hit => hit.pageNumber).sort(), [1, 2]); assert(full.hits.every(hit => hit.fileHash === file.hash));
  assert.equal((await ctx.search('能带')).totalPages, 1); assert.equal((await ctx.search('CONDUCTOR')).totalPages, 1);
  assert.equal((await ctx.search('半导体 能带')).hits[0].pageNumber, 1);
  assert.equal((await ctx.search('能带 电路')).totalPages, 0, 'Keywords on different pages are not a hit');
  assert.equal(full.hits[0].parserVersion, 'document-parser-v1'); assert.equal(ctx.calls, 0, 'Search never calls AI');
}));

void test('query operators, quotes, wildcards and HTML are literal data; invalid queries do not become SQL/FTS syntax', () => fixture(async ctx => {
  await ctx.add('literal OR with C++ "quoted" 50%_ <script>alert(1)</script>');
  for (const query of ['OR', 'C++', '"quoted"', '50%_', '<script>']) assert.equal((await ctx.search(query)).totalPages, 1, query);
  assert.equal((await ctx.search('NOT absent')).totalPages, 0);
  const html = await ctx.search('<script>'); assert(html.hits[0].snippet.includes('<script>'));
  for (const query of ['字', 'a', 'x'.repeat(121), '\0test', 'aa bb cc dd ee ff gg hh ii']) await assert.rejects(async () => ctx.search(query));
  for (const invalid of [{ category: 'invalid' }, { offset: -1 }, { limit: 51 }, { folderId: [] }]) await assert.rejects(async () => ctx.search('literal', invalid));
}));

void test('manual category overrides latest completed AI suggestion; unknown differs from unclassified', () => fixture(async ctx => {
  const file = await ctx.add();
  assert.equal((await ctx.search('', { category: 'unclassified' })).totalFiles, 1);
  assert.equal((await ctx.search('', { category: 'unknown' })).totalFiles, 0);
  await ctx.manager.classifyFile(file.hash); await ctx.manager.whenIdle();
  assert.equal((await ctx.search('半导体', { category: 'notes' })).hits[0].categorySource, 'ai');
  await ctx.manager.setFileCategory(file.hash, 'reference');
  assert.equal((await ctx.search('', { category: 'notes' })).totalFiles, 0);
  const manual = (await ctx.search('', { category: 'reference' })).hits[0]; assert.equal(manual.categorySource, 'manual');
  await ctx.manager.setFileCategory(file.hash, 'unknown'); assert.equal((await ctx.search('', { category: 'unknown' })).totalFiles, 1);
  await ctx.manager.clearFileCategory(file.hash); assert.equal((await ctx.search('半导体')).hits[0].category, 'notes');
}));


for (const [first, second] of [['光学', '化学'], ['化学', '光学']]) {
  void test('real TXT fallback follows the selected copy after first indexing ' + first, () => fixture(async ctx => {
    await ctx.manager.listKnowledgeCourses();
    const file = await ctx.add('同内容课程资料', first + '.txt');
    const original = ctx.manager.getDocumentContent(file.hash);
    fs.writeFileSync(path.join(ctx.source, second + '.txt'), '同内容课程资料');
    const root = await ctx.manager.addFolder(ctx.source);
    await ctx.manager.scanFolder(root.id);
    for (const courseName of [second, first]) {
      const [hit] = (await ctx.search('资料', { courseName })).hits;
      assert.equal(hit.filename, courseName + '.txt');
      assert.equal(hit.title, courseName);
      const saved = await ctx.manager.createCitation(hit.source, hit.location);
      assert.equal((await ctx.manager.resolveCitation(saved, hit.location)).file.path, hit.path);
    }
    fs.unlinkSync(path.join(ctx.source, first + '.txt'));
    await ctx.manager.scanFolder(root.id);
    await ctx.restart();
    await ctx.manager.listKnowledgeCourses();
    for (const options of [{ courseName: second }, {}]) {
      const [hit] = (await ctx.search('资料', options)).hits;
      assert.equal(hit.filename, second + '.txt');
      assert.equal(hit.title, second);
      const saved = await ctx.manager.createCitation(hit.source, hit.location);
      assert.equal((await ctx.manager.resolveCitation(saved, hit.location)).file.path, hit.path);
    }
    assert.deepEqual(ctx.manager.getDocumentContent(file.hash), original);
  }, { executeDocument: undefined, parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs'),
    getCourses: async () => [{ name: '化学', id: 'chemistry' }, { name: '光学', id: 'optics' }] }));
}

void test('a supplied document title survives removal of the original copy', () => fixture(async ctx => {
  const file = await ctx.add('同内容课程资料', '光学.txt');
  const folder = await ctx.manager.addFolder(ctx.source);
  fs.writeFileSync(path.join(ctx.source, '化学.txt'), '同内容课程资料');
  await ctx.manager.scanFolder(folder.id);
  fs.unlinkSync(path.join(ctx.source, '光学.txt'));
  await ctx.manager.scanFolder(folder.id);
  await ctx.restart();
  const [hit] = (await ctx.search('资料')).hits;
  assert.equal(hit.title, '检索测试资料');
  assert.equal(hit.filename, '化学.txt');
  assert.equal(hit.fileHash, file.hash);
}));

void test('an embedded DOCX title matching the first filename remains authoritative after its removal', () => fixture(async ctx => {
  const file = await ctx.add(docxFixture(), '半导体笔记.docx');
  const root = await ctx.manager.addFolder(ctx.source);
  const source = path.join(ctx.source, file.filename);
  fs.copyFileSync(source, path.join(ctx.source, '化学.docx'));
  await ctx.manager.scanFolder(root.id);
  fs.unlinkSync(source);
  await ctx.manager.scanFolder(root.id);
  await ctx.restart();
  const [hit] = (await ctx.search('表格文字')).hits;
  assert.equal(hit.filename, '化学.docx');
  assert.equal(hit.title, '半导体笔记');
}, { executeDocument: undefined, parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs') }));

void test('v8 migration marks a provable same-hash Markdown default before a rename', () => fixture(async ctx => {
  const file = await ctx.add('旧库默认题名', '光学.md');
  await ctx.manager.close();
  const db = new DatabaseSync(ctx.database);
  try { db.exec('DROP TABLE knowledge_document_title_origins'); } finally { db.close(); }
  await ctx.restart();
  fs.renameSync(path.join(ctx.source, '光学.md'), path.join(ctx.source, '化学.md'));
  const root = await ctx.manager.addFolder(ctx.source);
  await ctx.manager.scanFolder(root.id);
  const [hit] = (await ctx.search('默认题名')).hits;
  assert.equal(hit.title, '化学');
  assert.equal(hit.fileHash, file.hash);
  assert.equal(ctx.manager.getDocumentContent(file.hash).title, '光学');
}, { executeDocument: undefined, parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs') }));

void test('a later same-hash copy with the explicit title is not proof of a v8 fallback', () => fixture(async ctx => {
  await ctx.manager.listKnowledgeCourses();
  await ctx.add('真实题名回归', '化学.txt');
  fs.writeFileSync(path.join(ctx.source, '检索测试资料.txt'), '真实题名回归');
  const root = await ctx.manager.addFolder(ctx.source);
  await ctx.manager.scanFolder(root.id);
  await ctx.manager.close();
  const db = new DatabaseSync(ctx.database);
  try { db.exec('DROP TABLE knowledge_document_title_origins'); } finally { db.close(); }
  await ctx.restart();
  await ctx.manager.listKnowledgeCourses();
  const [hit] = (await ctx.search('真实题名', { courseName: '化学' })).hits;
  assert.equal(hit.filename, '化学.txt');
  assert.equal(hit.title, '检索测试资料');
}, { getCourses: async () => [{ name: '化学', id: 'chemistry' }] }));

void test('course-scoped duplicate hits, checks and citations stay on the matching copy', () => fixture(async ctx => {
  await ctx.manager.listKnowledgeCourses();
  const file = await ctx.add('同一份实验讲义', '化学.txt');
  const expected = path.join(ctx.source, '光学.txt');
  fs.writeFileSync(expected, '同一份实验讲义');
  const root = await ctx.manager.addFolder(ctx.source);
  await ctx.manager.scanFolder(root.id);
  const other = path.join(ctx.root, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, '化学.txt'), '同一份实验讲义');
  const second = await ctx.manager.addFolder(other);
  await ctx.manager.scanFolder(second.id);
  for (const query of ['实验讲义', '实验', '']) {
    const result = await ctx.search(query, { courseName: '光学', folderId: root.id });
    assert.equal(result.totalPages, 1);
    assert.equal(result.hits[0].path, expected);
    assert.equal(result.hits[0].filename, '光学.txt');
    assert.equal(result.hits[0].title, '检索测试资料');
    assert.equal(result.hits[0].locationCount, 1);
  }
  assert.equal((await ctx.search('实验', { courseName: '光学', folderId: second.id })).totalPages, 0);
  const chemistry = await ctx.search('实验', { courseName: '化学' });
  assert.equal(chemistry.totalPages, 1);
  assert.equal(chemistry.hits[0].locationCount, 2);
  const [hit] = (await ctx.search('实验', { courseName: '光学' })).hits;
  assert.equal(hit.path, expected);
  assert.equal((await ctx.manager.checkDocumentSource(file.hash, '', hit.location)).path, expected);
  const citation = await ctx.manager.createCitation(hit.source);
  assert.equal((await ctx.manager.resolveCitation(citation, hit.location)).file.path, expected);
  assert.equal((await ctx.manager.resolveCitation(citation, { ...hit.location, key: 'unknown' })).valid, false);
  fs.unlinkSync(expected);
  assert.equal((await ctx.manager.resolveCitation(citation, hit.location)).valid, false);
  assert.equal((await ctx.manager.checkDocumentSource(file.hash, '', hit.location)).status, 'missing');
  assert.equal((await ctx.manager.resolveCitation(citation)).valid, true);
  await ctx.manager.scanFolder(root.id);
  await ctx.manager.setProfileOverride(file.hash, { category: 'note', courseName: '光子学专题' });
  assert(ctx.manager.browseExplorer({ folderId: '', limit: 1 }).groups.some(group => group.course === '光子学专题'));
  assert.equal((await ctx.search('实验', { courseName: '光子学专题' })).totalFiles, 1);
}, { getCourses: async () => [{ name: '化学', id: 'chemistry' }, { name: '光学', id: 'optics' }] }));

void test('course restrictions apply before totals and pagination and reflect corrections', () => fixture(async ctx => {
  await ctx.manager.listKnowledgeCourses();
  const first = await ctx.add('课程资料一', 'a.txt');
  const second = await ctx.add('课程资料二', 'b.txt');
  for (const file of [first, second]) await ctx.manager.setProfileOverride(file.hash, { category: 'note', courseName: '光学' });
  const filtered = await ctx.search('资料', { courseName: '光学', limit: 1 });
  assert.equal(filtered.totalPages, 2);
  assert.equal(filtered.hits.length, 1);
  await ctx.manager.setProfileOverride(first.hash, { category: 'note', courseName: '' });
  assert.equal((await ctx.search('', { courseName: null })).hits[0].fileHash, first.hash);
  assert.equal((await ctx.search('资料', { courseName: '光学', limit: 1 })).hits[0].fileHash, second.hash);
  assert.equal((await ctx.search('资料')).totalPages, 2);
}, { getCourses: async () => [{ name: '光学', id: 'optics' }] }));

void test('folder filtering chooses an in-scope duplicate path and does not multiply page hits', () => fixture(async ctx => {
  const file = await ctx.add(), other = path.join(ctx.root, 'backup'); fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'duplicate.txt'), fs.readFileSync(file.path));
  const folder = await ctx.manager.addFolder(other); await ctx.manager.scanFolder(folder.id);
  assert.equal((await ctx.search('半导体')).totalPages, 1);
  const scoped = await ctx.search('半导体', { folderId: folder.id }); assert.equal(scoped.hits[0].path, path.join(other, 'duplicate.txt'));
  assert.equal(scoped.hits[0].locationCount, 2); assert.equal((await ctx.search('半导体', { folderId: 'missing-folder' })).totalFiles, 0);
  fs.unlinkSync(file.path); assert.equal((await ctx.manager.checkDocumentSource(file.hash)).path, path.join(other, 'duplicate.txt'));
  await ctx.manager.removeFolder(folder.id); assert.equal((await ctx.search('半导体')).totalFiles, 1, 'Other indexed location retained until rescan');
}));

void test('stable pagination, empty initial query and limited snippets never expose complete long pages', () => fixture(async ctx => {
  const text = Array.from({ length: 27 }, (_, index) => `page ${index + 1}：${'🙂背景'.repeat(1000)} 半导体 needle ${'尾部'.repeat(1000)}`).join('\f');
  await ctx.add(text);
  assert.equal((await ctx.search('')).totalPages, 0);
  const first = await ctx.search('needle', { limit: 7 }), second = await ctx.search('needle', { limit: 7, offset: 7 });
  assert.equal(first.totalPages, 27); assert.equal(first.totalFiles, 1); assert.equal(first.hits.length, 7);
  assert.equal(new Set([...first.hits, ...second.hits].map(hit => hit.pageNumber)).size, 14);
  for (const hit of first.hits) {
    assert(Array.from(hit.snippet).length <= 240); assert(hit.before && hit.after);
    assert.equal(hit.snippet.slice(hit.highlights[0].start, hit.highlights[0].end), 'needle');
    assert(!('content' in hit) && !('pages' in hit));
  }
  assert.deepEqual(await ctx.search('needle', { limit: 7 }), first);
}));

void test('parse completion updates search atomically; failed and unparsed documents are excluded', () => fixture(async ctx => {
  const a = await ctx.add('unparsed needle', 'pending.txt', false), b = await ctx.add('broken document', 'broken.txt');
  assert.equal((await ctx.search('needle')).totalPages, 0); assert.equal(ctx.manager.getSearchIndexInfo().indexedPages, 0);
  ctx.manager.parseFile(a.hash); await ctx.manager.whenIdle();
  assert.equal((await ctx.search('needle')).totalPages, 1); assert.equal(ctx.manager.getStatus(b.hash).status, 'failed');
  assert.equal(ctx.manager.listFiles().total, 2);
}));

void test('rescan and new parse replace obsolete hash/text/category without copying or writing originals', () => fixture(async ctx => {
  const file = await ctx.add('old needle content'), stat = fs.statSync(path.join(ctx.source, 'notes.txt'));
  await ctx.manager.setFileCategory(file.hash, 'notes'); await ctx.search('needle'); await ctx.manager.rebuildSearchIndex();
  assert.equal(fs.statSync(file.path).mtimeMs, stat.mtimeMs); assert.equal(fs.readFileSync(file.path, 'utf8'), 'old needle content');
  fs.writeFileSync(file.path, 'new semiconductor content'); assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'changed');
  assert.equal((await ctx.search('needle')).totalFiles, 1, 'Snapshot remains until rescan');
  await ctx.manager.scanFolder(ctx.manager.listFolders()[0].id); assert.equal((await ctx.search('needle')).totalPages, 0);
  const next = ctx.manager.listFiles().files[0]; ctx.manager.parseFile(next.hash); await ctx.manager.whenIdle();
  assert.equal((await ctx.search('semiconductor')).hits[0].category, null);
  assert.deepEqual(fs.readdirSync(ctx.data).sort(), ['knowledge.sqlite', 'knowledge.sqlite-shm', 'knowledge.sqlite-wal']);
}));

void test('renames retain hash/page index after rescan; missing/offline paths are explicit', () => fixture(async ctx => {
  const file = await ctx.add(); assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'available');
  fs.renameSync(file.path, path.join(ctx.source, 'renamed.txt'));
  assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'missing');
  await ctx.manager.scanFolder(ctx.manager.listFolders()[0].id);
  assert.equal((await ctx.search('半导体')).hits[0].filename, 'renamed.txt');
  assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'available');
  fs.renameSync(ctx.source, path.join(ctx.root, 'offline'));
  await assert.rejects(ctx.manager.scanFolder(ctx.manager.listFolders()[0].id));
  assert.equal((await ctx.search('半导体')).totalFiles, 1); assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'missing');
}));

void test('redirected directory is not presented as an available original', () => fixture(async ctx => {
  const file = await ctx.add(), moved = path.join(ctx.root, 'moved'); fs.renameSync(ctx.source, moved);
  fs.symlinkSync(moved, ctx.source, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'redirected');
  fs.unlinkSync(ctx.source);
}));

void test('removing the final folder cascades FTS entries; source text remains untouched', () => fixture(async ctx => {
  const file = await ctx.add(); await ctx.manager.removeFolder(ctx.manager.listFolders()[0].id);
  assert.equal((await ctx.search('半导体')).totalPages, 0); assert.equal(ctx.manager.getSearchIndexInfo().indexedPages, 0);
  assert.equal((await ctx.manager.checkDocumentSource(file.hash)).status, 'not_indexed');
  assert.equal(fs.readFileSync(file.path, 'utf8'), '半导体材料的能带理论。 Semiconductor physics.');
  const db = new DatabaseSync(ctx.database); db.exec("INSERT INTO knowledge_page_search(knowledge_page_search,rank) VALUES('integrity-check',1)");
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []); db.close();
}));

void test('rebuild restores lost postings and is idempotent across restart and VACUUM', () => fixture(async ctx => {
  const file = await ctx.add();
  let db = new DatabaseSync(ctx.database);
  db.exec("INSERT INTO knowledge_page_search(knowledge_page_search,rowid,content) SELECT 'delete',rowid,content FROM knowledge_search_content"); db.close();
  assert.equal((await ctx.search('半导体')).totalPages, 0);
  assert.equal((await ctx.manager.rebuildSearchIndex()).indexedPages, 1);
  const original = await ctx.search('半导体'); await ctx.manager.rebuildSearchIndex(); assert.deepEqual(await ctx.search('半导体'), original);
  await ctx.restart(); assert.deepEqual(await ctx.search('半导体'), original);
  await ctx.manager.close(); db = new DatabaseSync(ctx.database); db.exec('VACUUM'); db.close(); await ctx.restart();
  assert.equal((await ctx.search('半导体')).hits[0].fileHash, file.hash);
}));

void test('schema v3 migration backfills existing pages and preserves classification/review/parser state', () => fixture(async ctx => {
  const file = await ctx.add(); await ctx.manager.setFileCategory(file.hash, 'reference'); await ctx.manager.close();
  const db = new DatabaseSync(ctx.database);
  db.exec(`DROP TRIGGER knowledge_search_insert; DROP TRIGGER knowledge_search_delete; DROP TRIGGER knowledge_search_update;
    DROP TABLE knowledge_page_search; DROP VIEW knowledge_search_content; DROP TABLE knowledge_search_meta; DROP TABLE knowledge_search_pages;
    ALTER TABLE knowledge_documents DROP COLUMN parser_version; PRAGMA user_version=3; PRAGMA journal_mode=DELETE;`); db.close();
  await ctx.restart(); const result = await ctx.search('半导体', { category: 'reference' });
  assert.equal(result.totalFiles, 1); assert.equal(result.hits[0].categorySource, 'manual');
  assert.equal(ctx.manager.getStatus(file.hash).status, 'completed'); assert.equal(ctx.manager.getSearchIndexInfo().indexedPages, 1);
}));

void test('search trigger failure rolls back all parsed pages and postings; retry preserves index', () => fixture(async ctx => {
  const file = await ctx.add('needle page one\fneedle page two', 'notes.txt', false), db = new DatabaseSync(ctx.database);
  db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON knowledge_search_pages WHEN NEW.page_id LIKE '%:2' BEGIN SELECT RAISE(ABORT,'injected search failure'); END;");
  try {
    ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle(); assert.equal(ctx.manager.getStatus(file.hash).status, 'failed');
    assert.equal((await ctx.search('needle')).totalPages, 0); assert.equal(ctx.manager.listFiles().total, 1);
    db.exec('DROP TRIGGER fail_index'); ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle();
    assert.equal((await ctx.search('needle')).totalPages, 2);
  } finally { db.close(); }
}));

void test('failed rebuild rolls back metadata/index changes and preserves parsed text and human category', () => fixture(async ctx => {
  const file = await ctx.add(); await ctx.manager.setFileCategory(file.hash, 'reference');
  const before = await ctx.search('半导体'), info = ctx.manager.getSearchIndexInfo(), db = new DatabaseSync(ctx.database);
  db.exec("CREATE TRIGGER fail_rebuild BEFORE UPDATE ON knowledge_search_meta BEGIN SELECT RAISE(ABORT,'injected rebuild failure'); END;");
  try {
    await assert.rejects(ctx.manager.rebuildSearchIndex()); assert.deepEqual(await ctx.search('半导体'), before); assert.deepEqual(ctx.manager.getSearchIndexInfo(), info);
    db.exec('DROP TRIGGER fail_rebuild'); await ctx.manager.rebuildSearchIndex(); assert.equal(ctx.manager.getClassification(file.hash).review.category, 'reference');
  } finally { db.close(); }
}));

void test('WAL reader snapshot does not block index writes and sees a consistent old snapshot', () => fixture(async ctx => {
  await ctx.add();
  const reader = new Worker(`const {parentPort,workerData}=require('node:worker_threads');const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(workerData,{readOnly:true});db.exec('BEGIN');parentPort.postMessage(db.prepare('SELECT count(*) AS n FROM knowledge_files').get().n);
    parentPort.once('message',()=>{parentPort.postMessage(db.prepare('SELECT count(*) AS n FROM knowledge_files').get().n);db.exec('COMMIT');db.close();});`,
    { eval: true, workerData: ctx.database });
  try {
    assert.equal(await new Promise(resolve => reader.once('message', resolve)), 1);
    await ctx.manager.removeFolder(ctx.manager.listFolders()[0].id);
    const old = new Promise(resolve => reader.once('message', resolve)); reader.postMessage('finish'); assert.equal(await old, 1);
    assert.equal((await ctx.search('半导体')).totalFiles, 0);
  } finally { await reader.terminate(); }
}));

void test('search timeout, bounded requests and close terminate Workers without affecting documents', () => fixture(async ctx => {
  const file = await ctx.add(), worker = path.join(ctx.data, 'stall.cjs'); fs.writeFileSync(worker, 'setInterval(()=>{},1000);');
  await ctx.manager.close(); ctx.options.searchWorkerPath = worker; ctx.options.searchTimeoutMs = 80; await ctx.restart();
  await assert.rejects(ctx.search('needle'), /超时/); assert.equal(ctx.manager.getStatus(file.hash).status, 'completed');
  const pending = Array.from({ length: 8 }, () => ctx.search('needle')); const settled = Promise.allSettled(pending);
  await assert.rejects(ctx.search('needle'), /请求较多/); await ctx.manager.close();
  assert((await settled).every(item => item.status === 'rejected')); await assert.rejects(ctx.search('needle'), /已关闭/);
}));

void test('Worker crash is isolated and the next session can search existing pages', () => fixture(async ctx => {
  await ctx.add(); const worker = path.join(ctx.data, 'crash.cjs'); fs.writeFileSync(worker, 'throw new Error("fixture crash")');
  await ctx.manager.close(); ctx.options.searchWorkerPath = worker; await ctx.restart(); await assert.rejects(ctx.search('半导体'), /进程/);
  await ctx.manager.close(); ctx.options.searchWorkerPath = defaults.searchWorkerPath; await ctx.restart(); assert.equal((await ctx.search('半导体')).totalPages, 1);
}));
})().catch(error => { console.error(error); process.exitCode = 1; });

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');

void (async () => {
const runtime = path.resolve(__dirname, '../work/knowledge-citation-runtime');
const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs'); await buildKnowledgeRuntime(runtime);
const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
const fingerprint = text => createHash('sha256').update(text.replace(/\r\n?/g, '\n').normalize('NFC')).digest('hex');

async function fixture(run) {
  const workspace = path.resolve(__dirname, '../work/knowledge-citation-tests'); fs.mkdirSync(workspace, { recursive: true });
  const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, 'source'), data = path.join(root, 'data');
  fs.mkdirSync(source); fs.mkdirSync(data); const database = path.join(data, 'knowledge.sqlite');
  const options = { searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'),
    executeDocument: async file => {
      const text = fs.readFileSync(file.locations[0].path, 'utf8');
      const type = { pdf: 'pdf', pptx: 'pptx', docx: 'docx', txt: 'txt', md: 'markdown' }[file.extension];
      const pages = text.split('\f').map((text, index) => ({ pageNumber: index + 1, text }));
      return { fileHash: file.hash, title: 'Citation fixture', parserType: type, status: 'completed', pageCount: pages.length, pages };
    }, classificationProvider: { getProfile() { throw new Error('AI forbidden'); }, classify() { throw new Error('AI forbidden'); } } };
  let manager = new KnowledgeManager(database, options);
  const ctx = { root, source, data, database, get manager() { return manager; },
    async restart() { await manager.close(); manager = new KnowledgeManager(database, options); },
    async add(text = '第一行\n磁畴结构与能带理论。 citation source.\n第三行', name = 'notes.txt') {
      fs.writeFileSync(path.join(source, name), text); const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
      const file = manager.listFiles().files.find(file => file.filename === name); manager.parseFile(file.hash); await manager.whenIdle(); return { file, folder };
    },
    async hit(query = '磁畴') { return (await manager.searchDocuments({ query })).hits[0]; },
    sql(run) { const db = new DatabaseSync(database); try { return run(db); } finally { db.close(); } },
  };
  try { await run(ctx); }
  finally { await manager.close(); assert.equal(path.dirname(path.resolve(root)), workspace); fs.rmSync(root, { recursive: true, force: true }); }
}

void test('search source creates a persistent citation with hash, document, business parser version, page and fingerprint', () => fixture(async ctx => {
  const { file } = await ctx.add(), hit = await ctx.hit(), citation = await ctx.manager.createCitation(hit.source);
  assert.equal(citation.fileHash, file.hash); assert.equal(citation.documentId, `document_${file.hash}`);
  assert.equal(citation.parserVersion, 'document-parser-v1'); assert.equal(citation.pageNumber, 1);
  assert.equal(citation.contentFingerprint, fingerprint(hit.snippet)); assert.match(citation.citationId, /^citation_/); assert(citation.createdAt);
  assert.equal(hit.fragment.contentFingerprint, citation.contentFingerprint);
  assert.deepEqual(await ctx.manager.validateCitation(citation), { status: 'valid', valid: true, reason: undefined });
  const resolved = await ctx.manager.resolveCitation(citation);
  assert.equal(resolved.file.path, file.path); assert.equal(resolved.fragment.text, hit.snippet); assert.equal(resolved.fragment.fragmentId, hit.fragment.fragmentId);
  assert.equal(resolved.sourceType, 'txt'); assert.deepEqual(await ctx.manager.getCitationSource(citation), resolved);
  await ctx.restart(); assert.deepEqual(ctx.manager.getCitation(citation.citationId), citation); assert.equal((await ctx.manager.resolveCitation(citation)).valid, true);
}));

void test('identical fragment creation is deduplicated and stores only bounded locator metadata', () => fixture(async ctx => {
  await ctx.add('背景'.repeat(1000) + '磁畴结构' + '尾部'.repeat(1000)); const hit = await ctx.hit();
  const a = await ctx.manager.createCitation(hit.source), b = await ctx.manager.createCitation(hit.source); assert.deepEqual(a, b);
  ctx.sql(db => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_citations').get().n, 1);
    const row = db.prepare('SELECT * FROM knowledge_citations').get(); assert(!Object.values(row).some(value => String(value).includes('磁畴结构')));
    assert(!db.prepare('PRAGMA table_info(knowledge_citations)').all().some(column => /content$|text$/.test(column.name)));
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
  assert(Array.from((await ctx.manager.resolveCitation(a)).fragment.text).length <= 240);
}));

void test('same-size source edits with preserved mtime invalidate a citation before rescan', () => fixture(async ctx => {
  const { file } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source), stat = fs.statSync(file.path);
  const original = fs.readFileSync(file.path, 'utf8'); fs.writeFileSync(file.path, original.replace('磁畴', '晶体')); fs.utimesSync(file.path, stat.atime, stat.mtime);
  const resolved = await ctx.manager.resolveCitation(citation); assert.equal(resolved.status, 'invalid_file_changed'); assert.equal(resolved.fragment, null); assert.equal(resolved.file, null);
}));

void test('rescan detects changed hash and preserves the old citation as invalid_file_changed', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source);
  fs.writeFileSync(file.path, 'a replacement document'); await ctx.manager.scanFolder(folder.id);
  assert.equal((await ctx.manager.validateCitation(citation)).status, 'invalid_file_changed');
  assert.equal(ctx.manager.listFiles().total, 1); assert.notEqual(ctx.manager.listFiles().files[0].hash, file.hash);
  assert.equal(ctx.manager.getSearchIndexInfo().parsedFiles, 0); assert.equal((await ctx.manager.searchDocuments({ query: '磁畴' })).totalPages, 0);
  await ctx.restart(); assert.equal((await ctx.manager.validateCitation(citation)).status, 'invalid_file_changed');
}));

void test('missing document never returns stale fragment text', () => fixture(async ctx => {
  const { file } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source);
  ctx.sql(db => { db.exec('PRAGMA foreign_keys=ON'); db.prepare('DELETE FROM knowledge_documents WHERE file_hash=?').run(file.hash); });
  const resolved = await ctx.manager.resolveCitation(citation); assert.equal(resolved.status, 'missing_document'); assert.equal(resolved.fragment, null);
}));

void test('missing page safely invalidates location', () => fixture(async ctx => {
  await ctx.add(); const citation = await ctx.manager.createCitation((await ctx.hit()).source);
  ctx.sql(db => db.prepare('DELETE FROM knowledge_document_pages WHERE document_id=?').run(citation.documentId));
  assert.equal((await ctx.manager.validateCitation(citation)).status, 'invalid_location');
}));

void test('business parser version mismatch safely invalidates without relocation', () => fixture(async ctx => {
  await ctx.add(); const citation = await ctx.manager.createCitation((await ctx.hit()).source);
  ctx.sql(db => db.prepare("UPDATE knowledge_documents SET parser_version='document-parser-v2' WHERE id=?").run(citation.documentId));
  const result = await ctx.manager.resolveCitation(citation); assert.equal(result.status, 'invalid_parser_version'); assert.equal(result.fragment, null);
}));

void test('changed parsed fragment invalidates even while original file hash is unchanged', () => fixture(async ctx => {
  await ctx.add(); const citation = await ctx.manager.createCitation((await ctx.hit()).source);
  ctx.sql(db => db.prepare("UPDATE knowledge_document_pages SET content=replace(content,'磁畴','晶体') WHERE document_id=?").run(citation.documentId));
  assert.equal((await ctx.manager.validateCitation(citation)).status, 'invalid_location');
}));

void test('same-folder rename keeps citation identity and resolves the current path', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source), target = path.join(ctx.source, 'renamed.txt');
  fs.renameSync(file.path, target); await ctx.manager.scanFolder(folder.id);
  const resolved = await ctx.manager.resolveCitation(citation); assert.equal(resolved.valid, true); assert.equal(resolved.file.path, target);
  assert.equal(ctx.manager.getCitation(citation.citationId).fileHash, file.hash);
}));

void test('cross-folder move survives scanning the source first, restart and then destination discovery', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source);
  const destination = path.join(ctx.root, 'destination'); fs.mkdirSync(destination); const target = path.join(destination, 'moved.txt'); fs.renameSync(file.path, target);
  await ctx.manager.scanFolder(folder.id); assert.equal(ctx.manager.listFiles().total, 0); assert.equal(ctx.manager.getSearchIndexInfo().indexedPages, 0);
  assert.equal((await ctx.manager.validateCitation(citation)).status, 'missing_document'); await ctx.restart();
  const next = await ctx.manager.addFolder(destination); await ctx.manager.scanFolder(next.id);
  const resolved = await ctx.manager.resolveCitation(citation); assert.equal(resolved.valid, true); assert.equal(resolved.file.path, target);
  assert.equal((await ctx.hit()).source.documentId, citation.documentId); assert.equal(ctx.manager.getSearchIndexInfo().indexedPages, 1);
}));

void test('cross-folder move also works when destination is indexed before source removal', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source);
  const destination = path.join(ctx.root, 'destination'); fs.mkdirSync(destination); const target = path.join(destination, 'moved.txt'); fs.renameSync(file.path, target);
  const next = await ctx.manager.addFolder(destination); await ctx.manager.scanFolder(next.id); await ctx.manager.scanFolder(folder.id); await ctx.manager.removeFolder(folder.id);
  assert.equal((await ctx.manager.resolveCitation(citation)).file.path, target);
}));

void test('another indexed copy with the original hash remains a valid source when one location changes', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source);
  const other = path.join(ctx.root, 'duplicate'); fs.mkdirSync(other); const target = path.join(other, 'same.txt'); fs.copyFileSync(file.path, target);
  const duplicate = await ctx.manager.addFolder(other); await ctx.manager.scanFolder(duplicate.id); fs.writeFileSync(file.path, 'changed');
  assert.equal((await ctx.manager.resolveCitation(citation)).file.path, target); await ctx.manager.scanFolder(folder.id);
  assert.equal((await ctx.manager.resolveCitation(citation)).valid, true);
}));

void test('deletion and explicit folder removal retain metadata but cannot resolve old content', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source); fs.unlinkSync(file.path);
  assert.equal((await ctx.manager.validateCitation(citation)).status, 'missing_document'); await ctx.manager.scanFolder(folder.id);
  assert.equal((await ctx.manager.validateCitation(citation)).status, 'missing_document'); await ctx.manager.removeFolder(folder.id);
  assert.equal(ctx.manager.listFolders().length, 0); assert.equal(ctx.manager.listFiles().total, 0); assert(ctx.manager.getCitation(citation.citationId));
  ctx.sql(db => {
    assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_documents').get().n, 1, 'Cited snapshot is retained outside the active index');
    assert.equal(db.prepare('SELECT folder_id FROM knowledge_files').get().folder_id, null);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
}));

void test('removing the old folder before discovering the moved file still preserves a citation', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source);
  const destination = path.join(ctx.root, 'destination'); fs.mkdirSync(destination); const target = path.join(destination, 'moved.txt'); fs.renameSync(file.path, target);
  await ctx.manager.removeFolder(folder.id); assert.equal(ctx.manager.listFolders().length, 0);
  assert.equal((await ctx.manager.validateCitation(citation)).status, 'missing_document'); await ctx.restart();
  const next = await ctx.manager.addFolder(destination); await ctx.manager.scanFolder(next.id);
  const resolved = await ctx.manager.resolveCitation(citation); assert.equal(resolved.valid, true); assert.equal(resolved.file.path, target);
}));

void test('locators support page, slide, DOCX logical text and TXT/MD line ranges with Unicode offsets', () => fixture(async ctx => {
  for (const [extension, kind] of [['pdf', 'page'], ['pptx', 'slide'], ['docx', 'document_text'], ['txt', 'line_range'], ['md', 'line_range']]) {
    const text = '🙂第一行\n'.repeat(30) + `磁畴结构 ${extension}\n结尾`;
    const { file } = await ctx.add(text, `source.${extension}`);
    const hit = (await ctx.manager.searchDocuments({ query: `结构 ${extension}` })).hits.find(hit => hit.fileHash === file.hash);
    assert.equal(hit.source.locator.kind, kind); assert.equal(hit.source.locator.offsetUnit, 'unicode-codepoint');
    assert.equal(Array.from(text).slice(hit.source.locator.startOffset, hit.source.locator.endOffset).join(''), hit.snippet);
    const citation = await ctx.manager.createCitation(hit.source); assert.equal((await ctx.manager.resolveCitation(citation)).valid, true);
    if (kind === 'line_range') { assert(hit.source.locator.startLine > 1); assert.equal(hit.source.locator.endLine, 32); }
  }
}));

void test('second-page search retains page number and exact bounded fingerprint', () => fixture(async ctx => {
  await ctx.add('unmatched page\f磁畴结构 second page', 'slides.pptx'); const hit = await ctx.hit(), citation = await ctx.manager.createCitation(hit.source);
  assert.equal(citation.pageNumber, 2); assert.equal(citation.locator.kind, 'slide'); assert.equal((await ctx.manager.resolveCitation(citation)).fragment.text, '磁畴结构 second page');
}));

void test('stale search results, forged metadata and oversized locators are rejected', () => fixture(async ctx => {
  const { file } = await ctx.add(), hit = await ctx.hit(), citation = await ctx.manager.createCitation(hit.source);
  for (const input of [null, {}, { ...hit.source, locator: { ...hit.source.locator, startOffset: -1 } },
    { ...hit.source, locator: { ...hit.source.locator, endOffset: 10000 } }, { ...hit.source, contentFingerprint: 'f'.repeat(64) }]) await assert.rejects(ctx.manager.createCitation(input));
  for (const tampered of [{ ...citation, pageNumber: 2 }, { ...citation, fileHash: 'a'.repeat(64) }, { ...citation, createdAt: 'forged' }]) assert.equal((await ctx.manager.validateCitation(tampered)).status, 'invalid_location');
  fs.writeFileSync(file.path, 'different'); await assert.rejects(ctx.manager.createCitation(hit.source));
}));

void test('directory redirection never validates or exposes an openable source', () => fixture(async ctx => {
  const { file } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.hit()).source), moved = path.join(ctx.root, 'redirected');
  fs.renameSync(ctx.source, moved); fs.symlinkSync(moved, ctx.source, process.platform === 'win32' ? 'junction' : 'dir');
  try { const result = await ctx.manager.resolveCitation(citation); assert.equal(result.valid, false); assert.equal(result.file, null); }
  finally { fs.unlinkSync(ctx.source); }
  assert.equal(fs.readFileSync(path.join(moved, path.basename(file.path)), 'utf8').includes('磁畴结构'), true);
}));

void test('schema v4 migration preserves documents, search and categories without creating citations or text copies', () => fixture(async ctx => {
  const { file } = await ctx.add(); await ctx.manager.setFileCategory(file.hash, 'reference'); await ctx.manager.close();
  ctx.sql(db => db.exec(`PRAGMA foreign_keys=OFF; BEGIN;
    CREATE TABLE knowledge_files_v4 (
      id TEXT PRIMARY KEY, folder_id TEXT NOT NULL REFERENCES knowledge_folders(id),
      path TEXT NOT NULL, filename TEXT NOT NULL, extension TEXT NOT NULL,
      size INTEGER NOT NULL CHECK(size>=0), hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL, modified_at TEXT NOT NULL, indexed_at TEXT NOT NULL
    ); INSERT INTO knowledge_files_v4 SELECT * FROM knowledge_files;
    DROP TABLE knowledge_files; ALTER TABLE knowledge_files_v4 RENAME TO knowledge_files;
    DROP TABLE knowledge_citations; PRAGMA user_version=4; COMMIT;`));
  await ctx.restart(); const hit = await ctx.hit(); assert.equal(hit.category, 'reference');
  ctx.sql(db => { assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8); assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_citations').get().n, 0); });
  assert.equal((await ctx.manager.resolveCitation(await ctx.manager.createCitation(hit.source))).valid, true);
}));

void test('citation create/resolve/search/rebuild never write or copy original files', () => fixture(async ctx => {
  const { file } = await ctx.add(), original = fs.readFileSync(file.path), stat = fs.statSync(file.path);
  const citation = await ctx.manager.createCitation((await ctx.hit()).source); await ctx.manager.resolveCitation(citation); await ctx.manager.validateCitation(citation); await ctx.manager.rebuildSearchIndex();
  assert.deepEqual(fs.readFileSync(file.path), original); assert.equal(fs.statSync(file.path).mtimeMs, stat.mtimeMs);
  assert.deepEqual(fs.readdirSync(ctx.source), ['notes.txt']); assert.deepEqual(fs.readdirSync(ctx.data).sort(), ['knowledge.sqlite', 'knowledge.sqlite-shm', 'knowledge.sqlite-wal']);
}));

void test('foreign-key validation failure rolls the complete v5 migration back', () => fixture(async ctx => {
  const { file } = await ctx.add(); await ctx.manager.close();
  ctx.sql(db => db.exec(`PRAGMA foreign_keys=OFF; BEGIN;
    CREATE TABLE knowledge_files_v4 (
      id TEXT PRIMARY KEY, folder_id TEXT NOT NULL REFERENCES knowledge_folders(id),
      path TEXT NOT NULL, filename TEXT NOT NULL, extension TEXT NOT NULL,
      size INTEGER NOT NULL CHECK(size>=0), hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL, modified_at TEXT NOT NULL, indexed_at TEXT NOT NULL
    ); INSERT INTO knowledge_files_v4 SELECT * FROM knowledge_files;
    DROP TABLE knowledge_files; ALTER TABLE knowledge_files_v4 RENAME TO knowledge_files;
    UPDATE knowledge_files SET folder_id='missing-folder';
    DROP TABLE knowledge_citations; PRAGMA user_version=4; COMMIT;`));
  assert.throws(() => new KnowledgeManager(ctx.database), /关联校验失败/);
  ctx.sql(db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
    assert.equal(db.prepare('PRAGMA table_info(knowledge_files)').all().find(column => column.name === 'folder_id').notnull, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='knowledge_citations'").get().n, 0);
    assert.equal(db.prepare('SELECT file_hash FROM knowledge_documents').get().file_hash, file.hash);
    db.prepare('UPDATE knowledge_files SET folder_id=(SELECT id FROM knowledge_folders LIMIT 1)').run();
  });
  await ctx.restart(); assert.equal((await ctx.hit()).fileHash, file.hash);
}));
})().catch(error => { console.error(error); process.exitCode = 1; });

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');

void (async () => {
  const runtime = path.resolve(__dirname, '../work/knowledge-assignment-runtime');
  const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs'); await buildKnowledgeRuntime(runtime);
  const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
  async function fixture(run) {
    const workspace = path.resolve(__dirname, '../work/knowledge-assignment-tests'); fs.mkdirSync(workspace, { recursive: true });
    const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, 'source'), data = path.join(root, 'data'); fs.mkdirSync(source); fs.mkdirSync(data);
    const database = path.join(data, 'knowledge.sqlite'); let parses = 0, aiCalls = 0;
    const forbidden = () => { aiCalls++; throw new Error('AI unavailable'); };
    const options = { searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'), documentAnalyzer: { getIdentity: forbidden, analyzeDocument: forbidden },
      classificationProvider: { getProfile: forbidden, classify: forbidden }, analysisFetch: forbidden,
      executeDocument: async file => { parses++; const pages = fs.readFileSync(file.locations[0].path, 'utf8').split('\f').map((text, index) => ({ pageNumber: index + 1, text }));
        return { fileHash: file.hash, parserType: { pdf: 'pdf', pptx: 'pptx', docx: 'docx', txt: 'txt', md: 'markdown' }[file.extension], title: 'Sections', status: 'completed', pageCount: pages.length, pages }; } };
    let manager = new KnowledgeManager(database, options);
    const ctx = { source, data, database, get manager() { return manager; }, get parses() { return parses; }, get aiCalls() { return aiCalls; },
      async restart() { await manager.close(); manager = new KnowledgeManager(database, options); },
      sql(run) { const db = new DatabaseSync(database); try { return run(db); } finally { db.close(); } },
      async add(pages, name = 'lecture.pdf') { const text = Array.isArray(pages) ? pages.join('\f') : pages; fs.writeFileSync(path.join(source, name), text);
        const folder = await manager.addFolder(source); await manager.scanFolder(folder.id); const file = manager.listFiles().files.find(item => item.filename === name);
        manager.parseFile(file.hash); await manager.whenIdle(); return { file, folder, id: `document_${file.hash}` }; },
    };
    try { await run(ctx); assert.equal(aiCalls, 0, 'Detection/reviews never invoke an unavailable AI provider'); }
    finally { await manager.close(); assert.equal(path.dirname(path.resolve(root)), workspace); fs.rmSync(root, { recursive: true, force: true }); }
  }
  for (const [heading, type] of [['课后习题', 'exercise'], ['Homework', 'assignment'], ['Exercises', 'exercise'], ['Assignment', 'assignment'], ['课 后 作 业', 'assignment'], ['思考题', 'exercise'], ['Practice', 'exercise']]) {
    void test(`heading ${heading} yields ${type}`, () => fixture(async ctx => {
      const { id, file } = await ctx.add([heading, '1. Explain domains\n2. Calculate the energy']);
      const sections = await ctx.manager.detectAssignmentSections(id); assert.equal(sections.length, 1); const section = sections[0];
      assert.equal(section.sectionType, type); assert.equal(section.pageStart, 1); assert.equal(section.pageEnd, 2); assert.equal(section.fileHash, file.hash);
      assert.equal(section.sourceParserVersion, 'document-parser-v1'); assert.match(section.locator.ranges[0].contentFingerprint, /^[a-f0-9]{64}$/);
    }));
  }
  void test('heading plus consecutive numbered pages merges; prose and chapter boundaries stop expansion', () => fixture(async ctx => {
    const { id } = await ctx.add(['普通正文', '课后习题', '（1）求磁场\n（2）说明原因', 'Question 3 Explain\nProblem 4 Calculate', 'Chapter 2 Magnetism', '1. Ordinary chapter list']);
    const sections = await ctx.manager.detectAssignmentSections(id); assert.deepEqual(sections.map(s => [s.pageStart, s.pageEnd]), [[2, 4]]);
  }));
  void test('solutions split from exercises; repeated headings merge without duplicate overlapping ranges', () => fixture(async ctx => {
    const { id } = await ctx.add(['Exercises\n1. A', 'Exercises\n2. B', '参考答案\n1. Answer A', '2. Answer B']);
    const sections = await ctx.manager.detectAssignmentSections(id); assert.deepEqual(sections.map(s => [s.sectionType, s.pageStart, s.pageEnd]), [['exercise', 1, 2], ['solution', 3, 4]]);
  }));
  void test('separate chapter sections stay separate and ordinary exercise is not forced into assignment', () => fixture(async ctx => {
    const { id } = await ctx.add(['Chapter 1 Exercises\n1. A', 'Chapter 2 Homework\n1. B', '普通正文：本课程的作业由教师发布。']);
    const sections = await ctx.manager.detectAssignmentSections(id); assert.deepEqual(sections.map(s => [s.sectionType, s.pageStart, s.pageEnd]), [['exercise', 1, 1], ['assignment', 2, 2]]);
    const next = await ctx.add(['Exercises\n1. A', 'Chapter 2 Exercises\n1. B'], 'chapters.pdf');
    assert.equal((await ctx.manager.detectAssignmentSections(next.id)).length, 2, 'An explicit new chapter splits even an initially unscoped exercise section');
  }));
  void test('same-page candidates retain the strongest heading; explicit combined headings become mixed', () => fixture(async ctx => {
    const { id } = await ctx.add(['Exercises\nHomework\n2. B', '习题与参考答案\n1. C']);
    const candidates = ctx.manager.detectPageCandidates(id); assert.equal(candidates[0].sectionType, 'assignment');
    const sections = await ctx.manager.detectAssignmentSections(id); assert.deepEqual(sections.map(section => section.sectionType), ['exercise', 'assignment', 'mixed']);
    assert.equal(sections[0].locator.ranges[0].location.endOffset, sections[1].locator.ranges[0].location.startOffset);
  }));
  void test('same-page text ranges separate homework and answers; Unicode offsets and line numbers round-trip through Citation', () => fixture(async ctx => {
    const { id } = await ctx.add('背景😀\n# Homework\n1. Explain 😀\nAnswers\n1. Because', 'notes.md');
    const sections = await ctx.manager.detectAssignmentSections(id); assert.equal(sections.length, 2);
    const first = sections[0]; assert.equal(first.locator.ranges[0].location.startLine, 2); assert.equal(first.locator.ranges[0].location.endLine, 4);
    const citation = await ctx.manager.createAssignmentCitation(first.id); const resolved = await ctx.manager.resolveCitation(citation);
    assert.equal(resolved.valid, true); assert.match(resolved.fragment.text, /^# Homework/); assert(!resolved.fragment.text.includes('Answers'));
    assert.equal(resolved.sourceType, 'markdown'); assert.equal(resolved.fragment.startOffset, 4);
  }));
  void test('DOCX uses text offsets, PPTX uses slide locators, without inventing printed pages', () => fixture(async ctx => {
    for (const extension of ['docx', 'pptx']) {
      const { id } = await ctx.add(`Homework\n1. Explain ${extension}`, `lecture.${extension}`); const [section] = await ctx.manager.detectAssignmentSections(id);
      assert.equal(section.locator.ranges[0].location.kind, extension === 'docx' ? 'document_text' : 'slide');
      assert.equal((await ctx.manager.resolveCitation(await ctx.manager.createAssignmentCitation(section.id))).valid, true);
    }
  }));
  void test('cached hints yield cautious candidates only; stale cache is ignored; no AI or original-file reads during detection', () => fixture(async ctx => {
    const { id, file } = await ctx.add(['Ordinary prose', '1. Calculate the field', 'Other text']);
    const now = new Date().toISOString();
    const row = { id: 'prior-analysis', file_hash: file.hash, parser_version: 'document-parser-v1', analysis_version: 'knowledge-profile-v1', status: 'completed', provider_key: 'imported-cache', model: 'prior-model', service: 'cache',
      attempt_id: 'prior-attempt', source_stamp: 'prior', hints_json: '{}', sampled_pages_json: '[2]', sampled_characters: 20, partial: 1, created_at: now, updated_at: now,
      category: 'lecture_slide', confidence: 0.9, has_assignment: 1, has_exercises: 1, has_solution: 0, candidate_pages_json: '[2]', evidence_json: '[]', title: 'Prior result', language: 'en' };
    ctx.sql(db => db.prepare(`INSERT INTO knowledge_document_profiles(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row)));
    const moved = `${file.path}.unavailable`; fs.renameSync(file.path, moved);
    try {
      const candidates = ctx.manager.detectPageCandidates(id); assert.equal(candidates[0].pageNumber, 2); assert(candidates[0].reasons.includes('cached_profile'));
      const [section] = await ctx.manager.detectAssignmentSections(id); assert.equal(section.sectionType, 'exercise'); assert(section.confidence < 0.8);
      assert.equal(ctx.parses, 1); assert.equal(ctx.aiCalls, 0);
    } finally { fs.renameSync(moved, file.path); }
    ctx.sql(db => db.prepare("UPDATE knowledge_document_profiles SET parser_version='old-version'").run());
    assert.deepEqual(ctx.manager.detectPageCandidates(id), []); assert.deepEqual(await ctx.manager.redetectAssignmentSections(id), []);
  }));
  void test('confirmed Section -> existing Citation -> Resolver returns the original file and each requested page', () => fixture(async ctx => {
    const { id, file } = await ctx.add(['Homework', '1. A', '2. B']); const [section] = await ctx.manager.detectAssignmentSections(id);
    await ctx.manager.reviewAssignmentSection(section.id, 'confirmed');
    for (let number = 1; number <= 3; number++) {
      const citation = await ctx.manager.createAssignmentCitation(section.id, number), resolved = await ctx.manager.resolveCitation(citation);
      assert.equal(citation.fileHash, file.hash); assert.equal(citation.pageNumber, number); assert.equal(resolved.valid, true); assert.equal(resolved.file.path, file.path);
    }
    await assert.rejects(ctx.manager.createAssignmentCitation(section.id, 4), /不在/);
  }));
  void test('confirm/ignore are persisted; normal detection is idempotent; explicit redetection resets candidates', () => fixture(async ctx => {
    const { id } = await ctx.add('Homework\n1. A'); let [section] = await ctx.manager.detectAssignmentSections(id);
    await ctx.manager.reviewAssignmentSection(section.id, 'confirmed'); await ctx.restart(); assert.equal(ctx.manager.getAssignmentSections(id)[0].status, 'confirmed');
    assert.equal(ctx.manager.validateSection(section).valid, true, 'Review timestamps/status do not change the source identity');
    await ctx.manager.reviewAssignmentSection(section.id, 'rejected'); assert.equal((await ctx.manager.detectAssignmentSections(id))[0].status, 'rejected');
    await assert.rejects(ctx.manager.createAssignmentCitation(section.id), /忽略/); [section] = await ctx.manager.redetectAssignmentSections(id); assert.equal(section.status, 'candidate');
  }));
  void test('same-hash move survives a source-first scan, folder removal and restart; Resolver selects current location', () => fixture(async ctx => {
    const { id, file, folder } = await ctx.add('Homework\n1. A'); const [section] = await ctx.manager.detectAssignmentSections(id); await ctx.manager.reviewAssignmentSection(section.id, 'confirmed');
    const destination = path.join(ctx.source, 'destination'); fs.mkdirSync(destination); const moved = path.join(destination, 'moved.pdf'); fs.renameSync(file.path, moved);
    const target = await ctx.manager.addFolder(destination); await ctx.manager.removeFolder(folder.id); assert.equal(ctx.manager.validateSection(section.id).valid, false);
    await ctx.manager.scanFolder(target.id); await ctx.restart(); assert.equal(ctx.manager.validateSection(section.id).valid, true);
    const resolved = await ctx.manager.resolveCitation(await ctx.manager.createAssignmentCitation(section.id)); assert.equal(resolved.file.path, moved);
    assert.equal(ctx.manager.getAssignmentSections(id)[0].status, 'confirmed');
  }));
  void test('changed file invalidates old sections in SQLite; new hash requires parsing and detection', () => fixture(async ctx => {
    const { id, file, folder } = await ctx.add('Homework\n1. A'); const [section] = await ctx.manager.detectAssignmentSections(id); const citation = await ctx.manager.createAssignmentCitation(section.id);
    fs.writeFileSync(file.path, 'Homework\n1. Changed'); await ctx.manager.scanFolder(folder.id);
    assert.equal(ctx.manager.validateSection(section.id).status, 'invalid_file_changed'); assert.equal(ctx.manager.getAssignmentSections(id)[0].status, 'invalid');
    ctx.sql(db => assert.equal(db.prepare('SELECT status FROM knowledge_assignment_sections WHERE id=?').get(section.id).status, 'invalid'));
    assert.equal((await ctx.manager.resolveCitation(citation)).status, 'invalid_file_changed'); await assert.rejects(ctx.manager.createAssignmentCitation(section.id));
    const current = ctx.manager.listFiles().files[0]; await assert.rejects(ctx.manager.detectAssignmentSections(`document_${current.hash}`));
    ctx.manager.parseFile(current.hash); await ctx.manager.whenIdle(); assert.equal((await ctx.manager.detectAssignmentSections(`document_${current.hash}`))[0].status, 'candidate');
  }));
  void test('an unchanged duplicate location keeps the content identity valid after another copy changes', () => fixture(async ctx => {
    const { id, file, folder } = await ctx.add('Homework\n1. A'); fs.writeFileSync(path.join(ctx.source, 'backup.pdf'), fs.readFileSync(file.path)); await ctx.manager.scanFolder(folder.id);
    const [section] = await ctx.manager.detectAssignmentSections(id); fs.writeFileSync(file.path, 'Changed'); await ctx.manager.scanFolder(folder.id);
    assert.equal(ctx.manager.validateSection(section.id).valid, true); const resolved = await ctx.manager.resolveCitation(await ctx.manager.createAssignmentCitation(section.id)); assert.match(resolved.file.path, /backup.pdf$/);
  }));
  void test('parser version mismatch safely invalidates section and prohibits citations', () => fixture(async ctx => {
    const { id } = await ctx.add('Homework\n1. A'); const [section] = await ctx.manager.detectAssignmentSections(id);
    ctx.sql(db => db.prepare("UPDATE knowledge_documents SET parser_version='future-parser'").run()); assert.equal(ctx.manager.validateSection(section.id).status, 'invalid_parser_version');
    await assert.rejects(ctx.manager.createAssignmentCitation(section.id)); await assert.rejects(ctx.manager.redetectAssignmentSections(id), /版本/);
  }));
  void test('fingerprints cover the whole region, including interior pages beyond the displayed Citation anchor', () => fixture(async ctx => {
    const { id } = await ctx.add(['Homework', '1. Original interior', '2. Tail']); const [section] = await ctx.manager.detectAssignmentSections(id);
    ctx.sql(db => db.prepare("UPDATE knowledge_document_pages SET content='1. Different interior' WHERE document_id=? AND page_number=2").run(id));
    assert.equal(ctx.manager.validateSection(section.id).status, 'invalid_location'); await assert.rejects(ctx.manager.createAssignmentCitation(section.id));
  }));
  void test('missing page, missing document, forged locator and deleted source all fail closed', () => fixture(async ctx => {
    const { id, file, folder } = await ctx.add('Homework\n1. A'); const [section] = await ctx.manager.detectAssignmentSections(id);
    assert.equal(ctx.manager.validateSection({ ...section, pageEnd: 99 }).status, 'invalid_location');
    ctx.sql(db => db.prepare('DELETE FROM knowledge_document_pages WHERE document_id=?').run(id)); assert.equal(ctx.manager.validateSection(section.id).status, 'invalid_location');
    ctx.sql(db => db.prepare('DELETE FROM knowledge_documents WHERE id=?').run(id)); assert.equal(ctx.manager.validateSection(section.id).status, 'missing_document');
    fs.unlinkSync(file.path); await ctx.manager.scanFolder(folder.id); assert.equal(ctx.manager.validateSection(section.id).status, 'missing_document');
  }));
  void test('section storage contains locators and bounded evidence, no fulltext column or additional original file', () => fixture(async ctx => {
    const text = 'Homework\n1. ' + 'Private body '.repeat(2000); const { id, file } = await ctx.add(text); const before = fs.readFileSync(file.path), stat = fs.statSync(file.path);
    await ctx.manager.detectAssignmentSections(id); ctx.sql(db => {
      const row = db.prepare('SELECT * FROM knowledge_assignment_sections').get(); assert(!Object.values(row).some(value => String(value).includes(text)));
      assert(JSON.parse(row.evidence).every(item => Array.from(item.quote).length <= 120)); assert(!db.prepare('PRAGMA table_info(knowledge_assignment_sections)').all().some(column => /^(content|text)$/.test(column.name)));
    }); assert.deepEqual(fs.readFileSync(file.path), before); assert.equal(fs.statSync(file.path).mtimeMs, stat.mtimeMs);
    assert.deepEqual(fs.readdirSync(ctx.source), ['lecture.pdf']); assert(fs.readdirSync(ctx.data).every(name => /^knowledge.sqlite(?:-wal|-shm)?$/.test(name)));
  }));
  void test('v6 -> v7 migration preserves parsed pages, search and existing profiles with no automatic detection', () => fixture(async ctx => {
    const { id } = await ctx.add('Homework\n1. A'); ctx.sql(db => db.exec('DROP TABLE knowledge_assignment_sections; PRAGMA user_version=6'));
    await ctx.restart(); ctx.sql(db => { assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8); assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_document_pages').get().n, 1); assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []); });
    assert.deepEqual(ctx.manager.getAssignmentSections(id), []); assert.equal((await ctx.manager.searchDocuments({ query: 'Homework' })).hits.length, 1);
  }));
  void test('empty/prose/scanned-text pages yield no sections; inline mentions are not headings', () => fixture(async ctx => {
    const { id } = await ctx.add(['', '今天介绍作业安排，参考答案将在下周公布。', 'Exercises are discussed in the textbook.', '普通正文']);
    assert.deepEqual(await ctx.manager.detectAssignmentSections(id), []);
  }));
})().catch(error => { console.error(error); process.exitCode = 1; });

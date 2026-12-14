const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const events = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const ts = require('typescript');

void (async () => {
const runtime = path.resolve(__dirname, '../work/knowledge-analysis-runtime');
const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs'); await buildKnowledgeRuntime(runtime);
function loader() {
  const modules = new Map();
  function load(relative) {
    const filename = path.resolve(__dirname, '../lib/knowledge', relative);
    if (modules.has(filename)) return modules.get(filename).exports;
    const loaded = { exports: {} }; modules.set(filename, loaded);
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    vm.runInThisContext(`(function(exports,require,module){${source}\n})`, { filename })(loaded.exports, name => name.startsWith('.')
      ? path.extname(name) ? require(path.resolve(path.dirname(filename),name)) : load(path.relative(path.resolve(__dirname, '../lib/knowledge'), path.resolve(path.dirname(filename), `${name}.ts`))) : require(name), loaded);
    return loaded.exports;
  }
  return load;
}
const result = (input, changes = {}) => ({ category: 'lecture_slide', confidence: 0.9, courseName: '星光场与磁性物理', subject: '物理', title: '课程资料', language: 'zh',
  hasAssignment: false, hasSolution: false, hasExercises: false, assignmentCandidatePages: [], evidence: [{ pageNumber: input.chunks[0].pageNumber, quote: input.chunks[0].text.slice(0, 20) }], ...changes });
async function fixture(run, extra = {}) {
  const load = loader(), { KnowledgeManager } = load('knowledge-manager.ts');
  const workspace = path.resolve(__dirname, '../work/knowledge-analysis-tests'); fs.mkdirSync(workspace, { recursive: true });
  const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, 'source'), data = path.join(root, 'data'); fs.mkdirSync(source); fs.mkdirSync(data);
  const database = path.join(data, 'knowledge.sqlite'), calls = [], courses = [{ id: 'semiconductor', name: '半导体物理', teacher: 'not transmitted', privateSchedule: 'private' }];
  let response = input => ({ result: result(input), model: 'fixture-resolved' }), identity = { key: 'fixture', model: 'fixture-model', service: 'local-test' };
  const options = { searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'), getCourses: async () => courses,
    documentAnalyzer: { getIdentity: async () => ({ ...identity }), analyzeDocument: async (input, profile, signal) => { calls.push({ input, profile, signal }); return response(input, profile, signal); } },
    executeDocument: async file => { const pages = fs.readFileSync(file.locations[0].path, 'utf8').split('\f').map((text, index) => ({ pageNumber: index + 1, text }));
      return { fileHash: file.hash, title: 'Parsed title', parserType: 'txt', status: 'completed', pageCount: pages.length, pages }; }, ...extra };
  let manager = new KnowledgeManager(database, options);
  const ctx = { root, source, data, database, load, calls, courses, options, get manager() { return manager; },
    respond: callback => { response = callback; }, identify: next => { identity = next; },
    async restart() { await manager.close(); manager = new KnowledgeManager(database, options); },
    async add(text = '磁畴结构与能带理论，课程课堂讲解。', name = 'notes.txt', parse = true) {
      const target = path.join(source, name); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text);
      const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
      const file = manager.listFiles().files.find(file => file.filename === path.basename(name));
      if (parse) { manager.parseFile(file.hash); await manager.whenIdle(); } return { file, folder };
    },
    async analyze(hash, force = false) { await manager.analyzeFile(hash, force); await manager.whenIdle(); return manager.getDocumentProfile(hash); },
    sql(run) { const db = new DatabaseSync(database); try { return run(db); } finally { db.close(); } },
  };
  try { await run(ctx); }
  finally { await manager.close(); assert.equal(path.dirname(path.resolve(root)), workspace); fs.rmSync(root, { recursive: true, force: true }); }
}
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check) { for (let i = 0; i < 1000; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 2)); } assert.fail('condition timed out'); }

void test('all ten categories are validated and deterministic hints never override AI classification', () => fixture(async ctx => {
  const categories = ctx.load('analysis/analysis-types.ts').DOCUMENT_CATEGORIES;
  for (const category of categories) {
    ctx.respond(input => ({ result: result(input, { category }), model: 'fixture' }));
    const { file } = await ctx.add(`课堂资料 ${category} 磁畴结构`, `Homework-${category}.txt`);
    const view = await ctx.analyze(file.hash); assert.equal(view.category, category); assert.equal(view.classificationSource, 'ai');
    assert(ctx.calls.at(-1).input.hints.categories.includes('assignment')); assert.equal(view.analysis.status, 'completed');
  }
}));

void test('scan/parse/read do not call AI; same key cache survives model changes and restart, force is explicit', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); ctx.manager.listFiles(); ctx.manager.getDocumentProfile(file.hash); await ctx.manager.scanFolder(folder.id); assert.equal(ctx.calls.length, 0);
  await Promise.all([ctx.manager.analyzeFile(file.hash), ctx.manager.analyzeFile(file.hash)]); await ctx.manager.whenIdle(); assert.equal(ctx.calls.length, 1);
  ctx.identify({ key: 'new', model: 'another-model', service: 'another-host' }); await ctx.analyze(file.hash); assert.equal(ctx.calls.length, 1);
  await ctx.restart(); await ctx.analyze(file.hash); assert.equal(ctx.calls.length, 1); await ctx.analyze(file.hash, true); assert.equal(ctx.calls.length, 2);
}));

void test('existing course match is read-only and normalizes AI name spelling', () => fixture(async ctx => {
  const before = JSON.stringify(ctx.courses); ctx.respond(input => ({ result: result(input, { courseName: '半导体 物理' }), model: 'fixture' }));
  const { file } = await ctx.add(); const view = await ctx.analyze(file.hash);
  assert.deepEqual(view.course, { courseName: '半导体物理', courseId: 'semiconductor', source: 'existing' }); assert.equal(JSON.stringify(ctx.courses), before);
  assert(!JSON.stringify(ctx.calls).includes('privateSchedule'));
}));

void test('course strategy supports folder, filename, content and AI, with ambiguity kept unassociated', () => fixture(async ctx => {
  const { associateCourse } = ctx.load('analysis/course-association.ts');
  const hints = { categories: [], folderNames: ['星光场与磁性物理'], filenameCourse: '半导体物理', contentCourses: [] };
  assert.equal(associateCourse('notes.txt', hints, 'AI课程', []).source, 'folder');
  assert.equal(associateCourse('notes.txt', { ...hints, folderNames: [] }, 'AI课程', []).source, 'filename');
  assert.equal(associateCourse('notes.txt', { ...hints, folderNames: [], filenameCourse: null, contentCourses: ['内容课程'] }, 'AI课程', []).source, 'content');
  assert.equal(associateCourse('notes.txt', { ...hints, folderNames: [], filenameCourse: null }, 'AI课程', []).source, 'ai');
  assert.equal(associateCourse('AB课程 CD课程', { ...hints, folderNames: [] }, null, [{ id: '1', name: 'AB课程' }, { id: '2', name: 'CD课程' }]).courseName, null);
  const { file } = await ctx.add('课堂文字', '半导体物理/lecture.txt'); assert.equal((await ctx.analyze(file.hash)).course.courseId, 'semiconductor');
}));

void test('initial/expanded sampling is bounded, includes ends and contents, excludes full paths and unrelated courses', () => fixture(async ctx => {
  const pages = Array.from({ length: 80 }, (_, i) => `${i === 4 ? '目录' : '章节'} ${i + 1}：` + '磁畴理论 '.repeat(1000));
  const { file } = await ctx.add(pages.join('\f')); ctx.respond(input => ({ result: result(input, { category: input.stage === 'initial' ? 'unknown' : 'lecture_slide', confidence: input.stage === 'initial' ? 0.3 : 0.9 }), model: 'fixture' }));
  const view = await ctx.analyze(file.hash); assert.equal(ctx.calls.length, 2); assert.equal(view.analysis.passes, 2);
  const [a, b] = ctx.calls.map(call => call.input); assert(a.sampledPages.includes(1) && a.sampledPages.includes(80) && a.sampledPages.includes(5));
  assert(a.sampledPages.length <= 8 && a.sampledCharacters <= 9600); assert(b.sampledPages.length <= 12 && b.sampledCharacters <= 14400);
  assert(!JSON.stringify(a).includes(ctx.root)); assert(!JSON.stringify(a).includes('private')); assert.deepEqual(a.knownCourses, []);
}));

void test('confident result has one pass and no evidence-free guessed assignment pages', () => fixture(async ctx => {
  const { file } = await ctx.add(Array.from({ length: 30 }, (_, i) => `page ${i} 磁畴`).join('\f'));
  const view = await ctx.analyze(file.hash); assert.equal(ctx.calls.length, 1); assert.equal(view.analysis.passes, 1);
  assert.deepEqual(view.analysis.profile.assignmentCandidatePages, []);
}));

void test('assignment/solution/exercises flags and seen candidate pages are saved as hints only', () => fixture(async ctx => {
  const { file } = await ctx.add('课件\f作业与习题及答案'); ctx.respond(input => ({ result: result(input, { category: 'assignment', hasAssignment: true, hasExercises: true, hasSolution: true, assignmentCandidatePages: [2] }), model: 'fixture' }));
  const profile = (await ctx.analyze(file.hash)).analysis.profile;
  assert(profile.hasAssignment && profile.hasExercises && profile.hasSolution); assert.deepEqual(profile.assignmentCandidatePages, [2]);
  assert.deepEqual(fs.readdirSync(ctx.source), ['notes.txt']); assert.deepEqual(fs.readdirSync(ctx.data).sort(), ['knowledge.sqlite', 'knowledge.sqlite-shm', 'knowledge.sqlite-wal']);
}));

void test('untrusted result fields, unsampled pages and invented quotes are rejected', () => fixture(async ctx => {
  const { file } = await ctx.add();
  for (const bad of [{ confidence: 2 }, { category: 'unbounded-new-kind' }, { hasAssignment: 'true' }, { hasAssignment: true, assignmentCandidatePages: [999] },
    { evidence: [{ pageNumber: 1, quote: 'not actually submitted' }] }, { extra: 'unexpected' }, { courseName: 'x'.repeat(161) }]) {
    ctx.respond(input => ({ result: result(input, bad), model: 'fixture' })); assert.equal((await ctx.analyze(file.hash, true)).analysis.status, 'failed');
  }
}));

void test('manual overrides and legacy manual categories survive AI force, rescan and restart', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); await ctx.manager.setFileCategory(file.hash, 'reference'); await ctx.analyze(file.hash);
  assert.equal(ctx.manager.getDocumentProfile(file.hash).category, 'reference');
  await ctx.manager.setProfileOverride(file.hash, { category: 'solution', courseName: '半导体物理' }); await ctx.analyze(file.hash, true); await ctx.manager.scanFolder(folder.id); await ctx.restart(); await ctx.manager.listKnowledgeCourses();
  const view = ctx.manager.getDocumentProfile(file.hash); assert.equal(view.category, 'solution'); assert.equal(view.classificationSource, 'user'); assert.equal(view.course.source, 'user');
  assert.equal((await ctx.manager.searchDocuments({ query: '磁畴', category: 'solution' })).totalFiles, 1);
  await ctx.manager.clearProfileOverride(file.hash); assert.equal(ctx.manager.getDocumentProfile(file.hash).category, 'reference');
}));

void test('hash changes create a fresh profile and do not transfer old user override', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); await ctx.analyze(file.hash); await ctx.manager.setProfileOverride(file.hash, { category: 'note', courseName: '自定义课程' });
  fs.writeFileSync(file.path, '新的课程 磁畴'); await ctx.manager.scanFolder(folder.id); const next = ctx.manager.listFiles().files[0];
  ctx.manager.parseFile(next.hash); await ctx.manager.whenIdle(); const view = await ctx.analyze(next.hash);
  assert.notEqual(next.hash, file.hash); assert.equal(ctx.calls.length, 2); assert.equal(view.override, null);
}));

void test('parser business version refreshes parse cache and analysis cache; old citation invalidates', () => fixture(async ctx => {
  const { file } = await ctx.add(); await ctx.analyze(file.hash); const citation = await ctx.manager.createCitation((await ctx.manager.searchDocuments({ query: '磁畴' })).hits[0].source);
  const types = ctx.load('../../modules/knowledge/contracts/parser/document-types.ts'), old = types.CURRENT_PARSER_VERSION; types.CURRENT_PARSER_VERSION = 'document-parser-v2';
  try {
    await assert.rejects(ctx.manager.analyzeFile(file.hash), /重新解析/); ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle();
    assert.equal(ctx.manager.getStatus(file.hash).parserVersion, 'document-parser-v2'); assert.equal((await ctx.analyze(file.hash)).analysis.parserVersion, 'document-parser-v2');
    assert.equal(ctx.calls.length, 2); assert.equal((await ctx.manager.validateCitation(citation)).status, 'invalid_parser_version');
  } finally { types.CURRENT_PARSER_VERSION = old; }
}));

void test('analysis business version changes invalidate only the matching cached result', () => fixture(async ctx => {
  const { file } = await ctx.add(); await ctx.analyze(file.hash); const types = ctx.load('../../modules/knowledge/contracts/analysis/analysis-types.ts'), old = types.ANALYSIS_VERSION; types.ANALYSIS_VERSION = 'knowledge-profile-v2';
  try { assert.equal((await ctx.analyze(file.hash)).analysis.analysisVersion, 'knowledge-profile-v2'); assert.equal(ctx.calls.length, 2); }
  finally { types.ANALYSIS_VERSION = old; }
  ctx.sql(db => assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_document_profiles').get().n, 2));
}));

void test('analysis failure does not affect index, local search, parsing or citation resolution', () => fixture(async ctx => {
  const { file } = await ctx.add(), citation = await ctx.manager.createCitation((await ctx.manager.searchDocuments({ query: '磁畴' })).hits[0].source);
  ctx.respond(() => { throw new Error('private provider detail must not escape'); }); const view = await ctx.analyze(file.hash);
  assert.equal(view.analysis.status, 'failed'); assert(!view.analysis.errorMessage.includes('private'));
  assert.equal(ctx.manager.listFiles().total, 1); assert.equal(ctx.manager.getStatus(file.hash).status, 'completed'); assert.equal((await ctx.manager.searchDocuments({ query: '磁畴' })).totalFiles, 1);
  assert.equal((await ctx.manager.resolveCitation(citation)).valid, true);
}));

void test('batch is explicit, directory scoped and bounded; one failing file does not stop later jobs', () => fixture(async ctx => {
  for (let i = 0; i < 6; i++) await ctx.add(`文件${i} 磁畴`, `notes-${i}.txt`);
  assert.equal(ctx.calls.length, 0); let index = 0; ctx.respond(input => { if (++index === 1) throw new Error('fixture failure'); return { result: result(input), model: 'fixture' }; });
  const folder = ctx.manager.listFolders()[0]; const batch = await ctx.manager.analyzeUnanalyzed({ folderId: folder.id, limit: 3 }); await ctx.manager.whenIdle();
  assert.equal(batch.queued, 3); assert.equal(batch.remaining, 3); assert.equal(ctx.calls.length, 3);
  assert.equal(ctx.manager.listFiles().files.filter(file => file.profile.analysis?.status === 'completed').length, 2);
  await assert.rejects(ctx.manager.analyzeUnanalyzed({ limit: 51 }));
}));

void test('source-first folder removal and move reuse analysis and overrides without another request', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); await ctx.analyze(file.hash); await ctx.manager.setProfileOverride(file.hash, { category: 'note', courseName: '人工课程' });
  const destination = path.join(ctx.root, 'destination'); fs.mkdirSync(destination); fs.renameSync(file.path, path.join(destination, 'moved.txt'));
  await ctx.manager.removeFolder(folder.id); assert.equal(ctx.manager.listFiles().total, 0); await ctx.restart();
  const next = await ctx.manager.addFolder(destination); await ctx.manager.scanFolder(next.id); const view = await ctx.analyze(file.hash);
  assert.equal(ctx.calls.length, 1); assert.equal(view.category, 'note'); assert.equal(view.course.courseName, '人工课程');
}));

void test('late result cannot publish after parser content changes or file is removed', () => fixture(async ctx => {
  const { file, folder } = await ctx.add(); let release; ctx.respond(input => new Promise(resolve => { release = () => resolve({ result: result(input), model: 'fixture' }); }));
  await ctx.manager.analyzeFile(file.hash); await until(() => !!release);
  ctx.sql(db => db.prepare("UPDATE knowledge_documents SET updated_at='newer' WHERE file_hash=?").run(file.hash)); release(); await ctx.manager.whenIdle();
  assert.equal(ctx.manager.getDocumentProfile(file.hash).analysis.status, 'failed');
  release = null; await ctx.manager.analyzeFile(file.hash); await until(() => !!release); await ctx.manager.removeFolder(folder.id); release(); await ctx.manager.whenIdle();
  assert.equal(ctx.manager.listFiles().total, 0); assert.notEqual(ctx.manager.getDocumentProfile(file.hash).analysis.status, 'completed');
}));

void test('timeout, close and restart never replay a network job or overwrite user data', () => fixture(async ctx => {
  const { file } = await ctx.add(); ctx.respond(() => new Promise(() => {}));
  assert.equal((await ctx.analyze(file.hash)).analysis.errorCode, 'TIMEOUT');
  await ctx.manager.analyzeFile(file.hash); await tick(); await ctx.manager.close(); await ctx.restart();
  const count = ctx.calls.length; await tick(); assert.equal(ctx.calls.length, count); assert.equal(ctx.manager.getDocumentProfile(file.hash).analysis.status, 'failed');
}, { analysisTimeoutMs: 40 }));

void test('SQLite profile completion failure is isolated and can be retried', () => fixture(async ctx => {
  const { file } = await ctx.add(); ctx.sql(db => db.exec("CREATE TRIGGER fail_profile BEFORE UPDATE ON knowledge_document_profiles WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'fixture failure'); END"));
  assert.equal((await ctx.analyze(file.hash)).analysis.status, 'failed'); assert.equal(ctx.manager.getStatus(file.hash).status, 'completed');
  ctx.sql(db => db.exec('DROP TRIGGER fail_profile')); assert.equal((await ctx.analyze(file.hash)).analysis.status, 'completed');
}));

void test('v5 migration preserves citation, legacy classification, pages and source bytes; new metadata has no full-text copy', () => fixture(async ctx => {
  const { file } = await ctx.add(), bytes = fs.readFileSync(file.path), stat = fs.statSync(file.path);
  const citation = await ctx.manager.createCitation((await ctx.manager.searchDocuments({ query: '磁畴' })).hits[0].source); await ctx.manager.setFileCategory(file.hash, 'reference'); await ctx.manager.close();
  ctx.sql(db => db.exec('DROP TABLE knowledge_document_profile_overrides; DROP TABLE knowledge_document_profiles; PRAGMA user_version=5'));
  await ctx.restart(); await ctx.analyze(file.hash); assert.equal((await ctx.manager.resolveCitation(citation)).valid, true); assert.equal(ctx.manager.getDocumentProfile(file.hash).category, 'reference');
  ctx.sql(db => { assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8); assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert(!db.prepare('PRAGMA table_info(knowledge_document_profiles)').all().some(column => ['content', 'text', 'chunks'].includes(column.name))); });
  assert.deepEqual(fs.readFileSync(file.path), bytes); assert.equal(fs.statSync(file.path).mtimeMs, stat.mtimeMs);
}));

void test('HTTP adapter uses configured model, minimal JSON, no redirects, bounded response and sanitized HTTP errors', async () => {
  const { createDocumentAnalyzer } = loader()('analysis/document-analyzer.ts'); const requests = []; let status = 200, huge = false;
  const server = http.createServer(async (request, response) => { let raw = ''; for await (const chunk of request) raw += chunk; const body = JSON.parse(raw); requests.push({ body, headers: request.headers });
    response.writeHead(status); response.end(status !== 200 ? 'private service response' : huge ? 'x'.repeat(140000) : JSON.stringify({ model: 'local-model', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result(JSON.parse(body.messages[1].content))) } }] })); });
  server.listen(0, '127.0.0.1'); await events.once(server, 'listening');
  try {
    const config = { endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: 'configurable-local-model', apiKey: 'fixture-secret' };
    const adapter = createDocumentAnalyzer(async () => config), identity = await adapter.getIdentity();
    const input = { title: '课程', filename: 'notes.txt', chunks: [{ pageNumber: 1, text: '课程内容' }], totalPages: 1, sampledPages: [1] };
    assert.equal((await adapter.analyzeDocument(input, identity, new AbortController().signal)).model, 'local-model');
    assert.equal(requests[0].body.model, config.model); assert.equal(requests[0].headers.authorization, 'Bearer fixture-secret');
    status = 503; await assert.rejects(adapter.analyzeDocument(input, identity, new AbortController().signal), error => error.code === 'HTTP_503' && !error.message.includes('private'));
    status = 200; huge = true; await assert.rejects(adapter.analyzeDocument(input, identity, new AbortController().signal), /大小限制/);
    config.model = 'changed'; await assert.rejects(adapter.analyzeDocument(input, identity, new AbortController().signal), /配置已改变/);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

void test('repeated timetable sessions collapse to one course; unavailable course catalog cannot break library analysis', () => fixture(async ctx => {
  ctx.courses.push({ id: 'semiconductor-2', name: '半导体物理' });
  assert.equal((await ctx.manager.listKnowledgeCourses()).length, 1);
  const { file } = await ctx.add('半导体物理 磁畴'); assert.equal((await ctx.analyze(file.hash)).course.courseName, '半导体物理');
  const normalizer = ctx.load('analysis/course-association.ts').normalizeCourses;
  assert.equal(normalizer([{ id: 'b', name: '半导体物理' }, { id: 'a', name: '半导体 物理' }]).length, 1);
  ctx.options.getCourses = async () => { throw new Error('catalog offline'); }; await ctx.restart();
  assert.deepEqual(await ctx.manager.listKnowledgeCourses(), []); assert.equal(ctx.manager.listFiles().total, 1);
  assert.equal((await ctx.analyze(file.hash, true)).analysis.status, 'completed');
}));

void test('empty/unparsed documents and malformed requests cannot call an analyzer', () => fixture(async ctx => {
  const { file } = await ctx.add('not yet parsed', 'unparsed.txt', false); await assert.rejects(ctx.manager.analyzeFile(file.hash), /解析/);
  const empty = await ctx.add('  \n  ', 'empty.txt'); await assert.rejects(ctx.manager.analyzeFile(empty.file.hash), /没有可分析/);
  await assert.rejects(ctx.manager.analyzeFile('not-a-hash')); await assert.rejects(ctx.manager.analyzeFile(file.hash, 'force'));
  assert.equal(ctx.calls.length, 0);
}));

void test('manual unassociation stays explicit; clearing override restores inferred association', () => fixture(async ctx => {
  const { file } = await ctx.add(); await ctx.analyze(file.hash);
  await ctx.manager.setProfileOverride(file.hash, { category: null, courseName: '' }); assert.equal(ctx.manager.getDocumentProfile(file.hash).course.courseName, null);
  await ctx.analyze(file.hash, true); assert.equal(ctx.manager.getDocumentProfile(file.hash).course.source, 'user');
  await ctx.manager.clearProfileOverride(file.hash); assert.equal(ctx.manager.getDocumentProfile(file.hash).course.courseName, '星光场与磁性物理');
}));

void test('analysis queue is serial and bounded; closing cancels active and waiting jobs', () => fixture(async ctx => {
  // Build the file set with one scan, keeping this a queue test rather than repeated hashing.
  for (let i = 0; i < 66; i++) fs.writeFileSync(path.join(ctx.source, `file-${i}.txt`), `queue fixture ${i}`);
  const folder = await ctx.manager.addFolder(ctx.source); await ctx.manager.scanFolder(folder.id);
  const files = ctx.manager.listFiles().files; for (const file of files) ctx.manager.parseFile(file.hash); await ctx.manager.whenIdle();
  ctx.respond(() => new Promise(() => {}));
  const admissions = files.map(file => ctx.manager.analyzeFile(file.hash)); const admitted = await Promise.allSettled(admissions);
  assert(admitted.some(item => item.status === 'rejected' && /队列已满/.test(item.reason.message)));
  await until(() => ctx.calls.length === 1); assert.equal(ctx.calls.length, 1);
  await ctx.manager.close(); await ctx.restart(); assert.equal(ctx.calls.length, 1);
  assert(ctx.manager.listFiles().files.filter(file => file.profile.analysis).every(file => file.profile.analysis.status === 'failed'));
}));

void test('unique long course title stems reconcile folder aliases locally, with ambiguity and short names left unresolved', () => fixture(async ctx => {
  const { associateCourse, similarCourseTitle } = ctx.load('analysis/course-association.ts');
  const hints = { categories: [], folderNames: ['星光场与磁性材料'], filenameCourse: null, contentCourses: [] };
  const courses = [{ id: 'magnetism', name: '星光场与磁性物理' }];
  assert.deepEqual(associateCourse('2.2.pdf', hints, '星光场与磁性材料', courses), { courseName: '星光场与磁性物理', courseId: 'magnetism', source: 'existing', match: 'title_stem' });
  assert.equal(similarCourseTitle('半导体材料', '半导体物理'), false); assert.equal(similarCourseTitle('Physics I', 'Physics II'), false);
  assert.equal(associateCourse('notes.pdf', hints, null, [...courses, { id: 'other', name: '星光场与磁性基础' }]).courseName, null);
  const { file } = await ctx.add('磁畴结构', '星光场与磁性材料/lecture.txt'); ctx.courses.push(...courses); const view = await ctx.analyze(file.hash);
  assert.equal(view.course.courseId, 'magnetism'); assert(ctx.calls[0].input.knownCourses.includes('星光场与磁性物理'));
  const count = ctx.calls.length; await ctx.manager.listKnowledgeCourses(); assert.equal(ctx.manager.getDocumentProfile(file.hash).course.courseId, 'magnetism'); assert.equal(ctx.calls.length, count);
}));
})().catch(error => { console.error(error); process.exitCode = 1; });

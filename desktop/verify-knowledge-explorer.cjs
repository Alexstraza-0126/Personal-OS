const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');

void (async () => {
  const runtime = path.resolve(__dirname, '../work/knowledge-explorer-runtime');
  const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs'); await buildKnowledgeRuntime(runtime);
  const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
  async function fixture(run) {
    const workspace = path.resolve(__dirname, '../work/knowledge-explorer-tests'); fs.mkdirSync(workspace, { recursive: true });
    const root = fs.mkdtempSync(path.join(workspace, 'fixture-')), source = path.join(root, '大学课程资料'), data = path.join(root, 'data'); fs.mkdirSync(source); fs.mkdirSync(data);
    const database = path.join(data, 'knowledge.sqlite'); let parses = 0, aiCalls = 0;
    const forbidden = () => { aiCalls++; throw new Error('No AI'); };
    const options = { searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'), getCourses: async () => [{ id: 'magnetism', name: '星光场与磁性物理' }, { id: 'semiconductor', name: '半导体物理' }],
      documentAnalyzer: { getIdentity: forbidden, analyzeDocument: forbidden }, classificationProvider: { getProfile: forbidden, classify: forbidden },
      executeDocument: async file => { parses++; const body = fs.readFileSync(file.locations[0].path, 'utf8'); if (body === 'broken') throw new Error('bad document');
        const pages = body.split('\f').map((text,index) => ({ pageNumber: index+1, text })); return { fileHash: file.hash, title: file.filename, status: 'completed', parserType: { pdf:'pdf',pptx:'pptx',docx:'docx',txt:'txt',md:'markdown' }[file.extension], pageCount: pages.length, pages }; } };
    let manager = new KnowledgeManager(database, options), folder;
    const ctx = { source, data, database, get manager() { return manager; }, get parses() { return parses; }, get folder() { return folder; },
      write(name, body = name) { const target = path.join(source,name); fs.mkdirSync(path.dirname(target), { recursive:true }); fs.writeFileSync(target,body); return target; },
      async scan(recognize = false, scanRoot = source) { folder = await manager.addFolder(scanRoot); await manager.listKnowledgeCourses(); await manager.scanFolder(folder.id,{recognize}); await manager.whenIdle(); },
      browse(extra = {}) { return manager.browseExplorer({folderId:folder.id,...extra}); },
      sql(run) { const db = new DatabaseSync(database); try { return run(db); } finally { db.close(); } },
      async restart() { await manager.close(); manager = new KnowledgeManager(database,options); await manager.listKnowledgeCourses(); },
    };
    try { await run(ctx); assert.equal(aiCalls,0); }
    finally { await manager.close(); assert.equal(path.dirname(path.resolve(root)),workspace); fs.rmSync(root,{recursive:true,force:true}); }
  }
  void test('reuse one global snapshot across pages until the next write', () => fixture(async ctx => {
    for (let i = 0; i < 60; i++) ctx.write('课件/' + i + '.txt');
    await ctx.scan();
    const explorer = ctx.manager.database.explorer;
    const snapshot = explorer.snapshot.bind(explorer);
    let calls = 0;
    explorer.snapshot = (...args) => { calls++; return snapshot(...args); };
    const pages = () => [0, 20, 40].map(offset => ctx.browse({ query: '.txt', offset, limit: 20 }));
    const start = performance.now();
    const uncached = [0, 20, 40].map(offset => {
      ctx.manager.explorerCache = undefined;
      return ctx.browse({ query: '.txt', offset, limit: 20 });
    });
    const mid = performance.now();
    assert.equal(calls, 3);
    ctx.manager.explorerCache = undefined;
    const actual = pages();
    console.log('60 files / 3 pages, uncached and cached ms', mid - start, performance.now() - mid);
    assert.deepEqual(actual, uncached);
    assert.equal(calls, 4);
    actual[0].entries[0].name = '修改返回副本';
    assert.deepEqual(pages(), uncached);
    ctx.write('新资料.txt');
    await ctx.manager.scanFolder(ctx.folder.id);
    assert.equal(pages()[0].total, 61);
    assert.equal(calls, 5);
  }));
  void test('recursive snapshot includes empty/nested folders and all regular formats, with unsupported preview status', () => fixture(async ctx => {
    fs.mkdirSync(path.join(ctx.source,'空目录')); for (const extension of ['pdf','ppt','pptx','doc','docx','txt','md','zip','png']) ctx.write(`星光场与磁性材料/课件/demo.${extension}`,extension);
    await ctx.scan(); const dirs = ctx.manager.listExplorerDirectories(ctx.folder.id); assert(dirs.some(node=>node.name==='空目录')); assert(dirs.some(node=>node.name==='课件'));
    const all = ctx.browse({query:'demo'}); assert.equal(all.total,9); assert.equal(all.summary.files,9); assert.equal(all.summary.unsupported,4);
    assert.equal(all.entries.find(node=>node.extension==='ppt').category,'lecture_slide'); assert.equal(ctx.parses,0);
  }));
  void test('the last excluded copy keeps its manual category through rescans and a v8 reopen', () => fixture(async ctx => {
    const source = ctx.write('build/sub/private.txt', '仅供测试的人工分类原文');
    await ctx.scan(true);
    const hash = ctx.manager.listFiles().files[0].hash;
    await ctx.manager.setFileCategory(hash, 'reference');
    const before = ctx.manager.getClassification(hash).review;
    const id = ctx.folder.id;
    const excludedDirectories = [process.platform === 'win32' ? 'BUILD' : 'build'];
    await ctx.manager.scanFolder(id, { excludedDirectories });
    assert.equal(ctx.manager.listFiles().total, 0);
    assert.equal(ctx.browse({ query: 'private.txt' }).total, 0);
    assert.equal((await ctx.manager.searchDocuments({ query: '人工分类原文' })).totalFiles, 0);
    await ctx.manager.close();
    ctx.sql(db => db.exec('DROP TABLE knowledge_excluded_reviews'));
    await ctx.restart();
    const other = path.join(ctx.data, 'other');
    fs.mkdirSync(other);
    const secondary = await ctx.manager.addFolder(other);
    await ctx.manager.scanFolder(secondary.id);
    await ctx.manager.removeFolder(secondary.id);
    await ctx.manager.scanFolder(id, { excludedDirectories });
    await ctx.manager.scanFolder(id, { recognize: true });
    await ctx.manager.whenIdle();
    await ctx.restart();
    assert.equal(ctx.manager.listFiles().files[0].hash, hash);
    assert.equal(before.category, 'reference');
    assert.deepEqual(ctx.manager.getClassification(hash).review, before);
    assert.equal(fs.readFileSync(source, 'utf8'), '仅供测试的人工分类原文');
    ctx.sql(db => {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    });
  }));
  for (const change of ['replace', 'remove']) {
    void test('an excluded original keeps its review when another root changes: ' + change, () => fixture(async ctx => {
      const original = ctx.write('build/original.txt', '人工分类跨根原文');
      await ctx.scan(true);
      const root = ctx.folder.id;
      const hash = ctx.manager.listFiles().files[0].hash;
      await ctx.manager.setFileCategory(hash, 'reference');
      const before = ctx.manager.getClassification(hash).review;
      const excludedDirectories = [process.platform === 'win32' ? 'BUILD' : 'build'];
      await ctx.manager.scanFolder(root, { excludedDirectories });
      const other = path.join(ctx.data, 'other');
      fs.mkdirSync(other);
      const copy = path.join(other, 'copy.txt');
      fs.copyFileSync(original, copy);
      const second = await ctx.manager.addFolder(other);
      await ctx.manager.scanFolder(second.id);
      await ctx.restart();
      const [active] = ctx.manager.listFiles().files;
      assert.equal(active.path, copy);
      assert.deepEqual(active.locations.map(item => item.path), [copy]);
      assert.deepEqual(ctx.manager.getClassification(hash).review, before);
      if (change === 'replace') {
        fs.writeFileSync(copy, '新内容');
        await ctx.manager.scanFolder(second.id, { recognize: true });
        await ctx.manager.whenIdle();
        const replacement = ctx.manager.listFiles().files[0].hash;
        assert.notEqual(replacement, hash);
        assert.equal(ctx.manager.getClassification(replacement).review, null);
      } else await ctx.manager.removeFolder(second.id);
      await ctx.restart();
      assert.deepEqual(ctx.manager.getClassification(hash).review, before);
      assert.equal((await ctx.manager.searchDocuments({ query: '跨根原文' })).totalFiles, 0);
      assert.equal(ctx.manager.getDocumentContent(hash).pages[0].text, '人工分类跨根原文');
      await ctx.manager.scanFolder(root, { recognize: true });
      await ctx.manager.whenIdle();
      await ctx.restart();
      assert.equal(ctx.manager.listFiles({ folderId: root }).files[0].hash, hash);
      assert.deepEqual(ctx.manager.getClassification(hash).review, before);
      assert.equal(fs.readFileSync(original, 'utf8'), '人工分类跨根原文');
      ctx.sql(db => assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []));
    }));
  }
  void test('excluded review ownership is atomic and lasts until the last root releases it', () => fixture(async ctx => {
    const original = ctx.write('build/a.txt', '多根排除');
    await ctx.scan(true);
    const first = ctx.folder.id;
    const hash = ctx.manager.listFiles().files[0].hash;
    await ctx.manager.setFileCategory(hash, 'reference');
    const other = path.join(ctx.data, 'other');
    fs.mkdirSync(path.join(other, 'build'), { recursive: true });
    fs.copyFileSync(original, path.join(other, 'build', 'b.txt'));
    const second = await ctx.manager.addFolder(other);
    await ctx.manager.scanFolder(second.id);
    const options = { excludedDirectories: ['build'] };
    ctx.sql(db => db.exec(`CREATE TRIGGER fail_exclusion BEFORE INSERT ON knowledge_excluded_reviews
      BEGIN SELECT RAISE(ABORT, 'review write failed'); END`));
    await assert.rejects(ctx.manager.scanFolder(first, options), /review write failed/);
    assert.equal(ctx.manager.listFiles().files[0].locations.length, 2);
    ctx.sql(db => db.exec('DROP TRIGGER fail_exclusion'));
    await ctx.manager.scanFolder(first, options);
    await ctx.manager.scanFolder(second.id, options);
    await ctx.restart();
    assert.equal(ctx.manager.listFiles().total, 0);
    await ctx.manager.removeFolder(first);
    assert.equal(ctx.manager.getClassification(hash).review.category, 'reference');
    await ctx.manager.removeFolder(second.id);
    assert.equal(ctx.manager.getClassification(hash).review, null);
    ctx.sql(db => assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []));
  }));
  void test('exclusion does not pin reviews across actual folder removal or file replacement', () => fixture(async ctx => {
    const file = ctx.write('build/sole.txt', '原文');
    await ctx.scan(true);
    const id = ctx.folder.id;
    const hash = ctx.manager.listFiles().files[0].hash;
    await ctx.manager.setFileCategory(hash, 'reference');
    await ctx.manager.scanFolder(id, { excludedDirectories: ['build'] });
    fs.writeFileSync(file, '替换内容');
    await ctx.manager.scanFolder(id, { recognize: true });
    await ctx.manager.whenIdle();
    assert.equal(ctx.manager.getClassification(hash).review, null);
    const replacement = ctx.manager.listFiles().files[0].hash;
    assert.notEqual(replacement, hash);
    assert.equal(ctx.manager.getClassification(replacement).review, null);
    await ctx.manager.setFileCategory(replacement, 'notes');
    await ctx.manager.scanFolder(id, { excludedDirectories: ['build'] });
    await ctx.manager.removeFolder(id);
    assert.equal(ctx.manager.getClassification(replacement).review, null);
  }));
  void test('intentional exclusions remove browser history only on a successful snapshot', () => fixture(async ctx => {
    const original = ctx.write('build/sub/private.txt');
    ctx.write('build2/public.txt');
    const removed = ctx.write('real-deletion.txt');
    await ctx.scan();
    const id = ctx.folder.id;
    const excludedDirectories = [process.platform === 'win32' ? 'BUILD' : 'build'];
    const dirs = () => ctx.manager.listExplorerDirectories(id).map(node => node.name);
    fs.unlinkSync(removed);
    await assert.rejects(ctx.manager.scanFolder(id, { excludedDirectories: [...excludedDirectories, '..'] }), /相对/);
    assert.equal(ctx.browse({ query: 'private.txt' }).total, 1);
    assert(dirs().includes('sub'));
    await ctx.manager.scanFolder(id, { excludedDirectories });
    await ctx.restart();
    assert(!dirs().includes('build') && !dirs().includes('sub'));
    assert(dirs().includes('build2'));
    assert.equal(ctx.browse({query:'private.txt'}).total, 0);
    assert.equal(ctx.browse({folderId:'', query:'private.txt'}).total, 0);
    assert.equal(ctx.browse({query:'public.txt'}).total, 1);
    assert.equal(ctx.browse().summary.missing, 1);
    assert.equal(ctx.browse({query:'real-deletion'}).entries[0].missing, true);
    assert(fs.existsSync(original));
    await ctx.manager.scanFolder(id);
    assert.equal(ctx.browse({query:'private.txt'}).entries[0].missing, false);
    assert(dirs().includes('sub'));
  }));
  void test('excluded subtrees leave other copies intact and can be indexed again', () => fixture(async ctx => {
    ctx.write('资料/build/独有.txt', '独有内容');
    ctx.write('资料/build/重复.txt', '相同内容');
    ctx.write('资料/build2/有效.txt', '相同内容');
    await ctx.scan(true);
    const id = ctx.folder.id;
    for (const bad of ['..', '/资料', 'C:/build', '目录/../目录']) {
      await assert.rejects(ctx.manager.scanFolder(id, { excludedDirectories: [bad] }), /相对/);
    }
    await ctx.manager.scanFolder(id, { excludedDirectories: ['资料/build'] });
    assert.equal(ctx.browse().summary.files, 1);
    assert.equal((await ctx.manager.searchDocuments({ query: '独有内容' })).totalFiles, 0);
    assert.equal((await ctx.manager.searchDocuments({ query: '相同内容' })).totalFiles, 1);
    assert(fs.existsSync(path.join(ctx.source, '资料/build/独有.txt')));
    await ctx.manager.scanFolder(id);
    assert.equal(ctx.browse().summary.files, 3);
  }));
  void test('physical directory browsing, parent navigation and global recursive filename search use indexed locations', () => fixture(async ctx => {
    ctx.write('课程/课件/a.pdf'); ctx.write('课程/笔记/b.md'); await ctx.scan();
    const root = ctx.browse(); assert.deepEqual(root.entries.map(node=>node.name),['课程']);
    const course = ctx.browse({directoryKey:root.entries[0].key}); assert.deepEqual(course.entries.map(node=>node.name),['笔记','课件']);
    const found = ctx.browse({query:'a.pdf'}); assert.equal(found.entries[0].name,'a.pdf'); assert.equal(found.total,1);
    assert.equal(ctx.manager.listExplorerDirectories(ctx.folder.id).find(node=>node.key===course.entries[0].parentKey).name,'课程');
  }));
  void test('all six sorts, direction, pagination, literal search and invalid browse inputs', () => fixture(async ctx => {
    for(let index=0;index<31;index++) ctx.write(`课件/file-${index}.txt`,'x'.repeat(index+1)); ctx.write('课件/100%_literal.txt','literal'); await ctx.scan();
    for(const sort of ['name','extension','course','size','modifiedAt','status']) assert.equal(ctx.browse({query:'file-',sort,limit:10}).entries.length,10);
    const a=ctx.browse({query:'file-',limit:10}),b=ctx.browse({query:'file-',limit:10,offset:10}); assert(!a.entries.some(node=>b.entries.some(other=>node.key===other.key)));
    assert.equal(ctx.browse({query:'file-',sort:'size',direction:'desc'}).entries[0].size,31); assert.equal(ctx.browse({query:'%_'}).total,1);
    assert.equal(ctx.browse({query:"' OR 1=1 --"}).total,0); assert.throws(()=>ctx.browse({sort:'injection'})); assert.throws(()=>ctx.browse({limit:101}));
  }));
  void test('local classification covers expected categories and K.2.5 course matching, with ambiguity left pending', () => fixture(async ctx => {
    for(const name of ['课件/slides.ppt','笔记/课堂笔记.md','作业/homework.doc','答案/solution.txt','参考/reference.pdf','试卷/exam.pdf','教材/textbook.pdf','其他/unknown.bin']) ctx.write(`星光场与磁性材料/${name}`);
    await ctx.scan(); const all=ctx.browse({query:'星光场与磁性材料'}); assert.deepEqual(new Set(all.entries.map(node=>node.category)),new Set(['lecture_slide','note','assignment','solution','reference','exam','textbook','other']));
    assert(all.entries.every(node=>node.course.courseName==='星光场与磁性物理')); assert.equal(all.entries[0].course.match,'title_stem');
    ctx.write('半导体物理与星光场与磁性物理/unknown.bin','ambiguous'); await ctx.scan(); assert.equal(ctx.browse({query:'ambiguous'}).total,0);
    const uncertain=ctx.browse({query:'unknown.bin'}).entries.find(node=>node.path.includes('物理与星光场')); assert.equal(uncertain.course.courseName,null);
    ctx.write('unsure.bin','no course'); await ctx.scan(); assert.equal(ctx.browse({query:'unsure.bin'}).entries[0].course.courseName,null);
  }));
  void test('classification includes the selected root name but excludes ancestors outside that root', () => fixture(async ctx => {
    for (const [directory,category] of [['课件','lecture_slide'],['笔记','note'],['作业','assignment'],['答案','solution'],['参考资料','reference'],['试卷','exam'],['教材','textbook'],['ppt','lecture_slide']]) {
      const target=ctx.write(`${directory}/reading.pdf`,'neutral content'); await ctx.scan(false,path.dirname(target));
      const entry=ctx.browse().entries[0]; assert.equal(entry.category,category,directory); assert.equal(entry.categorySource,'rule');
    }
    const target=ctx.write('答案归档/课件/reading.pdf','neutral content'); await ctx.scan(false,path.dirname(target));
    assert.equal(ctx.browse().entries[0].category,'lecture_slide');
    assert.equal(ctx.parses,0);
  }));
  void test('generic category folders are not treated as course names, while a named course root is reused', () => fixture(async ctx => {
    for (const directory of ['课件','讲义','笔记','作业','答案','参考资料','参考','试卷','教材','其他','homework','lectures','textbooks']) {
      const target=ctx.write(`${directory}/reading.pdf`,'neutral content'); await ctx.scan(false,path.dirname(target));
      assert.equal(ctx.browse().entries[0].course.courseName,null,directory);
    }
    const target=ctx.write('半导体物理/reading.pdf','neutral content'); await ctx.scan(false,path.dirname(target));
    assert.equal(ctx.browse().entries[0].course.courseId,'semiconductor'); assert.equal(ctx.parses,0);
  }));
  void test('manual K.2.5 overrides dominate rules, support course unassociation and virtual category filters', () => fixture(async ctx => {
    ctx.write('星光场与磁性材料/课件/lecture.pdf','Homework\n1. Explain'); await ctx.scan(true); const entry=ctx.browse({query:'lecture'}).entries[0];
    await ctx.manager.setProfileOverride(entry.hash,{category:'note',courseName:'半导体物理'}); let next=ctx.browse({course:'半导体物理',category:'note'}); assert.equal(next.total,1); assert.equal(next.entries[0].categorySource,'user');
    await ctx.manager.setProfileOverride(entry.hash,{category:'note',courseName:''}); next=ctx.browse({course:'待确认'}); assert.equal(next.total,1);
  }));
  void test('current K.2.5 cached profile is displayed without AI; obsolete parser cache is ignored', () => fixture(async ctx => {
    ctx.write('reading.pdf','text'); await ctx.scan(true); const entry=ctx.browse({query:'reading.pdf'}).entries[0],now=new Date().toISOString();
    const row={id:'prior-profile',file_hash:entry.hash,parser_version:'document-parser-v1',analysis_version:'knowledge-profile-v1',category:'textbook',confidence:.9,course_name:'半导体物理',title:'Reading',language:'zh',has_assignment:0,has_exercises:0,has_solution:0,candidate_pages_json:'[]',evidence_json:'[]',status:'completed',provider_key:'cached',model:'prior',service:'offline-cache',attempt_id:'prior',source_stamp:'prior',hints_json:'{}',sampled_pages_json:'[1]',sampled_characters:4,partial:0,created_at:now,updated_at:now};
    ctx.sql(db=>db.prepare(`INSERT INTO knowledge_document_profiles(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`).run(...Object.values(row)));
    let next=ctx.browse({query:'reading.pdf'}).entries[0]; assert.equal(next.category,'textbook'); assert.equal(next.categorySource,'ai'); assert.equal(next.course.courseName,'半导体物理');
    ctx.sql(db=>db.prepare("UPDATE knowledge_documents SET parser_version='old'").run()); next=ctx.browse({query:'reading.pdf'}).entries[0]; assert.equal(next.category,'other'); assert.equal(next.course.courseName,null);
  }));
  void test('scan with local recognition automatically parses and detects assignments, with no AI dependency', () => fixture(async ctx => {
    ctx.write('星光场与磁性材料/课件/2.2 磁畴.pdf','介绍\fHomework\f1. Explain\fAnswers'); await ctx.scan(true);
    const result=ctx.browse({course:'星光场与磁性物理',category:'assignment'}); assert.equal(result.total,1); const entry=result.entries[0]; assert.equal(entry.hasAssignment,false); assert(entry.assignmentLocations.some(section=>section.status==='candidate')); assert.equal(entry.status,'ready');
    const file=ctx.manager.getExplorerFile(ctx.folder.id,entry.key); assert.deepEqual(file.assignmentSections.map(section=>[section.sectionType,section.pageStart,section.pageEnd]),[['assignment',2,3],['solution',4,4]]);
    await ctx.manager.reviewAssignmentSection(file.assignmentSections[0].id,'confirmed'); assert.equal(ctx.browse({query:'2.2 磁畴.pdf'}).entries[0].hasAssignment,true);
    assert.equal(result.groups[0].categories.find(group=>group.category==='assignment').count,1); assert.equal(ctx.parses,1);
  }));
  void test('failure list exposes reasons and recovers one file without reparsing successful ones', () => fixture(async ctx => {
    const source = ctx.write('nested/bad.pdf', 'broken');
    ctx.write('ready.txt', 'ok');
    await ctx.scan(true);
    const page = ctx.browse({ failedOnly: true });
    assert.equal(page.total, 1);
    assert(page.entries[0].failure.reason);
    assert.equal(page.summary.failed, 1);
    assert.throws(() => ctx.browse({ failedOnly: 'true' }), /浏览参数/);
    page.entries[0].name = 'mutated';
    assert.equal(ctx.browse({ failedOnly: true }).entries[0].name, 'bad.pdf');
    assert.equal(ctx.browse({ query: 'bad.pdf' }).entries[0].failure, undefined);
    fs.writeFileSync(source, 'readable');
    await ctx.manager.scanFolder(ctx.folder.id, { recognize: true });
    await ctx.manager.whenIdle();
    assert.equal(ctx.browse({ failedOnly: true }).total, 0);
    assert.equal(ctx.parses, 3);
  }));
  void test('one failed parse does not interrupt scan/other files; unchanged failures are not repeatedly reparsed', () => fixture(async ctx => {
    ctx.write('a-bad.pdf','broken'); ctx.write('b-good.txt','Homework\n1. Explain'); ctx.write('c-old.ppt','unparsed old office'); await ctx.scan(true);
    const result=ctx.browse({query:'.'}); assert.equal(result.summary.files,3); assert.equal(result.summary.failed,1); assert.equal(result.summary.unsupported,1);
    assert.equal(result.entries.find(node=>node.name==='b-good.txt').assignmentCount,1); const parses=ctx.parses; await ctx.scan(true); assert.equal(ctx.parses,parses);
  }));
  void test('re-entry, refresh, restart and unchanged scans reuse parser and Section cache', () => fixture(async ctx => {
    ctx.write('lecture.txt','Homework\n1. A'); await ctx.scan(true); const entry=ctx.browse({query:'lecture'}).entries[0], file=ctx.manager.getExplorerFile(ctx.folder.id,entry.key), section=file.assignmentSections[0];
    await ctx.manager.reviewAssignmentSection(section.id,'confirmed'); await ctx.restart(); ctx.browse(); ctx.browse({query:'lecture'}); await ctx.scan(true);
    assert.equal(ctx.parses,1); assert.equal(ctx.manager.getAssignmentSections(`document_${entry.hash}`)[0].id,section.id); assert.equal(ctx.manager.getAssignmentSections(`document_${entry.hash}`)[0].status,'confirmed');
  }));
  void test('ordinary file open resolves the exact indexed duplicate location, blocks arbitrary keys and live modifications', () => fixture(async ctx => {
    const a=ctx.write('a.bin','same'),b=ctx.write('nested/b.bin','same'); await ctx.scan(); const entries=ctx.browse({query:'.bin'}).entries;
    assert.equal(entries.length,2); assert.equal(entries[0].hash,entries[1].hash); const second=entries.find(node=>node.name==='b.bin');
    assert.equal((await ctx.manager.resolveExplorerFile(ctx.folder.id,second.key)).path,b); await assert.rejects(ctx.manager.resolveExplorerFile(ctx.folder.id,'C:\\arbitrary.exe'));
    fs.writeFileSync(b,'different'); await assert.rejects(ctx.manager.resolveExplorerFile(ctx.folder.id,second.key),/变化/); assert.equal(fs.readFileSync(a,'utf8'),'same');
  }));
  void test('large unsupported files remain stream-indexed and can resolve without the parser 64 MiB limit', () => fixture(async ctx => {
    const target=ctx.write('archive.bin',Buffer.alloc(65*1024*1024,17)); await ctx.scan(true); const entry=ctx.browse().entries[0]; assert.equal(entry.status,'unsupported'); assert.equal(ctx.parses,0);
    assert.equal((await ctx.manager.resolveExplorerFile(ctx.folder.id,entry.key)).path,target);
  }));
  void test('moves preserve hash/Section/Citation and update location without duplicate missing entries', () => fixture(async ctx => {
    const original=ctx.write('a.txt','Homework\n1. A'); await ctx.scan(true); const entry=ctx.browse({query:'a.txt'}).entries[0], section=ctx.manager.getExplorerFile(ctx.folder.id,entry.key).assignmentSections[0];
    const citation=await ctx.manager.createAssignmentCitation(section.id); const moved=path.join(ctx.source,'moved.txt'); fs.renameSync(original,moved); await ctx.scan(true);
    const next=ctx.browse({query:'.txt'}); assert.equal(next.total,1); assert.equal(next.entries[0].hash,entry.hash); assert.equal(next.entries[0].name,'moved.txt');
    assert.equal((await ctx.manager.resolveCitation(citation)).file.path,moved); assert.equal(ctx.parses,1);
  }));
  void test('changed hash automatically reparses and invalidates old assignment identity', () => fixture(async ctx => {
    const target=ctx.write('a.txt','Homework\n1. A'); await ctx.scan(true); const entry=ctx.browse({query:'a.txt'}).entries[0], section=ctx.manager.getExplorerFile(ctx.folder.id,entry.key).assignmentSections[0];
    fs.writeFileSync(target,'Homework\n1. Changed'); await ctx.scan(true); const next=ctx.browse({query:'a.txt'}).entries[0]; assert.notEqual(next.hash,entry.hash); assert.equal(ctx.parses,2);
    assert.equal(ctx.manager.validateSection(section.id).status,'invalid_file_changed'); assert.equal(ctx.manager.getExplorerFile(ctx.folder.id,next.key).document.status,'completed');
  }));
  void test('deleted files remain visible as missing; removing index deletes only browser metadata', () => fixture(async ctx => {
    const deleted=ctx.write('gone.txt'),kept=ctx.write('keep.txt'); await ctx.scan(); fs.unlinkSync(deleted); await ctx.scan();
    const missing=ctx.browse({query:'gone'}).entries[0]; assert.equal(missing.status,'missing'); assert.equal(ctx.browse().summary.missing,1); await assert.rejects(ctx.manager.resolveExplorerFile(ctx.folder.id,missing.key),/不存在/);
    await ctx.manager.removeFolder(ctx.folder.id); assert(fs.existsSync(kept)); ctx.sql(db=>assert.equal(db.prepare('SELECT count(*) AS n FROM knowledge_explorer_nodes').get().n,0));
  }));
  void test('browse reads only indexed metadata even when a root goes offline; scan preserves prior snapshot on failure', () => fixture(async ctx => {
    ctx.write('lecture.txt'); await ctx.scan(); const before=ctx.browse({query:'lecture'}); fs.renameSync(ctx.source,`${ctx.source}-offline`);
    try { assert.deepEqual(ctx.browse({query:'lecture'}),before); await assert.rejects(ctx.manager.scanFolder(ctx.folder.id)); assert.deepEqual(ctx.browse({query:'lecture'}),before); }
    finally { fs.renameSync(`${ctx.source}-offline`,ctx.source); }
  }));
  void test('v7 migration backfills nested browser paths without reading originals or reparsing', () => fixture(async ctx => {
    ctx.write('nested/a.txt'); await ctx.scan(); ctx.sql(db=>db.exec('DROP TABLE knowledge_explorer_nodes; PRAGMA user_version=7'));
    fs.renameSync(ctx.source,`${ctx.source}-offline`); try { await ctx.restart(); assert.equal(ctx.browse({query:'a.txt'}).total,1); assert(ctx.manager.listExplorerDirectories(ctx.folder.id).some(node=>node.name==='nested')); assert.equal(ctx.parses,0); }
    finally { fs.renameSync(`${ctx.source}-offline`,ctx.source); }
    ctx.sql(db=>{assert.equal(db.prepare('PRAGMA user_version').get().user_version,8); assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);});
  }));
  void test('local search and Citation remain available after automatic parsing, with metadata-only new storage', () => fixture(async ctx => {
    const original=ctx.write('课件/lecture.txt','Homework\n1. Magnetic domain structure'); const bytes=fs.readFileSync(original),mtime=fs.statSync(original).mtimeMs; await ctx.scan(true);
    const hit=(await ctx.manager.searchDocuments({query:'Magnetic'})).hits[0]; assert(hit); const citation=await ctx.manager.createCitation(hit.source); assert.equal((await ctx.manager.resolveCitation(citation)).file.path,original);
    ctx.sql(db=>{const row=db.prepare("SELECT * FROM knowledge_explorer_nodes WHERE kind='file'").get(); assert(!Object.values(row).some(value=>String(value).includes('Magnetic domain structure')));});
    assert.deepEqual(fs.readFileSync(original),bytes); assert.equal(fs.statSync(original).mtimeMs,mtime); assert(fs.readdirSync(ctx.data).every(name=>/^knowledge.sqlite(?:-wal|-shm)?$/.test(name)));
  }));
})().catch(error=>{console.error(error);process.exitCode=1;});

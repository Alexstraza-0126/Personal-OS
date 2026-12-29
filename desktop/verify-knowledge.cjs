const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const ts = require('typescript');

function loadCore(overrides = {}) {
  const cache = new Map();
  const load = filename => {
    if (cache.has(filename)) return cache.get(filename).exports;
    const loaded = { exports: {} }; cache.set(filename, loaded);
    const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
      if (!name.startsWith('.')) return overrides[name] ?? require(name);
      if (path.extname(name)) return require(path.resolve(path.dirname(filename),name));
      return load(path.resolve(path.dirname(filename), `${name}.ts`));
    }, loaded);
    return loaded.exports;
  };
  return load(path.join(__dirname, '../lib/knowledge/knowledge-manager.ts'));
}
const { KnowledgeManager } = loadCore();
const sha = value => createHash('sha256').update(value).digest('hex');
async function fixture(run, Manager = KnowledgeManager) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-knowledge-'));
  const source = path.join(root, '大学资料'), data = path.join(root, 'app-data');
  fs.mkdirSync(source); fs.mkdirSync(data);
  const database = path.join(data, 'qishi-knowledge.sqlite');
  const manager = new Manager(database);
  try { await run({ root, source, data, database, manager }); }
  finally {
    await manager.close();
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('qishi-knowledge-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

void test('add directory, recurse all regular extensions, keep unsupported files, persist metadata only', () => fixture(async ({ source, data, database, manager }) => {
  const nested = path.join(source, '课程'); fs.mkdirSync(nested);
  for (const [index, extension] of ['PDF', 'docx', 'pptx', 'txt', 'md', 'png', 'doc', 'exe'].entries()) {
    fs.writeFileSync(path.join(nested, `资料.${extension}`), `private-content-${index}`);
  }
  const before = fs.readdirSync(nested).map(name => [name, fs.readFileSync(path.join(nested, name))]);
  const folder = await manager.addFolder(source);
  assert.equal(folder.lastScanTime, null);
  const scan = await manager.scanFolder(folder.id);
  assert.equal(scan.folder.fileCount, 8); assert.equal(scan.scannedFiles, 8);
  const { files, total } = manager.listFiles(); assert.equal(total, 8);
  assert.equal(files.find(file => file.extension === 'pdf').hash, sha('private-content-0'));
  assert(files.every(file => path.isAbsolute(file.path) && file.size > 0 && file.createdAt && file.modifiedAt && file.indexedAt));
  assert.deepEqual(fs.readdirSync(nested).map(name => [name, fs.readFileSync(path.join(nested, name))]), before);
  assert.deepEqual(fs.readdirSync(data).sort(), ['qishi-knowledge.sqlite', 'qishi-knowledge.sqlite-shm', 'qishi-knowledge.sqlite-wal'], 'Only SQLite database and WAL sidecars; no copied documents');
  assert(!fs.readFileSync(database).includes(Buffer.from('private-content-0')), 'Database must not store file content');
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name),
      [
        'knowledge_assignment_sections',
        'knowledge_citations',
        'knowledge_classification_reviews',
        'knowledge_classifications',
        'knowledge_document_pages',
        'knowledge_document_profile_overrides',
        'knowledge_document_profiles',
        'knowledge_document_title_origins',
        'knowledge_documents',
        'knowledge_explorer_nodes',
        'knowledge_file_locations',
        'knowledge_files',
        'knowledge_folders',
        'knowledge_page_search',
        'knowledge_page_search_config',
        'knowledge_page_search_data',
        'knowledge_page_search_docsize',
        'knowledge_page_search_idx',
        'knowledge_search_meta',
        'knowledge_search_pages',
      ]);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally { db.close(); }
}));

void test('rescan rehashes edits even if size and modification timestamp are unchanged', () => fixture(async ({ source, manager }) => {
  const file = path.join(source, 'notes.txt'); fs.writeFileSync(file, 'first');
  const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
  const before = manager.listFiles().files[0], stat = fs.statSync(file);
  fs.writeFileSync(file, 'other'); fs.utimesSync(file, stat.atime, stat.mtime);
  await manager.scanFolder(folder.id);
  const after = manager.listFiles().files[0];
  assert.notEqual(before.hash, after.hash); assert.equal(after.hash, sha('other')); assert.equal(manager.listFiles().total, 1);
}));

void test('rename preserves identity; deletion removes index; unchanged rescan is idempotent', () => fixture(async ({ source, manager }) => {
  const oldPath = path.join(source, '半导体.pdf'), newPath = path.join(source, '改名.pdf'); fs.writeFileSync(oldPath, 'course');
  const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
  const before = manager.listFiles().files[0];
  fs.renameSync(oldPath, newPath); await manager.scanFolder(folder.id);
  assert.equal(manager.listFiles().files[0].id, before.id); assert.equal(manager.listFiles().files[0].path, newPath);
  await manager.scanFolder(folder.id); assert.equal(manager.listFiles().total, 1);
  fs.unlinkSync(newPath); await manager.scanFolder(folder.id); assert.equal(manager.listFiles().total, 0);
}));

void test('identical content across folders is one file; all names remain searchable; removing a root preserves the other', () => fixture(async ({ root, source, manager }) => {
  const backup = path.join(root, 'backup'); fs.mkdirSync(backup);
  fs.writeFileSync(path.join(source, '半导体.pdf'), 'same'); fs.writeFileSync(path.join(backup, '别名.pdf'), 'same');
  const a = await manager.addFolder(source), b = await manager.addFolder(backup);
  await manager.scanFolder(a.id); await manager.scanFolder(b.id);
  assert.equal(manager.listFiles().total, 1); assert.equal(manager.listFiles().files[0].locations.length, 2);
  assert.equal(manager.searchFiles('别名').total, 1); assert.equal(manager.listFiles({ folderId: b.id }).total, 1);
  const id = manager.listFiles().files[0].id;
  await manager.removeFolder(a.id);
  assert.equal(manager.listFiles().files[0].id, id); assert.equal(manager.listFiles().files[0].sourceFolderId, b.id);
  assert.equal(fs.readFileSync(path.join(source, '半导体.pdf'), 'utf8'), 'same');
  await manager.removeFolder(b.id); assert.equal(manager.listFiles().total, 0);
  assert.equal(fs.readFileSync(path.join(backup, '别名.pdf'), 'utf8'), 'same');
}));

void test('same-folder duplicates split on edit and merge when content matches again', () => fixture(async ({ source, manager }) => {
  const a = path.join(source, 'a.md'), b = path.join(source, 'b.md'); fs.writeFileSync(a, 'same'); fs.writeFileSync(b, 'same');
  const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
  assert.equal(manager.listFolders()[0].fileCount, 1); assert.equal(manager.listFolders()[0].locationCount, 2);
  fs.writeFileSync(b, 'different'); await manager.scanFolder(folder.id); assert.equal(manager.listFiles().total, 2);
  fs.writeFileSync(a, 'different'); await manager.scanFolder(folder.id); assert.equal(manager.listFiles().total, 1);
  fs.unlinkSync(a); await manager.scanFolder(folder.id); assert.equal(manager.listFiles().files[0].path, b);
}));

void test('cross-root move keeps content identity even when source is pruned first', () => fixture(async ({ root, source, manager }) => {
  const target = path.join(root, 'destination'); fs.mkdirSync(target);
  const oldPath = path.join(source, 'homework.docx'), newPath = path.join(target, 'homework.docx'); fs.writeFileSync(oldPath, 'work');
  const a = await manager.addFolder(source), b = await manager.addFolder(target); await manager.scanFolder(a.id);
  const id = manager.listFiles().files[0].id;
  fs.renameSync(oldPath, newPath); await manager.scanFolder(a.id); assert.equal(manager.listFiles().total, 0);
  await manager.scanFolder(b.id); assert.equal(manager.listFiles().files[0].id, id);
}));

void test('duplicate and overlapping directory registration is idempotent without losing source membership', () => fixture(async ({ source, manager }) => {
  const child = path.join(source, 'nested'); fs.mkdirSync(child); fs.writeFileSync(path.join(child, 'note.txt'), 'note');
  const folder = await manager.addFolder(source);
  assert.equal((await manager.addFolder(path.join(source, '.'))).id, folder.id);
  if (process.platform === 'win32') assert.equal((await manager.addFolder(source.toUpperCase())).id, folder.id);
  const nested = await manager.addFolder(child); await manager.scanFolder(folder.id); await manager.scanFolder(nested.id);
  assert.equal(manager.listFiles().total, 1); assert.equal(manager.listFiles().files[0].locations.length, 2);
  await manager.removeFolder(folder.id); assert.equal(manager.listFiles().total, 1);
}));

void test('missing/offline root preserves prior snapshot and last successful scan; restored root can rescan', () => fixture(async ({ source, manager }) => {
  fs.writeFileSync(path.join(source, 'notes.txt'), 'notes'); const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
  const before = manager.listFiles(), lastScan = manager.listFolders()[0].lastScanTime;
  fs.renameSync(source, `${source}-offline`);
  await assert.rejects(manager.scanFolder(folder.id)); assert.deepEqual(manager.listFiles(), before);
  assert.equal(manager.listFolders()[0].lastScanTime, lastScan);
  fs.renameSync(`${source}-offline`, source); await manager.scanFolder(folder.id);
}));

void test('an unreadable subtree aborts cleanup rather than deleting indexed files', async () => {
  let blocked = false;
  const { KnowledgeManager: Manager } = loadCore({ 'node:fs/promises': { ...fsp,
    readdir: async (...args) => { if (blocked && path.basename(args[0]) === 'restricted') throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); return fsp.readdir(...args); },
  } });
  await fixture(async ({ source, manager }) => {
    const restricted = path.join(source, 'restricted'); fs.mkdirSync(restricted); fs.writeFileSync(path.join(restricted, 'note.md'), 'secret');
    const folder = await manager.addFolder(source); await manager.scanFolder(folder.id); const before = manager.listFiles();
    blocked = true; await assert.rejects(manager.scanFolder(folder.id), /permission denied/); assert.deepEqual(manager.listFiles(), before);
  }, Manager);
});

void test('a file modified during hashing aborts the snapshot', async () => {
  let mutate = false;
  const { KnowledgeManager: Manager } = loadCore({ 'node:fs/promises': { ...fsp,
    open: async (...args) => {
      const handle = await fsp.open(...args), original = handle.createReadStream.bind(handle);
      handle.createReadStream = options => {
        const stream = original(options);
        if (mutate) stream.once('end', () => fs.appendFileSync(args[0], 'changed'));
        return stream;
      };
      return handle;
    },
  } });
  await fixture(async ({ source, manager }) => {
    fs.writeFileSync(path.join(source, 'notes.txt'), 'old'); const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
    const before = manager.listFiles(); mutate = true;
    await assert.rejects(manager.scanFolder(folder.id), /正在修改/); assert.deepEqual(manager.listFiles(), before);
  }, Manager);
});

void test('SQLite failure rolls back pruning, inserts, and last scan time atomically', () => fixture(async ({ source, manager, database }) => {
  const file = path.join(source, 'keep.txt'); fs.writeFileSync(file, 'first'); const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
  const before = manager.listFiles(), folders = manager.listFolders(); fs.writeFileSync(file, 'changed');
  const db = new DatabaseSync(database);
  try {
    db.exec("CREATE TRIGGER fail_location BEFORE INSERT ON knowledge_file_locations BEGIN SELECT RAISE(ABORT, 'injected failure'); END;");
    await assert.rejects(manager.scanFolder(folder.id), /injected failure/);
    assert.deepEqual(manager.listFiles(), before); assert.deepEqual(manager.listFolders(), folders);
    db.exec('DROP TRIGGER fail_location'); await manager.scanFolder(folder.id); assert.equal(manager.listFiles().files[0].hash, sha('changed'));
  } finally { db.close(); }
}));

void test('pause, resume, concurrent scan/removal, and queue recovery', () => fixture(async ({ source, manager }) => {
  fs.writeFileSync(path.join(source, 'notes.txt'), 'notes'); const folder = await manager.addFolder(source);
  await manager.setFolderEnabled(folder.id, false); await assert.rejects(manager.scanFolder(folder.id), /暂停/);
  await manager.setFolderEnabled(folder.id, true); const scan = manager.scanFolder(folder.id); const remove = manager.removeFolder(folder.id);
  await scan; await remove; assert.equal(manager.listFiles().total, 0); assert.equal(manager.listFolders().length, 0);
  assert(fs.existsSync(path.join(source, 'notes.txt')));
}));

void test('search is literal, paginated and validated; restart preserves index', () => fixture(async ({ source, manager, database }) => {
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(source, `note-${i}.txt`), String(i));
  fs.writeFileSync(path.join(source, '100%_notes.txt'), 'percent'); const folder = await manager.addFolder(source); await manager.scanFolder(folder.id);
  assert.equal(manager.searchFiles('NOTE').total, 7); assert.equal(manager.searchFiles('%_').total, 1);
  assert.equal(manager.searchFiles("' OR 1=1 --").total, 0);
  const one = manager.listFiles({ limit: 3 }), two = manager.listFiles({ limit: 3, offset: 3 });
  assert.equal(one.files.length, 3); assert.equal(two.files.length, 3); assert(!one.files.some(a => two.files.some(b => a.id === b.id)));
  assert.throws(() => manager.listFiles({ limit: 501 }), /参数/); await assert.rejects(manager.addFolder('relative'), /绝对/);
  await assert.rejects(manager.addFolder(path.join(source, 'note-0.txt')), /文件夹/);
  const before = manager.listFiles(), folders = manager.listFolders(); await manager.close(); const reopened = new KnowledgeManager(database);
  try { assert.deepEqual(reopened.listFiles(), before); assert.deepEqual(reopened.listFolders(), folders); }
  finally { await reopened.close(); }
}));

void test('directory junctions and link cycles are skipped without indexing outside files', () => fixture(async ({ root, source, manager }) => {
  const outside = path.join(root, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'private.txt'), 'outside');
  fs.symlinkSync(outside, path.join(source, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.symlinkSync(source, path.join(source, 'cycle'), process.platform === 'win32' ? 'junction' : 'dir');
  const folder = await manager.addFolder(source); const result = await manager.scanFolder(folder.id);
  assert.equal(result.skippedLinks, 2); assert.equal(manager.listFiles().total, 0);
}));

void test('native picker cancellation writes nothing and preload cannot add arbitrary renderer paths', async () => {
  const { registerKnowledgeBridge } = require('./knowledge-bridge.cjs'); const handlers = new Map(); let called = 0;
  const bridge = registerKnowledgeBridge({ app: { getPath: () => { throw new Error('No DB should be opened'); } },
    handle: (name, fn) => handlers.set(name, fn), chooseLocalFiles: async options => { called++; assert.deepEqual(options.properties, ['openDirectory']); return { canceled: true, filePaths: [] }; } });
  assert.equal(await handlers.get('qishi:knowledge:add-folder')(null, 'C:/unrequested'), null); assert.equal(called, 1); assert.equal(bridge.isInitialized(), false);
  let exposed;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), { require: () => ({
    contextBridge: { exposeInMainWorld: (_name, value) => { exposed = value; } }, ipcRenderer: { invoke: (...args) => args },
  }) });
  assert.deepEqual(Array.from(exposed.knowledge.addFolder('ignored')), ['qishi:knowledge:add-folder']);
  assert.equal(typeof exposed.addCourseMaterials, 'function', 'Local Copy remains available');
  assert.equal(typeof exposed.knowledge.scanFolder, 'function');
});

void test('external folder registration rechecks the managed root inside the shared file queue', () => fixture(async ({ root, source }) => {
  const { registerKnowledgeBridge } = require('./knowledge-bridge.cjs');
  const handlers = new Map();
  let managedRoot = path.join(root, 'managed');
  const bridge = registerKnowledgeBridge({
    app: { getPath: () => assert.fail('a rejected root must leave the index closed') },
    handle: (name, fn) => handlers.set(name, fn),
    chooseLocalFiles: async () => ({ canceled: false, filePaths: [source] }),
    getManagedRoot: async () => managedRoot,
    withMaterialQueue: async run => {
      // A queued relocation finishes between the directory picker and registration.
      managedRoot = source;
      return run();
    },
  });
  await assert.rejects(handlers.get('qishi:knowledge:add-folder')(null), /外部索引目录须与托管资料目录分开/);
  assert.equal(bridge.isInitialized(), false);
}));

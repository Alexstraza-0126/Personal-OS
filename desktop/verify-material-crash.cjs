const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { createPersonalToolsAuthority } = require('./personal-tools-bridge.cjs');
const { backupProfile, restoreProfile } = require('../tooling/profile-maintenance.cjs');
const path = require('node:path');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { registerManagedMaterials } = require('../modules/knowledge/main.cjs');

async function open(root) {
  const store = new PersonalOsStore(path.join(root, 'qishi-personal-os.sqlite'));
  return store.open(path.join(root, 'legacy.json'), { courses: [], materials: [] });
}

async function move(root, stage) {
  const store = await open(root);
  const source = store.readState().materials[0].storedPath;
  const handlers = new Map();
  async function pause(point) {
    if (point !== stage) return;
    process.send(point);
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  registerManagedMaterials({
    app: { getPath: () => root }, externalRoots: async () => [],
    handleMaterial: (name, handler) => handlers.set(name, handler),
    readStateCache: () => store.readState(), loadStateFile: async () => store.readState(),
    persistState: async patch => {
      store.savePatch(patch);
      await pause('commit');
    },
    fileSystem: {
      ...fs,
      async copyFile(...args) {
        if (stage === 'partial' && !path.basename(args[1]).startsWith('.qishi-import-')) {
          await fs.writeFile(args[1], (await fs.readFile(args[0])).subarray(0, 4096), { flag: 'wx' });
          await pause('partial');
        }
        await fs.copyFile(...args);
        await pause(path.basename(args[1]).startsWith('.qishi-import-') ? 'stage' : 'publish');
      },
      async link(...args) {
        if (stage === 'partial') throw Object.assign(new Error('synthetic volume'), { code: 'ENOTSUP' });
        await fs.link(...args);
        await pause('publish');
      },
      async unlink(file) {
        await fs.unlink(file);
        if (file === source) await pause('cleanup');
      },
    },
  });
  await handlers.get('qishi:material:move')(null, source, 'next');
  throw Error('Missed kill point');
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const collection = { id: 'test', name: '合成课程', directoryReady: true };
async function verify(stage, workspace, KnowledgeManager) {
  const fixture = await fs.mkdtemp(path.join(workspace, 'm9-material-'));
  const root = path.join(fixture, 'profile');
  const external = path.join(fixture, 'external');
  const original = path.join(external, 'lesson.txt');
  const knowledgePath = path.join(root, 'qishi-knowledge.sqlite');
  const directory = path.join(root, 'course-materials', 'test');
  const source = path.join(directory, 'lesson.txt');
  const target = path.join(directory, 'next', 'lesson.txt');
  const bytes = Buffer.alloc(65536, 42);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(source, bytes);
  await fs.mkdir(external);
  await fs.writeFile(original, bytes);
  const manager = new KnowledgeManager(knowledgePath);
  let folder, indexed;
  try {
    folder = await manager.addFolder(external);
    await manager.scanFolder(folder.id);
    indexed = manager.listFiles().files[0];
    assert.equal(indexed.hash, digest(bytes));
  } finally { await manager.close(); }
  const initial = await open(root);
  initial.savePatch({ materialCollections: [collection], materials: [{ id: 'stable', topic: '合成主题', storedPath: source, courseId: 'test', name: 'lesson.txt' }] });
  initial.close();
  const child = fork(__filename, [root, stage], { windowsHide: true });
  const exited = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
  try {
    const result = await Promise.race([once(child, 'message'), exited]);
    assert.equal(result[0], stage);
    assert.ok(child.kill('SIGKILL'));
    await exited;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
  }
  let reopened = await open(root);
  try {
    const rows = reopened.readState().materials;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, 'stable');
    assert.equal(rows[0].storedPath, ['commit', 'cleanup'].includes(stage) ? target : source);
    assert.deepEqual(await fs.readFile(rows[0].storedPath), bytes);
    assert.equal(reopened.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    if (stage === 'cleanup') await assert.rejects(fs.stat(source), { code: 'ENOENT' });
    assert.equal(rows[0].topic, '合成主题');
    const handlers = new Map();
    const authority = createPersonalToolsAuthority([], () => ({}));
    const migrated = path.join(fixture, 'migrated');
    const trash = path.join(fixture, 'trash');
    let rejectTrash = true;
    registerManagedMaterials({
      app: { getPath: () => root },
      shell: { trashItem: async file => {
        if (rejectTrash) throw new Error('trash unavailable');
        await fs.rename(file, trash);
      } },
      chooseLocalFiles: async () => ({ filePaths: [migrated] }),
      externalRoots: async () => [external],
      handleMaterial: (name, handler) => handlers.set(name, handler),
      readStateCache: () => reopened.readState(), loadStateFile: async () => reopened.readState(),
      checkSyncBasis: (_event, input) => authority.assertLegacy(input, true),
      persistState: async patch => reopened.savePatch(patch),
    });
    const call = (name, ...args) => handlers.get('qishi:material:' + name)({ sender: {} }, ...args);
    const basis = () => ({ profileGeneration: authority.generation, collections: [collection],
      expectedCollections: reopened.readState().materialCollections });
    await assert.rejects(call('sync', { ...basis(), profileGeneration: 'previous' }), /档案代次/);
    await assert.rejects(call('sync', { ...basis(), expectedCollections: [] }), /VERSION_CONFLICT/);
    const residue = (await fs.readdir(path.dirname(target))).filter(name => name.startsWith('.qishi-import-'));
    if (['partial', 'publish', 'commit'].includes(stage)) {
      if (stage === 'partial') assert.equal((await fs.stat(target)).size, 4096);
      await assert.rejects(call('sync', basis()), /未登记副本/);
      assert.deepEqual(reopened.readState().materials, rows);
      const other = rows[0].storedPath === target ? source : target;
      assert.equal((await fs.stat(other)).size, stage === 'partial' ? 4096 : bytes.length);
      // Simulate explicit offline review by moving the unregistered copy out of the library.
      await fs.rename(other, path.join(fixture, 'unregistered'));
    }
    for (const name of residue) {
      const temp = path.join(path.dirname(target), name);
      assert.equal(digest(await fs.readFile(temp)), indexed.hash);
      await fs.rename(temp, path.join(fixture, name));
    }
    for (let index = 0; index < 2; index++) {
      const synced = await call('sync', basis());
      assert.equal(synced.materials.length, 1);
      assert.equal(synced.materials[0].id, 'stable');
      assert.equal(synced.materials[0].courseId, 'test');
      assert.equal(synced.materials[0].topic, '合成主题');
      assert.equal(digest(await fs.readFile(synced.materials[0].storedPath)), indexed.hash);
    }
    await fs.mkdir(migrated);
    await call('choose-root');
    const relocated = (await call('sync', basis())).materials;
    assert.equal(relocated.length, 1);
    assert.equal(relocated[0].id, 'stable');
    assert.equal(relocated[0].storedPath, path.join(migrated, path.relative(path.join(root, 'course-materials'), rows[0].storedPath)));
    assert.equal(digest(await fs.readFile(relocated[0].storedPath)), indexed.hash);
    assert.deepEqual(await fs.readFile(rows[0].storedPath), bytes);
    await assert.rejects(call('remove-folder', collection.id), /trash unavailable/);
    assert.deepEqual(reopened.readState().materials, relocated);
    assert.deepEqual(await fs.readFile(relocated[0].storedPath), bytes);
    if (stage === 'partial') {
      reopened.close();
      const backup = path.join(fixture, 'backup'), restored = path.join(fixture, 'restored');
      const manifest = await backupProfile(root, backup);
      assert.deepEqual(manifest.databases.map(entry => entry.version), [5, 8]);
      await restoreProfile(backup, restored);
      const copy = await open(restored);
      try {
        const [material] = copy.readState().materials;
        assert.equal(material.id, 'stable');
        assert.equal(digest(await fs.readFile(material.storedPath)), indexed.hash);
      } finally { copy.close(); }
      await assert.rejects(restoreProfile(backup, root, {
        replace: true, publish: async () => { throw new Error('cutback'); },
      }), /cutback/);
      reopened = await open(root);
      assert.deepEqual(reopened.readState().materials, relocated);
    }
    const beforeDelete = basis();
    rejectTrash = false;
    await call('remove-folder', collection.id);
    await assert.rejects(call('sync', beforeDelete), /VERSION_CONFLICT/);
    assert.equal((await call('sync', { ...basis(), collections: [] })).materials.length, 0);
    assert.deepEqual(await fs.readFile(rows[0].storedPath), bytes);
    assert.deepEqual(await fs.readFile(original), bytes);
    const knowledge = new KnowledgeManager(knowledgePath);
    try {
      await knowledge.scanFolder(folder.id);
      const after = knowledge.listFiles();
      assert.equal(after.total, 1);
      assert.equal(after.files[0].id, indexed.id);
      assert.equal(after.files[0].sourceFolderId, folder.id);
      assert.equal(after.files[0].hash, digest(bytes));
      assert.equal(after.files[0].path, original);
    } finally { await knowledge.close(); }
    console.log('PASS SIGKILL', stage, 'stable ID, SHA-256, source, resync, relocation, category rollback');
  } finally {
    reopened.close();
    await fs.rm(fixture, { recursive: true, force: true });
  }
}

async function run() {
  if (process.send) return move(process.argv[2], process.argv[3]);
  const workspace = path.join(__dirname, '../work/material-recovery');
  const runtime = path.join(workspace, 'runtime');
  await fs.mkdir(workspace, { recursive: true });
  const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs');
  await buildKnowledgeRuntime(runtime);
  const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
  for (const stage of ['stage', 'partial', 'publish', 'commit', 'cleanup']) {
    await verify(stage, workspace, KnowledgeManager);
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });

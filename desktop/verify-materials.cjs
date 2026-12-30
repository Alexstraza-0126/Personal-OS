const vm = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { PersonalOsStore } = require('./personal-os-store.cjs');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-library-check-'));
  const handlers = new Map();
  const stores = [];
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  let chosenFolder;
  let focused = 0;
  const openedPaths = [];
  const trashedPaths = [];
  const testWindow = { isDestroyed: () => false, focus: () => { focused++; }, webContents: { focus: () => { focused++; } } };
  const electron = {
    app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: { showOpenDialog: async () => ({ canceled: !chosenFolder, filePaths: chosenFolder ? [chosenFolder] : [] }) },
    shell: {
      openPath: async (target) => { openedPaths.push(target); return ''; },
      trashItem: async (target) => { trashedPaths.push(target); await fs.rm(target, { recursive: true, force: false }); },
    },
    BrowserWindow: { getFocusedWindow: () => testWindow, fromWebContents: () => testWindow },
  };
  const source = await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8');
  vm.runInNewContext(source, { require: (name) => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name), __dirname, process, Buffer, structuredClone, setTimeout, clearTimeout, URL, AbortController });
  const sync = (collections) => handlers.get('qishi:material:sync')(null, collections);
  let result = await sync([{ id: 'course-a', name: '测试课程', courseKey: 'A', tone: 'blue' }]);
  const folder = path.join(root, 'course-materials', 'course-a');
  await fs.writeFile(path.join(folder, '讲义.txt'), 'test');
  result = await sync(result.collections);
  assert.equal(result.materials.length, 1);
  assert.equal(result.materials[0].name, '讲义.txt');
  await fs.rename(path.join(folder, '讲义.txt'), path.join(folder, '新讲义.txt'));
  result = await sync(result.collections);
  assert.equal(result.materials[0].name, '新讲义.txt');
  await fs.unlink(path.join(folder, '新讲义.txt'));
  result = await sync(result.collections);
  assert.equal(result.materials.length, 0);
  await fs.rmdir(folder);
  result = await sync(result.collections);
  assert.equal(result.collections.length, 0, 'Externally deleted folder must disappear');
  await handlers.get('qishi:state:save')(null, { chatHistory: [{ role: 'user', text: '历史记录测试' }] });
  assert.equal((await handlers.get('qishi:state:load')()).chatHistory[0].text, '历史记录测试');
  const persisted = stores[0].readState();
  assert.equal(persisted.chatHistory[0].text, '历史记录测试');
  const dropSource = path.join(root, '拖入验收.txt');
  await fs.writeFile(dropSource, 'drop source');
  const drop = handlers.get('qishi:material:drop');
  const imported = await drop(null, 'drop-test', [dropSource, path.join(root, 'missing.txt'), root]);
  assert.equal(imported.materials.length, 1);
  assert.equal(imported.errors.length, 2);
  assert.equal(await fs.readFile(dropSource, 'utf8'), 'drop source');
  assert.equal(await fs.readFile(imported.materials[0].storedPath, 'utf8'), 'drop source');
  const again = await drop(null, 'drop-test', [dropSource]);
  assert.notEqual(again.materials[0].storedPath, imported.materials[0].storedPath);
  const legacy = await drop(null, 'SYN20', [dropSource]);
  assert.equal(legacy.materials.length, 1);
  await assert.rejects(() => drop(null, '../escape', [dropSource]), /分类/);
  await assert.rejects(() => drop(null, 'drop-test', ['relative.txt']), /本地文件/);
  await assert.rejects(() => drop(null, 'drop-test', Array(51).fill(dropSource)), /50/);
  result = await sync([{ id: 'migration', name: '迁移验收', tone: 'blue' }]);
  const original = path.join(root, 'course-materials', 'migration', 'test.txt');
  await fs.writeFile(original, 'preserved');
  result = await sync(result.collections);
  chosenFolder = path.join(root, 'new-library');
  await fs.mkdir(chosenFolder);
  const moved = await handlers.get('qishi:material:choose-root')();
  assert.equal(await fs.readFile(original, 'utf8'), 'preserved');
  assert.equal(await fs.readFile(moved.materials[0].storedPath, 'utf8'), 'preserved');
  assert.equal(await handlers.get('qishi:material:root')(), await fs.realpath(chosenFolder));
  assert(focused >= 2, 'Native chooser must restore window and web contents focus');
  const priorFocus = focused;
  await handlers.get('qishi:focus-input')({ sender: testWindow.webContents });
  assert.equal(focused, priorFocus + 2);
  result = await sync(result.collections);
  assert.equal(result.materials.length, 4);
  chosenFolder = path.join(root, 'occupied');
  await fs.mkdir(chosenFolder);
  await fs.writeFile(path.join(chosenFolder, 'keep.txt'), 'keep');
  await assert.rejects(() => handlers.get('qishi:material:choose-root')(), /空文件夹/);
  assert.equal(await fs.readFile(path.join(chosenFolder, 'keep.txt'), 'utf8'), 'keep');
  const libraryRoot = await handlers.get('qishi:material:root')();
  const legacyFile = path.join(libraryRoot, 'migration', '839ad135-854f-4754-870f-84412a2096c9-第1章 绪论.pdf');
  await fs.writeFile(legacyFile, 'legacy');
  result = await sync(result.collections);
  assert.equal(result.materials.find((entry) => entry.storedPath === legacyFile).name, '第1章 绪论.pdf');
  const mkdir = handlers.get('qishi:material:mkdir');
  await mkdir(null, 'migration', '', '章节');
  await mkdir(null, 'migration', '章节', '复习');
  await assert.rejects(() => mkdir(null, 'migration', '../escape', 'bad'), /路径/);
  const nested = await drop(null, 'migration', [dropSource], '章节/复习');
  assert.equal(path.basename(nested.materials[0].storedPath), '拖入验收.txt');
  result = await sync(result.collections);
  assert(result.folders.some((entry) => entry.path === '章节/复习'));
  assert.equal(result.materials.find((entry) => entry.storedPath === nested.materials[0].storedPath).folder, '章节/复习');
  await handlers.get('qishi:material:move')(null, nested.materials[0].storedPath, '章节');
  result = await sync(result.collections);
  assert(result.materials.some((entry) => entry.folder === '章节' && entry.name === '拖入验收.txt'));
  await assert.rejects(() => fs.access(nested.materials[0].storedPath));
  const materialDb = stores[0].db;
  const beforeFailure = stores[0].readState().materials;
  materialDb.exec("CREATE TRIGGER m6_fail_material BEFORE UPDATE ON documents WHEN NEW.key='materials' BEGIN SELECT RAISE(ABORT,'fixture write failure'); END");
  await assert.rejects(() => drop(null, 'migration', [dropSource], '章节/复习'), /fixture write failure/);
  assert.deepEqual(stores[0].readState().materials, beforeFailure);
  assert.deepEqual(await fs.readdir(path.join(libraryRoot, 'migration', '章节', '复习')), []);
  const failureRoot = path.join(root, 'failed-root');
  await fs.mkdir(failureRoot);
  chosenFolder = failureRoot;
  await assert.rejects(() => handlers.get('qishi:material:choose-root')(), /fixture write failure/);
  assert.deepEqual(await fs.readdir(failureRoot), []);
  assert.equal(await fs.readFile(original, 'utf8'), 'preserved');
  materialDb.exec('DROP TRIGGER m6_fail_material');
  const mathDir = path.join(libraryRoot, '高数');
  const physicsDir = path.join(libraryRoot, '物理');
  const stagingDir = path.join(libraryRoot, '.qishi-copy-interrupted');
  await fs.mkdir(mathDir, { recursive: true });
  await fs.mkdir(physicsDir, { recursive: true });
  await fs.mkdir(stagingDir, { recursive: true });
  await fs.writeFile(path.join(mathDir, '讲义.txt'), 'math-notes');
  await fs.writeFile(path.join(physicsDir, '习题.txt'), 'physics-problems');
  await fs.writeFile(path.join(stagingDir, 'temp.txt'), 'staging-temp');
  const cjkSync1 = await sync(result.collections);
  assert.equal(cjkSync1.collections.filter((entry) => entry.id === '高数').length, 1);
  assert.equal(cjkSync1.collections.filter((entry) => entry.id === '物理').length, 1);
  assert(!cjkSync1.collections.some((entry) => entry.id.startsWith('.qishi-')), '.qishi-* staging dir must not be adopted');
  assert(!cjkSync1.materials.some((entry) => entry.courseId.startsWith('.qishi-')), '.qishi-* staging files must not be scanned');
  const mathLecture = cjkSync1.materials.find((entry) => entry.courseId === '高数' && entry.name === '讲义.txt');
  const physicsExercise = cjkSync1.materials.find((entry) => entry.courseId === '物理' && entry.name === '习题.txt');
  assert.equal(mathLecture?.storedPath, path.join(mathDir, '讲义.txt'));
  assert.equal(physicsExercise?.storedPath, path.join(physicsDir, '习题.txt'));
  assert(!(await fs.readdir(libraryRoot)).includes('__'), 'CJK folders must not create a ghost __ directory');
  const cjkSync2 = await sync(cjkSync1.collections);
  assert.equal(cjkSync2.collections.length, cjkSync1.collections.length);
  assert.equal(cjkSync2.materials.length, cjkSync1.materials.length);
  assert.equal(cjkSync2.collections.filter((entry) => entry.id === '高数').length, 1);
  assert.equal(cjkSync2.collections.filter((entry) => entry.id === '物理').length, 1);
  assert.equal(cjkSync2.materials.find((entry) => entry.storedPath === path.join(mathDir, '讲义.txt'))?.id, mathLecture.id);
  const openFolder = handlers.get('qishi:material:folder');
  const removeFolder = handlers.get('qishi:material:remove-folder');
  await openFolder(null, '高数');
  assert.equal(openedPaths.at(-1), mathDir);
  await mkdir(null, '物理', '', '实验');
  assert.equal((await fs.stat(path.join(physicsDir, '实验'))).isDirectory(), true);
  const droppedMath = await drop(null, '高数', [dropSource]);
  const droppedPhysics = await drop(null, '物理', [dropSource]);
  assert.equal(droppedMath.materials[0].storedPath, path.join(mathDir, '拖入验收.txt'));
  assert.equal(droppedPhysics.materials[0].storedPath, path.join(physicsDir, '拖入验收.txt'));
  const beforeRemove = await sync(cjkSync2.collections);
  assert.equal(beforeRemove.materials.filter((entry) => entry.courseId === '高数').length, 2);
  assert.equal(beforeRemove.materials.filter((entry) => entry.courseId === '物理').length, 2);
  const removed = await removeFolder(null, '高数');
  assert.equal(removed.ok, true);
  assert.equal(trashedPaths.at(-1), mathDir);
  await assert.rejects(() => fs.access(mathDir));
  assert.equal(await fs.readFile(path.join(physicsDir, '习题.txt'), 'utf8'), 'physics-problems');
  assert.equal(await fs.readFile(path.join(physicsDir, '拖入验收.txt'), 'utf8'), 'drop source');
  assert(!removed.collections.some((entry) => entry.id === '高数'));
  assert(removed.collections.some((entry) => entry.id === '物理'));
  assert(!removed.materials.some((entry) => entry.courseId === '高数'));
  assert.equal(removed.materials.filter((entry) => entry.courseId === '物理').length, 2);
  const afterRemove = await sync(removed.collections);
  assert(!afterRemove.collections.some((entry) => entry.id === '高数'));
  assert.equal(afterRemove.materials.filter((entry) => entry.courseId === '物理').length, 2);
  const addMaterial = handlers.get('qishi:material:add');
  const invalidIds = [null, undefined, 123, '../escape', '..\\escape', 'a/b', 'a\\b', 'CON', 'con.txt', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT9', '.', '..', '', '   ', 'bad:', 'trail.', 'trail ', 'null\0byte', 'ctrl\x1fchar'];
  for (const invalidId of invalidIds) {
    await assert.rejects(() => openFolder(null, invalidId), /分类标识无效/);
    await assert.rejects(() => mkdir(null, invalidId, '', 'valid-sub'), /分类标识无效/);
    await assert.rejects(() => removeFolder(null, invalidId), /分类标识无效/);
    await assert.rejects(() => drop(null, invalidId, [dropSource]), /分类/);
    await assert.rejects(() => addMaterial(null, invalidId), /课程标识无效/);
  }
  for (const invalidName of ['../escape', 'a/b', 'CON', 'trail.', 'trail ', '', '   ']) {
    await assert.rejects(() => mkdir(null, '物理', '', invalidName), /文件夹名称无效/);
  }
  await assert.rejects(() => sync([{ id: '../escape', name: 'escape' }]), /分类标识无效/);
  await assert.rejects(() => sync([{ id: 'CON', name: 'CON' }]), /分类标识无效/);
  const finalRootEntries = await fs.readdir(libraryRoot);
  assert(!finalRootEntries.includes('__') && !finalRootEntries.includes('___escape') && !finalRootEntries.includes('a_b'), 'No ghost sanitized folders may be created');
  for (const store of stores) store.close();
  await fs.rm(root, { recursive: true, force: true });

  async function bootDesktop(profileRoot) {
    const localHandlers = new Map();
    const localStores = [];
    const localOpened = [];
    const localTrashed = [];
    let localChosen;
    class LocalTrackedStore extends PersonalOsStore { constructor(...args) { super(...args); localStores.push(this); } }
    const localElectron = {
      app: { getPath: () => profileRoot, requestSingleInstanceLock: () => false, quit() {} },
      ipcMain: { handle: (name, handler) => localHandlers.set(name, handler) },
      safeStorage: { isEncryptionAvailable: () => false },
      dialog: { showOpenDialog: async () => ({ canceled: !localChosen, filePaths: localChosen ? [localChosen] : [] }) },
      shell: {
        openPath: async (target) => { localOpened.push(target); return ''; },
        trashItem: async (target) => { localTrashed.push(target); await fs.rm(target, { recursive: true, force: false }); },
      },
      BrowserWindow: { getFocusedWindow: () => testWindow, fromWebContents: () => testWindow },
    };
    vm.runInNewContext(source, { require: (name) => name === 'electron' ? localElectron : name === './personal-os-store.cjs' ? { PersonalOsStore: LocalTrackedStore } : require(name), __dirname, process, Buffer, structuredClone, setTimeout, clearTimeout, URL, AbortController });
    return {
      handlers: localHandlers,
      stores: localStores,
      opened: localOpened,
      trashed: localTrashed,
      setChosen: (folderPath) => { localChosen = folderPath; },
      close: () => { for (const store of localStores) store.close(); },
    };
  }

  // Legacy archive compatibility: preserve existing directory-to-collection mapping across repeated syncs & restart.
  const legacyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-legacy-materials-'));
  try {
    const legacyLibrary = path.join(legacyRoot, 'course-materials');
    const legacyDir = path.join(legacyLibrary, '__');
    const legacySynthetic = path.join(legacyDir, 'synthetic.txt');
    await fs.mkdir(legacyDir, { recursive: true });
    await fs.writeFile(legacySynthetic, 'legacy synthetic content');
    const seedStore = new PersonalOsStore(path.join(legacyRoot, 'qishi-personal-os.sqlite'));
    await seedStore.open(path.join(legacyRoot, 'legacy.json'), { courses: [], materials: [] });
    seedStore.savePatch({
      materialCollections: [{ id: '高数', name: '合成分类', note: '保留备注', tone: 'blue', directoryReady: true }],
      materials: [{ id: 'fixed', courseId: '高数', name: 'synthetic.txt', folder: '', storedPath: legacySynthetic, size: 24, extension: 'txt', addedAt: '2026-01-01T00:00:00.000Z' }],
    });
    seedStore.close();

    const session1 = await bootDesktop(legacyRoot);
    try {
      const legacySync = (collections) => session1.handlers.get('qishi:material:sync')(null, collections);
      const initialState = await session1.handlers.get('qishi:state:load')();
      const firstSync = await legacySync(initialState.materialCollections);
      assert.equal(firstSync.collections.length, 1);
      assert.equal(firstSync.collections[0].id, '高数');
      assert.equal(firstSync.collections[0].name, '合成分类');
      assert.equal(firstSync.collections[0].note, '保留备注');
      assert.equal(firstSync.collections[0].directoryReady, true);
      assert(!firstSync.collections.some((entry) => entry.id === '__'), 'Legacy __ directory must not replace 高数 collection');
      assert.equal(firstSync.materials.length, 1);
      assert.equal(firstSync.materials[0].id, 'fixed');
      assert.equal(firstSync.materials[0].courseId, '高数');
      assert.equal(firstSync.materials[0].folder, '');
      assert.equal(firstSync.materials[0].storedPath, legacySynthetic);
      assert.deepEqual(await fs.readdir(legacyLibrary), ['__']);

      const secondSync = await legacySync(firstSync.collections);
      assert.equal(secondSync.collections.length, 1);
      assert.equal(secondSync.collections[0].id, '高数');
      assert.equal(secondSync.collections[0].name, '合成分类');
      assert.equal(secondSync.collections[0].note, '保留备注');
      assert.equal(secondSync.materials.length, 1);
      assert.equal(secondSync.materials[0].id, 'fixed');
      assert.equal(secondSync.materials[0].courseId, '高数');
      assert.equal(secondSync.materials[0].storedPath, legacySynthetic);

      await session1.handlers.get('qishi:material:folder')(null, '高数');
      assert.equal(session1.opened.at(-1), legacyDir);
      await session1.handlers.get('qishi:material:mkdir')(null, '高数', '', '第一章');
      await session1.handlers.get('qishi:material:move')(null, legacySynthetic, '第一章');
      const movedLegacyPath = path.join(legacyDir, '第一章', 'synthetic.txt');
      const afterMoveSync = await legacySync(secondSync.collections);
      assert.equal(afterMoveSync.materials.length, 1);
      assert.equal(afterMoveSync.materials[0].id, 'fixed');
      assert.equal(afterMoveSync.materials[0].courseId, '高数');
      assert.equal(afterMoveSync.materials[0].folder, '第一章');
      assert.equal(afterMoveSync.materials[0].storedPath, movedLegacyPath);
      assert(afterMoveSync.folders.some((entry) => entry.courseId === '高数' && entry.path === '第一章'));
      assert.deepEqual(await fs.readdir(legacyLibrary), ['__']);

      // Brand-new CJK collection coexists with legacy collection without colliding on __.
      const withNewPhysics = await legacySync([
        ...afterMoveSync.collections,
        { id: '物理', name: '大学物理', note: '新分类', tone: 'green' },
      ]);
      assert.equal(withNewPhysics.collections.length, 2);
      assert.equal(withNewPhysics.collections.find((entry) => entry.id === '高数')?.name, '合成分类');
      assert.equal(withNewPhysics.collections.find((entry) => entry.id === '高数')?.note, '保留备注');
      assert.equal(withNewPhysics.collections.find((entry) => entry.id === '物理')?.name, '大学物理');
      const physicsSource = path.join(legacyRoot, 'physics-note.txt');
      await fs.writeFile(physicsSource, 'new physics note');
      const droppedPhysics = await session1.handlers.get('qishi:material:drop')(null, '物理', [physicsSource]);
      assert.equal(droppedPhysics.materials[0].storedPath, path.join(legacyLibrary, '物理', 'physics-note.txt'));
      const afterCoexistSync = await legacySync(withNewPhysics.collections);
      assert.equal(afterCoexistSync.materials.find((entry) => entry.id === 'fixed')?.courseId, '高数');
      assert.equal(afterCoexistSync.materials.find((entry) => entry.courseId === '物理')?.storedPath, path.join(legacyLibrary, '物理', 'physics-note.txt'));
      assert.deepEqual((await fs.readdir(legacyLibrary)).sort(), ['__', '物理']);
    } finally {
      session1.close();
    }

    // Full restart: reopen SQLite store and re-register handlers.
    const session2 = await bootDesktop(legacyRoot);
    try {
      const restartedSync = (collections) => session2.handlers.get('qishi:material:sync')(null, collections);
      const loadedAfterRestart = await session2.handlers.get('qishi:state:load')();
      assert.equal(loadedAfterRestart.materialCollections.find((entry) => entry.id === '高数')?.name, '合成分类');
      assert.equal(loadedAfterRestart.materialCollections.find((entry) => entry.id === '高数')?.note, '保留备注');
      for (let round = 0; round < 2; round++) {
        const resynced = await restartedSync(loadedAfterRestart.materialCollections);
        assert.equal(resynced.collections.length, 2);
        const mathCollection = resynced.collections.find((entry) => entry.id === '高数');
        assert.equal(mathCollection?.name, '合成分类');
        assert.equal(mathCollection?.note, '保留备注');
        assert.equal(mathCollection?.directoryReady, true);
        const fixedMaterial = resynced.materials.find((entry) => entry.id === 'fixed');
        assert.equal(fixedMaterial?.courseId, '高数');
        assert.equal(fixedMaterial?.folder, '第一章');
        assert.equal(fixedMaterial?.storedPath, path.join(legacyDir, '第一章', 'synthetic.txt'));
        assert.equal(resynced.materials.find((entry) => entry.courseId === '物理')?.storedPath, path.join(legacyLibrary, '物理', 'physics-note.txt'));
      }
      assert.deepEqual((await fs.readdir(legacyLibrary)).sort(), ['__', '物理']);

      // Relocating library root preserves legacy mapping.
      const relocatedLegacy = path.join(legacyRoot, 'relocated-legacy');
      await fs.mkdir(relocatedLegacy);
      session2.setChosen(relocatedLegacy);
      await session2.handlers.get('qishi:material:choose-root')();
      const afterRelocate = await restartedSync(loadedAfterRestart.materialCollections);
      assert.equal(afterRelocate.collections.find((entry) => entry.id === '高数')?.name, '合成分类');
      assert.equal(afterRelocate.materials.find((entry) => entry.id === 'fixed')?.courseId, '高数');
      assert.equal(afterRelocate.materials.find((entry) => entry.id === 'fixed')?.storedPath, path.join(await fs.realpath(relocatedLegacy), '__', '第一章', 'synthetic.txt'));

      // Removing legacy folder deletes only __ and leaves 物理 untouched.
      await session2.handlers.get('qishi:material:remove-folder')(null, '高数');
      assert.equal(session2.trashed.at(-1), path.join(await fs.realpath(relocatedLegacy), '__'));
      assert.equal(await fs.readFile(path.join(await fs.realpath(relocatedLegacy), '物理', 'physics-note.txt'), 'utf8'), 'new physics note');
    } finally {
      session2.close();
    }
    // Empty legacy folder (no registered materials) also preserves metadata across repeated syncs & restart,
    // and disappears cleanly if the legacy directory is deleted externally.
    const emptyLegacyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-empty-legacy-'));
    try {
      const emptyLegacyLib = path.join(emptyLegacyRoot, 'course-materials');
      const emptyLegacyDir = path.join(emptyLegacyLib, '__');
      await fs.mkdir(emptyLegacyDir, { recursive: true });
      const emptySeed = new PersonalOsStore(path.join(emptyLegacyRoot, 'qishi-personal-os.sqlite'));
      await emptySeed.open(path.join(emptyLegacyRoot, 'legacy.json'), { courses: [], materials: [] });
      emptySeed.savePatch({
        materialCollections: [{ id: '高数', name: '合成分类', note: '保留备注', tone: 'blue', directoryReady: true }],
        materials: [],
      });
      emptySeed.close();
      const emptySession = await bootDesktop(emptyLegacyRoot);
      try {
        const emptySync = (collections) => emptySession.handlers.get('qishi:material:sync')(null, collections);
        const loaded = await emptySession.handlers.get('qishi:state:load')();
        const synced = await emptySync(loaded.materialCollections);
        assert.equal(synced.collections.length, 1);
        assert.equal(synced.collections[0].id, '高数');
        assert.equal(synced.collections[0].name, '合成分类');
        assert.equal(synced.collections[0].note, '保留备注');
        assert.deepEqual(await fs.readdir(emptyLegacyLib), ['__']);
        await fs.rmdir(emptyLegacyDir);
        const afterExternalDelete = await emptySync(synced.collections);
        assert.equal(afterExternalDelete.collections.length, 0, 'Externally deleted legacy folder must disappear');
      } finally {
        emptySession.close();
      }
    } finally {
      await fs.rm(emptyLegacyRoot, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(legacyRoot, { recursive: true, force: true });
  }

  // Ambiguous legacy directory mappings must refuse writes and prompt manual verification without mutating state or disk.
  const ambigRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-ambig-materials-'));
  try {
    const ambigLibrary = path.join(ambigRoot, 'course-materials');
    const ambigDir = path.join(ambigLibrary, '__');
    const ambigFile = path.join(ambigDir, 'synthetic.txt');
    const ambigExtraSource = path.join(ambigRoot, 'extra.txt');
    await fs.mkdir(ambigDir, { recursive: true });
    await fs.writeFile(ambigFile, 'ambiguous content');
    await fs.writeFile(ambigExtraSource, 'extra');

    async function seedAmbigState(patch) {
      const dbPath = path.join(ambigRoot, 'qishi-personal-os.sqlite');
      const store = new PersonalOsStore(dbPath);
      await store.open(path.join(ambigRoot, 'legacy.json'), { courses: [], materials: [] });
      store.savePatch(patch);
      store.close();
      const session = await bootDesktop(ambigRoot);
      await session.handlers.get('qishi:state:load')();
      return session;
    }

    const twoLegacyCollections = [
      { id: '高数', name: '高等数学', note: '保留高数', tone: 'blue', directoryReady: true },
      { id: '物理', name: '大学物理', note: '保留物理', tone: 'green', directoryReady: true },
    ];
    const singleRegistered = [{ id: 'fixed', courseId: '高数', name: 'synthetic.txt', folder: '', storedPath: ambigFile, size: 17, extension: 'txt', addedAt: '2026-01-01T00:00:00.000Z' }];
    const singleMath = [{ id: '高数', name: '合成分类', note: '保留备注', tone: 'blue', directoryReady: true }];

    // Case A: two legacy collections both mapping to __.
    let ambigSession = await seedAmbigState({ materialCollections: twoLegacyCollections, materials: singleRegistered });
    try {
      const beforeAmbig = ambigSession.stores[0].readState();
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:sync')(null, twoLegacyCollections), /核对/);
      assert.deepEqual(ambigSession.stores[0].readState().materialCollections, beforeAmbig.materialCollections);
      assert.deepEqual(ambigSession.stores[0].readState().materials, beforeAmbig.materials);
      assert.deepEqual(await fs.readdir(ambigLibrary), ['__']);
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:folder')(null, '高数'), /核对/);
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:mkdir')(null, '高数', '', '子目录'), /核对/);
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:drop')(null, '高数', [ambigExtraSource]), /核对/);
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:remove-folder')(null, '高数'), /核对/);
      assert.deepEqual(await fs.readdir(ambigLibrary), ['__']);
      assert.equal(await fs.readFile(ambigFile, 'utf8'), 'ambiguous content');
    } finally {
      ambigSession.close();
    }

    // Case B: direct __ collection collides with legacy 高数 when only __ exists on disk.
    const directAndLegacy = [
      { id: '__', name: '下划线目录', note: '直接目录', tone: 'cyan', directoryReady: true },
      { id: '高数', name: '高等数学', note: '保留高数', tone: 'blue', directoryReady: true },
    ];
    ambigSession = await seedAmbigState({ materialCollections: directAndLegacy, materials: singleRegistered });
    try {
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:sync')(null, directAndLegacy), /核对/);
      assert.deepEqual(ambigSession.stores[0].readState().materialCollections, directAndLegacy);
      assert.deepEqual(await fs.readdir(ambigLibrary), ['__']);
    } finally {
      ambigSession.close();
    }

    // Case C: both 高数/ and __/ exist on disk for single collection 高数 (no explicit __ collection).
    const duplicateMathDir = path.join(ambigLibrary, '高数');
    await fs.mkdir(duplicateMathDir, { recursive: true });
    ambigSession = await seedAmbigState({ materialCollections: singleMath, materials: singleRegistered });
    try {
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:sync')(null, singleMath), /核对/);
      assert.deepEqual(ambigSession.stores[0].readState().materialCollections, singleMath);
    } finally {
      ambigSession.close();
    }
    ambigSession = await seedAmbigState({ materialCollections: singleMath, materials: [] });
    try {
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:sync')(null, singleMath), /核对/);
      assert.deepEqual(ambigSession.stores[0].readState().materialCollections, singleMath);
    } finally {
      ambigSession.close();
    }
    await fs.rm(duplicateMathDir, { recursive: true, force: true });

    // Case D: directory __ has live registered files belonging to conflicting courseIds, or sync([]) tries to adopt __.
    const ambigSecondFile = path.join(ambigDir, 'other.txt');
    await fs.writeFile(ambigSecondFile, 'other course');
    const mixedMaterials = [
      ...singleRegistered,
      { id: 'other', courseId: '物理', name: 'other.txt', folder: '', storedPath: ambigSecondFile, size: 12, extension: 'txt', addedAt: '2026-01-01T00:00:00.000Z' },
    ];
    ambigSession = await seedAmbigState({ materialCollections: singleMath, materials: mixedMaterials });
    try {
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:sync')(null, singleMath), /核对/);
      assert.deepEqual(ambigSession.stores[0].readState().materials, mixedMaterials);
    } finally {
      ambigSession.close();
    }
    await fs.unlink(ambigSecondFile);
    ambigSession = await seedAmbigState({ materialCollections: singleMath, materials: singleRegistered });
    try {
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:sync')(null, []), /核对/);
      assert.deepEqual(ambigSession.stores[0].readState().materialCollections, singleMath);
    } finally {
      ambigSession.close();
    }

    // Case E: two unanchored collections both matching existing unclaimed __ directory.
    ambigSession = await seedAmbigState({ materialCollections: [], materials: [] });
    try {
      await assert.rejects(() => ambigSession.handlers.get('qishi:material:sync')(null, [{ id: '高数', name: '高数' }, { id: '物理', name: '物理' }]), /核对/);
      assert.deepEqual(await fs.readdir(ambigLibrary), ['__']);
    } finally {
      ambigSession.close();
    }
  } finally {
    await fs.rm(ambigRoot, { recursive: true, force: true });
  }
  console.log('PASS: file sync, chat persistence, library relocation preserves originals and rejects occupied folders');
})().catch((error) => { console.error(error); process.exitCode = 1; });

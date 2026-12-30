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
  const testWindow = { isDestroyed: () => false, focus: () => { focused++; }, webContents: { focus: () => { focused++; } } };
  const electron = {
    app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: { showOpenDialog: async () => ({ canceled: !chosenFolder, filePaths: chosenFolder ? [chosenFolder] : [] }) },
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
  await mkdir(null, 'migration', '', 'week1');
  await mkdir(null, 'migration', '', 'week2');
  const canonicalLecturePath = path.join(libraryRoot, 'migration', 'week1', 'lecture.txt');
  const nonCanonicalLecturePath = path.join(libraryRoot, 'migration', 'week1') + '//lecture.txt';
  assert.notEqual(nonCanonicalLecturePath, canonicalLecturePath);
  assert.equal(path.resolve(nonCanonicalLecturePath), canonicalLecturePath);
  await fs.writeFile(canonicalLecturePath, 'week1 lecture');
  const existingMaterials = stores[0].readState().materials;
  await handlers.get('qishi:state:save')(null, {
    materials: [
      ...existingMaterials,
      {
        id: 'non-canonical-move',
        courseId: 'migration',
        name: 'lecture.txt',
        folder: 'week1',
        topic: '第1周',
        storedPath: nonCanonicalLecturePath,
        size: 13,
        extension: 'txt',
        addedAt: '2025-01-01T00:00:00.000Z',
      },
    ],
  });
  await handlers.get('qishi:material:move')(null, nonCanonicalLecturePath, 'week2');
  const expectedWeek2Path = path.join(libraryRoot, 'migration', 'week2', 'lecture.txt');
  const movedNonCanonical = stores[0].readState().materials.find((entry) => entry.id === 'non-canonical-move');
  assert(movedNonCanonical, 'Moved non-canonical record must remain in state');
  assert.equal(movedNonCanonical.storedPath, expectedWeek2Path, 'Move must update non-canonical storedPath to new canonical path');
  assert.equal(movedNonCanonical.folder, 'week2');
  assert.equal(movedNonCanonical.topic, '第1周');
  assert.equal(movedNonCanonical.addedAt, '2025-01-01T00:00:00.000Z', 'Move must preserve original addedAt');
  assert.equal((await handlers.get('qishi:state:load')()).materials.find((entry) => entry.id === 'non-canonical-move')?.storedPath, expectedWeek2Path);
  assert.equal(await fs.readFile(expectedWeek2Path, 'utf8'), 'week1 lecture');
  await assert.rejects(() => fs.access(canonicalLecturePath), { code: 'ENOENT' });

  const canonicalMoveSource = path.join(libraryRoot, 'migration', 'week2', 'canonical.txt');
  await fs.writeFile(canonicalMoveSource, 'canonical lecture');
  const legacyNoAddedAtSource = path.join(libraryRoot, 'migration', 'week1', 'no-added-at.txt');
  await fs.writeFile(legacyNoAddedAtSource, 'legacy');
  await handlers.get('qishi:state:save')(null, {
    materials: [
      ...stores[0].readState().materials,
      {
        id: 'canonical-move',
        courseId: 'migration',
        name: 'canonical.txt',
        folder: 'week2',
        topic: '第2周',
        storedPath: canonicalMoveSource,
        size: 17,
        extension: 'txt',
        addedAt: '2024-06-15T08:30:00.000Z',
      },
      {
        id: 'legacy-no-added-at',
        courseId: 'migration',
        name: 'no-added-at.txt',
        folder: 'week1',
        storedPath: legacyNoAddedAtSource,
        size: 6,
        extension: 'txt',
      },
    ],
  });
  await handlers.get('qishi:material:move')(null, canonicalMoveSource, 'week1');
  const movedCanonical = stores[0].readState().materials.find((entry) => entry.id === 'canonical-move');
  assert.equal(movedCanonical.storedPath, path.join(libraryRoot, 'migration', 'week1', 'canonical.txt'));
  assert.equal(movedCanonical.topic, '第2周');
  assert.equal(movedCanonical.addedAt, '2024-06-15T08:30:00.000Z', 'Normal move must preserve original addedAt');
  await assert.rejects(() => fs.access(canonicalMoveSource), { code: 'ENOENT' });
  await handlers.get('qishi:material:move')(null, legacyNoAddedAtSource, 'week2');
  const movedLegacy = stores[0].readState().materials.find((entry) => entry.id === 'legacy-no-added-at');
  assert.equal(movedLegacy.storedPath, path.join(libraryRoot, 'migration', 'week2', 'no-added-at.txt'));
  assert.equal(typeof movedLegacy.addedAt, 'string');
  assert(!Number.isNaN(Date.parse(movedLegacy.addedAt)));

  const reservedDotFile = path.join(root, '.qishi-import-notes.txt');
  const reservedUpperFile = path.join(root, '.QISHI-IMPORT-upper.txt');
  const normalNotesFile = path.join(root, 'normal-notes.txt');
  await fs.writeFile(reservedDotFile, 'hidden note');
  await fs.writeFile(reservedUpperFile, 'upper hidden note');
  await fs.writeFile(normalNotesFile, 'visible note');
  const beforeDotDrop = stores[0].readState().materials;
  const dotOnly = await drop(null, 'migration', [reservedDotFile], '章节/复习');
  assert.equal(dotOnly.ok, false);
  assert.equal(dotOnly.materials.length, 0);
  assert.equal(dotOnly.errors.length, 1);
  assert.match(dotOnly.errors[0], /\.qishi-import-/);
  assert.deepEqual(await fs.readdir(path.join(libraryRoot, 'migration', '章节', '复习')), []);
  assert.deepEqual(stores[0].readState().materials, beforeDotDrop);
  const mixedDrop = await drop(null, 'migration', [reservedDotFile, reservedUpperFile, normalNotesFile], '章节/复习');
  assert.equal(mixedDrop.ok, true);
  assert.equal(mixedDrop.materials.length, 1);
  assert.equal(mixedDrop.materials[0].name, 'normal-notes.txt');
  assert.equal(mixedDrop.errors.length, 2);
  assert.deepEqual(await fs.readdir(path.join(libraryRoot, 'migration', '章节', '复习')), ['normal-notes.txt']);
  result = await sync(result.collections);
  assert(result.materials.some((entry) => entry.folder === '章节/复习' && entry.name === 'normal-notes.txt'));
  assert(!result.materials.some((entry) => entry.name.toLowerCase().startsWith('.qishi-import-')));
  for (const store of stores) store.close();
  await fs.rm(root, { recursive: true, force: true });
  console.log('PASS: file sync, chat persistence, library relocation preserves originals and rejects occupied folders');
})().catch((error) => { console.error(error); process.exitCode = 1; });

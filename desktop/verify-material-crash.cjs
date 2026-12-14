const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { registerManagedMaterials } = require('../modules/knowledge/main.cjs');

async function open(root) {
  const store = new PersonalOsStore(path.join(root, 'test.sqlite'));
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
        await fs.copyFile(...args);
        await pause(path.basename(args[1]).startsWith('.qishi-import-') ? 'stage' : 'publish');
      },
      async link(...args) {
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

async function verify(stage) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'm9-material-'));
  const directory = path.join(root, 'course-materials', 'test');
  const source = path.join(directory, 'lesson.txt');
  const target = path.join(directory, 'next', 'lesson.txt');
  const bytes = Buffer.alloc(65536, 42);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(source, bytes);
  const initial = await open(root);
  initial.savePatch({ materials: [{ id: 'stable', storedPath: source, courseId: 'test', name: 'lesson.txt' }] });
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
  const reopened = await open(root);
  try {
    const rows = reopened.readState().materials;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, 'stable');
    assert.equal(rows[0].storedPath, ['commit', 'cleanup'].includes(stage) ? target : source);
    assert.deepEqual(await fs.readFile(rows[0].storedPath), bytes);
    assert.equal(reopened.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    if (stage === 'cleanup') await assert.rejects(fs.stat(source), { code: 'ENOENT' });
    console.log('PASS SIGKILL', stage, await fs.readdir(directory, { recursive: true }));
  } finally {
    reopened.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function run() {
  if (process.send) return move(process.argv[2], process.argv[3]);
  for (const stage of ['stage', 'publish', 'commit', 'cleanup']) await verify(stage);
}
run().catch(error => { console.error(error); process.exitCode = 1; });

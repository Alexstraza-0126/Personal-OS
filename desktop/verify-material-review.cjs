/* oxlint-disable typescript/no-require-imports */
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { registerManagedMaterials } = require('../modules/knowledge/main.cjs');

async function fixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'managed-review-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'course-materials');
  const external = path.join(base, 'external');
  const state = { materials: [], tasks: [{ id: 'task', title: '合成作业', knowledgeSource: { id: 'lost' } }] };
  const handlers = new Map();
  registerManagedMaterials({
    app: { getPath: () => base },
    handleMaterial: (name, handle) => handlers.set(name, handle),
    loadStateFile: async () => state,
    readStateCache: () => state,
    externalRoots: () => [external],
    persistState: () => assert.fail('unexpected write'),
    shell: { trashItem: () => assert.fail('unexpected trash'), openPath: () => assert.fail('unexpected open') },
  });
  return { review: handlers.get('qishi:material:review'), state, external, root };
}

void test('staging, equal content and missing records remain distinct without touching originals or tasks', async t => {
  const { root, external, review, state } = await fixture(t);
  const collection = path.join(root, 'course');
  await fs.mkdir(collection, { recursive: true });
  await fs.mkdir(external);
  const original = path.join(external, 'source.txt');
  await fs.writeFile(original, 'same');
  const files = { 'lesson.txt': 'same', 'copy.txt': 'same', '.qishi-import-temp': 'same', 'other.txt': 'diff' };
  for (const [name, data] of Object.entries(files)) await fs.writeFile(path.join(collection, name), data);
  await fs.mkdir(path.join(root, '.qishi-copy-leftover'));
  state.materials.push({ storedPath: path.join(collection, 'lesson.txt') }, { storedPath: path.join(collection, 'missing.txt') });
  const before = structuredClone(state);
  const rows = await review(null, external); // The renderer cannot select a different root.
  const row = name => rows.find(item => item.path === 'course/' + name);
  assert.equal(row('lesson.txt').kind, 'registered');
  assert.equal(row('copy.txt').kind, 'unknown');
  assert.equal(row('.qishi-import-temp').kind, 'staged');
  assert.equal(rows.find(item => item.path === '.qishi-copy-leftover').kind, 'staged');
  assert.equal(row('missing.txt').kind, 'missing');
  for (const name of ['lesson.txt', 'copy.txt', '.qishi-import-temp']) assert.equal(row(name).group, 1);
  assert.equal(row('other.txt').group, undefined);
  assert.ok(rows.every(item => !path.isAbsolute(item.path) && !item.path.includes('source.txt')));
  assert.deepEqual(await review(), rows);
  assert.deepEqual(state, before);
  assert.equal(await fs.readFile(original, 'utf8'), 'same');
  for (const [name, data] of Object.entries(files)) assert.equal(await fs.readFile(path.join(collection, name), 'utf8'), data);
});

void test('fresh profile remains empty, overlaps are rejected and linked originals are never followed', async t => {
  const { root, external, review, state } = await fixture(t);
  assert.deepEqual(await review(), []);
  await assert.rejects(fs.stat(root), { code: 'ENOENT' });
  state.materialsRoot = external;
  await assert.rejects(review(), /重叠/);
  state.materialsRoot = root;
  await fs.mkdir(root);
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, 'secret.txt'), 'sample');
  await fs.symlink(external, path.join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(await review(), [{ path: 'redirect', kind: 'skipped' }]);
});

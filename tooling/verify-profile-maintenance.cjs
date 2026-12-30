const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { PersonalOsStore } = require('../desktop/personal-os-store.cjs');
const { backupProfile, restoreProfile } = require('./profile-maintenance.cjs');

const root = path.join(__dirname, '../work/m3');
const digest = content => createHash('sha256').update(content).digest('hex');

function logical(name) {
  const db = new DatabaseSync(name, { readOnly: true });
  try {
    const schema = db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all();
    const tables = Object.fromEntries(schema.filter(row => row.type === 'table').map(({ name: table }) => [
      table, db.prepare('SELECT * FROM "' + table.replaceAll('"', '""') + '"').all(),
    ]));
    return { schema, tables, userVersion: db.prepare('PRAGMA user_version').get().user_version };
  } finally { db.close(); }
}

async function verify() {
  const core = process.argv[2];
  if (!core) throw new Error('Supply an isolated knowledge-core.cjs build');
  const { KnowledgeManager } = require(path.resolve(core));
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'recovery-'));
  const source = path.join(dir, 'profile');
  const materialRoot = path.join(dir, 'synthetic-custom-materials');
  const externalRoot = path.join(dir, 'external-originals');
  const restored = path.join(dir, 'restored');
  const bundle = path.join(dir, 'bundle');
  const managedRel = path.join('synthetic-course', 'notes.txt');
  const originalText = 'synthetic-external-not-backed-up';
  await fs.mkdir(path.join(materialRoot, 'synthetic-course', 'empty'), { recursive: true });
  await fs.mkdir(externalRoot);
  await fs.writeFile(path.join(materialRoot, managedRel), 'synthetic-managed-content');
  await fs.writeFile(path.join(externalRoot, 'original.txt'), originalText);
  const names = ['qishi-personal-os.sqlite', 'qishi-knowledge.sqlite'];
  const store = await new PersonalOsStore(path.join(source, names[0])).open(path.join(source, 'missing.json'), { courses: [] });
  try {
    store.savePatch({
      tasks: [{ id: 't1', title: 'Task', status: 'ready', dueAt: null }],
      events: [{ id: 'event1', taskId: 't1', title: 'Event', date: '2026-12-17', startTime: '09:00', endTime: '10:00' }],
      milestones: [{ id: 'm1', title: 'Annual', date: '2024-02-29', note: '', annual: true }],
      materialsRoot: materialRoot,
      materials: [{ id: 'managed-1', courseId: 'synthetic-course', storedPath: path.join(materialRoot, managedRel), name: 'notes.txt' }],
    });
  } finally { store.close(); }
  const manager = new KnowledgeManager(path.join(source, names[1]));
  try {
    const folder = await manager.addFolder(externalRoot);
    await manager.scanFolder(folder.id);
    assert.equal(manager.listFiles().total, 1);
  } finally { await manager.close(); }
  const snapshots = target => names.map(name => logical(path.join(target, name)));
  const before = snapshots(source);
  await assert.rejects(backupProfile(source, path.join(materialRoot, 'overlap-backup')), /托管根目录与档案或备份目录重叠/);
  assert.deepEqual((await fs.readdir(materialRoot)).filter(name => name.startsWith('.xike-backup-')), []);
  const manifest = await backupProfile(source, bundle);
  assert.deepEqual(snapshots(bundle), before);
  assert.deepEqual(manifest.databases.map(row => row.version), [5, 8]);
  assert.deepEqual((await fs.readdir(bundle)).sort(), ['course-materials', 'manifest.json', ...names].sort());
  assert.equal(manifest.externalOriginals, 'references-only');
  assert.equal(manifest.files.filter(entry => !entry.directory).length, 1);
  assert.equal(manifest.files.find(entry => !entry.directory).sha256, digest('synthetic-managed-content'));
  assert.equal(await fs.stat(path.join(bundle, 'course-materials', 'synthetic-course', 'empty')).then(s => s.isDirectory()), true);
  await fs.rename(externalRoot, path.join(dir, 'external-offline'));
  assert.deepEqual(await restoreProfile(bundle, restored), { previous: null, files: manifest.files });
  const after = snapshots(restored);
  const records = after[0].tables.documents;
  for (const key of ['materials', 'materialsRoot']) {
    const row = records.find(item => item.key === key);
    assert.ok(row.value.includes(JSON.stringify(path.join(restored, 'course-materials')).slice(1, -1)));
    row.value = before[0].tables.documents.find(item => item.key === key).value;
  }
  assert.deepEqual(after, before);
  const restoredFile = path.join(restored, 'course-materials', managedRel);
  assert.equal(digest(await fs.readFile(restoredFile)), manifest.files.find(entry => !entry.directory).sha256);
  await fs.writeFile(path.join(source, 'original-sentinel.txt'), 'archive still active');
  await assert.rejects(restoreProfile(bundle, source, {
    replace: true, publish: async () => {
      await assert.rejects(fs.stat(source), { code: 'ENOENT' });
      throw new Error('injected publish failure');
    },
  }), /injected publish failure/);
  assert.deepEqual(snapshots(source), before);
  assert.equal(await fs.readFile(path.join(source, 'original-sentinel.txt'), 'utf8'), 'archive still active');
  assert.deepEqual((await fs.readdir(dir)).filter(name => name.startsWith('.xike-restore-')), []);
  const tamperedFile = path.join(bundle, 'course-materials', managedRel);
  await fs.writeFile(tamperedFile, 'modified');
  await assert.rejects(restoreProfile(bundle, source, { replace: true }), /校验和/);
  assert.deepEqual(snapshots(source), before);
  await fs.writeFile(tamperedFile, 'synthetic-managed-content');
  await fs.writeFile(path.join(dir, 'result.json'), JSON.stringify({
    versions: [5, 8], schemaRows: before.map(item => item.schema.length), tableCount: before.map(item => Object.keys(item.tables).length),
    exactLogicalMatchExceptLocation: true, managed: manifest.files, externalOriginalsCopied: false,
    publishFailureRestoredOriginalDirectory: true, checksumRejectedBeforeSwitch: true,
  }, null, 2));
  console.log(`PASS: isolated two-database backup, relocation, historical association/versions/values, managed hashes, corrupted bundle rejection and failure cutback. ${dir}`);
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });

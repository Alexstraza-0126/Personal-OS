const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const vm = require('node:vm');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { backupProfile, restoreProfile } = require('../tooling/profile-maintenance.cjs');

const maintenancePath = path.resolve(__dirname, '../tooling/profile-maintenance.cjs');
const dbNames = ['qishi-personal-os.sqlite', 'qishi-knowledge.sqlite'];

async function makeTempRoot() {
  const raw = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-profile-maint-'));
  return fs.realpath(raw);
}

async function cleanupTempRoot(root) {
  const resolvedRoot = path.resolve(root);
  const resolvedTmp = await fs.realpath(os.tmpdir());
  assert.ok(
    resolvedRoot.startsWith(resolvedTmp + path.sep) && path.basename(resolvedRoot).startsWith('xike-profile-maint-'),
    'Unsafe temp cleanup target',
  );
  await fs.rm(resolvedRoot, { recursive: true, force: true });
}

async function listStagingEntries(directory, prefix) {
  const entries = await fs.readdir(directory);
  return entries.filter(name => name.startsWith(prefix));
}

async function sha256File(file) {
  const bytes = await fs.readFile(file);
  return { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function createSyntheticProfile(profileDir, {
  managedRoot,
  knowledgeVersion = 8,
  createManagedFiles = true,
  materials,
} = {}) {
  await fs.mkdir(profileDir, { recursive: true });
  const effectiveManagedRoot = managedRoot || path.join(profileDir, 'course-materials');
  const managedRel = path.join('synthetic-course', 'notes.txt');
  const managedFile = path.join(effectiveManagedRoot, managedRel);
  if (createManagedFiles) {
    await fs.mkdir(path.dirname(managedFile), { recursive: true });
    await fs.writeFile(managedFile, 'synthetic-managed-content', 'utf8');
  }
  const store = await new PersonalOsStore(path.join(profileDir, dbNames[0])).open(
    path.join(profileDir, 'missing.json'),
    { courses: [] },
  );
  try {
    const patch = {
      tasks: [{ id: 't1', title: 'Synthetic task', status: 'ready', dueAt: null }],
      materials: materials ?? (createManagedFiles
        ? [{ id: 'm1', courseId: 'synthetic-course', storedPath: managedFile, name: 'notes.txt' }]
        : []),
    };
    if (managedRoot) patch.materialsRoot = managedRoot;
    store.savePatch(patch);
  } finally {
    store.close();
  }
  const knowledgeDb = new DatabaseSync(path.join(profileDir, dbNames[1]));
  try {
    knowledgeDb.exec(`PRAGMA user_version = ${knowledgeVersion}; CREATE TABLE IF NOT EXISTS synthetic_meta (id INTEGER PRIMARY KEY, label TEXT); INSERT INTO synthetic_meta (label) VALUES ('ok');`);
  } finally {
    knowledgeDb.close();
  }
  return { managedRoot: effectiveManagedRoot, managedRel, managedFile };
}

async function loadMaintenanceWithFs(overrides) {
  const source = await fs.readFile(maintenancePath, 'utf8');
  const proxiedFs = new Proxy(fs, {
    get(target, prop) {
      if (Object.hasOwn(overrides, prop)) return overrides[prop];
      return target[prop];
    },
  });
  const moduleObject = { exports: {} };
  const wrapper = `(function(exports, require, module, __filename, __dirname) {\n${source}\n})`;
  const compiled = vm.runInThisContext(wrapper, { filename: maintenancePath });
  const customRequire = specifier => (specifier === 'node:fs/promises' ? proxiedFs : require(specifier));
  compiled(moduleObject.exports, customRequire, moduleObject, maintenancePath, path.dirname(maintenancePath));
  return moduleObject.exports;
}

void test('backupProfile rejects destination overlapping custom managedRoot without creating any staging directory', async () => {
  const root = await makeTempRoot();
  try {
    const profile = path.join(root, 'profile');
    const customManaged = path.join(root, 'custom-managed');
    const nestedDir = path.join(customManaged, 'nested');
    await fs.mkdir(nestedDir, { recursive: true });
    await createSyntheticProfile(profile, { managedRoot: customManaged });

    let mkdtempCalls = 0;
    const spied = await loadMaintenanceWithFs({
      async mkdtemp(...args) {
        mkdtempCalls += 1;
        return fs.mkdtemp(...args);
      },
    });

    // (a1) Destination directly inside custom managedRoot
    await assert.rejects(
      spied.backupProfile(profile, path.join(customManaged, 'my-backup')),
      /托管根目录与档案或备份目录重叠/,
    );
    assert.equal(mkdtempCalls, 0, 'must not call mkdtemp when destination is inside managedRoot');
    assert.deepEqual(await listStagingEntries(customManaged, '.xike-backup-'), []);

    // (a2) Destination nested inside custom managedRoot
    await assert.rejects(
      spied.backupProfile(profile, path.join(nestedDir, 'deep-backup')),
      /托管根目录与档案或备份目录重叠/,
    );
    assert.equal(mkdtempCalls, 0, 'must not call mkdtemp when destination is nested inside managedRoot');
    assert.deepEqual(await listStagingEntries(nestedDir, '.xike-backup-'), []);
    assert.deepEqual(await listStagingEntries(customManaged, '.xike-backup-'), []);

    // (a3) Destination equal to a nonexistent custom managedRoot
    const profileSame = path.join(root, 'profile-same');
    const absentManaged = path.join(root, 'absent-managed');
    await createSyntheticProfile(profileSame, { managedRoot: absentManaged, createManagedFiles: false });
    await assert.rejects(
      spied.backupProfile(profileSame, absentManaged),
      /托管根目录与档案或备份目录重叠/,
    );
    assert.equal(mkdtempCalls, 0, 'must not call mkdtemp when destination equals managedRoot');
    assert.deepEqual(await listStagingEntries(root, '.xike-backup-'), []);

    // (a4) Destination is an ancestor of a nonexistent custom managedRoot
    const profileAncestor = path.join(root, 'profile-ancestor');
    const ancestorDest = path.join(root, 'ancestor-dest');
    await createSyntheticProfile(profileAncestor, {
      managedRoot: path.join(ancestorDest, 'child-managed'),
      createManagedFiles: false,
    });
    await assert.rejects(
      spied.backupProfile(profileAncestor, ancestorDest),
      /托管根目录与档案或备份目录重叠/,
    );
    assert.equal(mkdtempCalls, 0, 'must not call mkdtemp when managedRoot is inside destination');
    assert.deepEqual(await listStagingEntries(root, '.xike-backup-'), []);
  } finally {
    await cleanupTempRoot(root);
  }
});

void test('backupProfile cleans up .xike-backup-* staging directory on mid-copy or DB version failure', async () => {
  const root = await makeTempRoot();
  try {
    // (b1) Mid-copy failure inside copyTree after staging dir and SQLite backups were created
    const profile = path.join(root, 'profile-copy-fail');
    const customManaged = path.join(root, 'managed-copy-fail');
    const outDir = path.join(root, 'backup-out');
    await fs.mkdir(outDir, { recursive: true });
    const destination = path.join(outDir, 'bundle');
    await createSyntheticProfile(profile, { managedRoot: customManaged });

    let mkdtempCalls = 0;
    const failingBackup = await loadMaintenanceWithFs({
      async mkdtemp(...args) {
        mkdtempCalls += 1;
        return fs.mkdtemp(...args);
      },
      async copyFile(src, dest, mode) {
        if (path.basename(src) === 'notes.txt') {
          throw new Error('injected backup copy failure');
        }
        return fs.copyFile(src, dest, mode);
      },
    });

    await assert.rejects(
      failingBackup.backupProfile(profile, destination),
      /injected backup copy failure/,
    );
    assert.equal(mkdtempCalls, 1, 'staging directory should have been created before copyTree failed');
    assert.deepEqual(await listStagingEntries(outDir, '.xike-backup-'), []);
    await assert.rejects(fs.lstat(destination), { code: 'ENOENT' });

    // (b2) Real non-mocked failure after staging is created: second DB has unsupported user_version
    const badVersionProfile = path.join(root, 'profile-bad-ver');
    const badVersionOut = path.join(root, 'bad-ver-out');
    await fs.mkdir(badVersionOut, { recursive: true });
    await createSyntheticProfile(badVersionProfile, { knowledgeVersion: 7 });
    await assert.rejects(
      backupProfile(badVersionProfile, path.join(badVersionOut, 'bundle')),
      /不支持的备份数据库版本/,
    );
    assert.deepEqual(await listStagingEntries(badVersionOut, '.xike-backup-'), []);
  } finally {
    await cleanupTempRoot(root);
  }
});

void test('restoreProfile cleans up .xike-restore-* staging directory on publish, mid-copy, and DB rewrite failures', async () => {
  const root = await makeTempRoot();
  try {
    const profile = path.join(root, 'source-profile');
    const customManaged = path.join(root, 'source-managed');
    const bundle = path.join(root, 'valid-bundle');
    await createSyntheticProfile(profile, { managedRoot: customManaged });
    await backupProfile(profile, bundle);

    // (c1) Injected publish failure with replace: true restores original profile and removes staging
    const replaceParent = path.join(root, 'replace-parent');
    const existingTarget = path.join(replaceParent, 'existing-profile');
    await createSyntheticProfile(existingTarget);
    const sentinel = path.join(existingTarget, 'original-sentinel.txt');
    await fs.writeFile(sentinel, 'still-here', 'utf8');

    await assert.rejects(
      restoreProfile(bundle, existingTarget, {
        replace: true,
        publish: async () => {
          throw new Error('injected publish failure');
        },
      }),
      /injected publish failure/,
    );
    assert.equal(await fs.readFile(sentinel, 'utf8'), 'still-here');
    assert.deepEqual(await listStagingEntries(replaceParent, '.xike-restore-'), []);

    // (c2) Injected publish failure with replace: false leaves no staging or destination
    const freshParent = path.join(root, 'fresh-parent');
    await fs.mkdir(freshParent, { recursive: true });
    const freshTarget = path.join(freshParent, 'restored');
    await assert.rejects(
      restoreProfile(bundle, freshTarget, {
        replace: false,
        publish: async () => {
          throw new Error('injected fresh publish failure');
        },
      }),
      /injected fresh publish failure/,
    );
    await assert.rejects(fs.lstat(freshTarget), { code: 'ENOENT' });
    assert.deepEqual(await listStagingEntries(freshParent, '.xike-restore-'), []);

    // (c3) Mid-copy failure inside restoreProfile copyTree cleans up staging
    const copyFailParent = path.join(root, 'restore-copy-fail');
    await fs.mkdir(copyFailParent, { recursive: true });
    const copyFailTarget = path.join(copyFailParent, 'restored');
    let mkdtempCalls = 0;
    const failingRestore = await loadMaintenanceWithFs({
      async mkdtemp(...args) {
        mkdtempCalls += 1;
        return fs.mkdtemp(...args);
      },
      async copyFile(src, dest, mode) {
        if (path.basename(src) === 'notes.txt') {
          throw new Error('injected restore copy failure');
        }
        return fs.copyFile(src, dest, mode);
      },
    });
    await assert.rejects(
      failingRestore.restoreProfile(bundle, copyFailTarget),
      /injected restore copy failure/,
    );
    assert.equal(mkdtempCalls, 1, 'restore staging should have been created before copyTree failed');
    await assert.rejects(fs.lstat(copyFailTarget), { code: 'ENOENT' });
    assert.deepEqual(await listStagingEntries(copyFailParent, '.xike-restore-'), []);

    // (c4) Post-copyTree DB reference validation failure cleans up staging
    const badRefBundle = path.join(root, 'bad-ref-bundle');
    await fs.cp(bundle, badRefBundle, { recursive: true });
    const personalPath = path.join(badRefBundle, dbNames[0]);
    const personalDb = new DatabaseSync(personalPath);
    try {
      personalDb.prepare('UPDATE documents SET value = ? WHERE key = ?').run(
        JSON.stringify([{ id: 'm1', courseId: 'synthetic-course', storedPath: path.join(root, 'outside.txt'), name: 'outside.txt' }]),
        'materials',
      );
      personalDb.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE');
    } finally {
      personalDb.close();
    }
    const manifestPath = path.join(badRefBundle, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const updatedHash = await sha256File(personalPath);
    manifest.databases[0] = { ...manifest.databases[0], ...updatedHash };
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    const dbFailParent = path.join(root, 'restore-db-fail');
    await fs.mkdir(dbFailParent, { recursive: true });
    await assert.rejects(
      restoreProfile(badRefBundle, path.join(dbFailParent, 'restored')),
      /托管资料路径越界/,
    );
    assert.deepEqual(await listStagingEntries(dbFailParent, '.xike-restore-'), []);
  } finally {
    await cleanupTempRoot(root);
  }
});

void test('backupProfile and restoreProfile happy path leaves no leftover staging directories', async () => {
  const root = await makeTempRoot();
  try {
    const profile = path.join(root, 'profile');
    const customManaged = path.join(root, 'custom-managed');
    const bundleParent = path.join(root, 'bundles');
    const restoreParent = path.join(root, 'restores');
    await fs.mkdir(bundleParent, { recursive: true });
    await fs.mkdir(restoreParent, { recursive: true });
    const { managedRel } = await createSyntheticProfile(profile, { managedRoot: customManaged });

    const bundle = path.join(bundleParent, 'ok-bundle');
    const manifest = await backupProfile(profile, bundle);
    assert.equal(manifest.format, 1);
    assert.deepEqual(await listStagingEntries(bundleParent, '.xike-backup-'), []);

    const restored = path.join(restoreParent, 'ok-restored');
    const result = await restoreProfile(bundle, restored);
    assert.equal(result.previous, null);
    assert.deepEqual(await listStagingEntries(restoreParent, '.xike-restore-'), []);
    assert.equal(
      await fs.readFile(path.join(restored, 'course-materials', managedRel), 'utf8'),
      'synthetic-managed-content',
    );
  } finally {
    await cleanupTempRoot(root);
  }
});

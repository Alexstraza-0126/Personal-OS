const fs = require('node:fs/promises');
const { createReadStream, constants } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');

const databases = ['qishi-personal-os.sqlite', 'qishi-knowledge.sqlite'];
const managed = 'course-materials';
const manifestName = 'manifest.json';

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function regular(file, type = 'file') {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || !(type === 'file' ? stat.isFile() : stat.isDirectory()) ||
      !samePath(await fs.realpath(file), path.resolve(file))) {
    throw new Error(`备份不接受链接或特殊路径：${path.basename(file)}`);
  }
  return stat;
}

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

async function checksum(file) {
  const size = (await regular(file)).size;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { size, sha256: hash.digest('hex') };
}

async function tree(root, optional = false) {
  try { await regular(root, 'directory'); }
  catch (error) { if (optional && error.code === 'ENOENT') return []; throw error; }
  const files = [];
  async function walk(directory) {
    const names = await fs.readdir(directory);
    names.sort((left, right) => left.localeCompare(right, 'en'));
    for (const name of names) {
      const file = path.join(directory, name);
      const relative = path.relative(root, file).split(path.sep).join('/');
      if ((await fs.lstat(file)).isDirectory()) {
        await regular(file, 'directory');
        files.push({ path: relative, directory: true });
        await walk(file);
      } else files.push({ path: relative, ...await checksum(file) });
    }
  }
  await walk(root);
  return files;
}

function readDocument(db, key) {
  const row = db.prepare('SELECT value FROM documents WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : undefined;
}

function versionOf(db, index) {
  return index === 0 ? Number(db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get()?.value)
    : db.prepare('PRAGMA user_version').get().user_version;
}

function inspect(db, index) {
  if (!db.prepare('PRAGMA quick_check').all().every(row => row.quick_check === 'ok') ||
      db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('数据库完整性校验失败');
  const version = versionOf(db, index);
  if (version !== [5, 8][index]) throw new Error('不支持的备份数据库版本');
  return version;
}

async function copyTree(source, target, entries) {
  await fs.mkdir(target);
  for (const entry of entries) {
    const from = path.join(source, entry.path);
    const to = path.join(target, entry.path);
    if (entry.directory) await fs.mkdir(to);
    else await fs.copyFile(from, to, constants.COPYFILE_EXCL);
  }
  if (JSON.stringify(await tree(target)) !== JSON.stringify(entries)) throw new Error('托管文件复制校验失败');
}

async function absent(file) {
  try { await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
  return false;
}

async function renameSettled(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(from, to); return; }
    catch (error) {
      if (attempt >= 6 || !['EPERM', 'EBUSY'].includes(error.code)) throw error;
      await delay(35 * (attempt + 1));
    }
  }
}

function validateReferences(db, managedRoot, entries, targetRoot) {
  const files = new Set(entries.filter(entry => !entry.directory).map(entry => entry.path));
  const records = readDocument(db, 'materials');
  if (records != null && !Array.isArray(records)) throw new Error('托管资料清单无效');
  const rewritten = records?.map(record => {
    if (typeof record?.storedPath !== 'string' || !path.isAbsolute(record.storedPath) ||
        !inside(managedRoot, record.storedPath)) throw new Error('托管资料路径越界');
    const relative = path.relative(managedRoot, record.storedPath).split(path.sep).join('/');
    if (!files.has(relative)) throw new Error('托管资料引用的文件不存在');
    return { ...record, storedPath: path.join(targetRoot, relative) };
  });
  return rewritten;
}

// Maintenance operates on a stopped desktop profile. The two reserved SQLite locks also
// reject concurrent database writers while the bundle is copied. No app startup is involved.
async function backupProfile(profile, destination) {
  profile = path.resolve(profile);
  destination = path.resolve(destination);
  await regular(profile, 'directory');
  await regular(path.dirname(destination), 'directory');
  if (inside(profile, destination) || !await absent(destination)) throw new Error('备份目标必须是档案外的新目录');
  let staging = '';
  let published = false;
  const locks = [];
  const sources = [];
  try {
    for (const name of databases) {
      const file = path.join(profile, name);
      await regular(file);
      const lock = new DatabaseSync(file);
      locks.push(lock);
      lock.exec('BEGIN IMMEDIATE');
      sources.push(new DatabaseSync(file, { readOnly: true }));
    }
    const personal = sources[0];
    const managedRoot = readDocument(personal, 'materialsRoot') || path.join(profile, managed);
    if (typeof managedRoot !== 'string' || !path.isAbsolute(managedRoot)) {
      throw new Error('托管根目录与档案或备份目录重叠');
    }
    const resolvedManagedRoot = path.resolve(managedRoot);
    if (samePath(resolvedManagedRoot, path.parse(resolvedManagedRoot).root) ||
        samePath(resolvedManagedRoot, profile) || inside(resolvedManagedRoot, profile) ||
        samePath(resolvedManagedRoot, destination) || inside(resolvedManagedRoot, destination) ||
        inside(destination, resolvedManagedRoot)) {
      throw new Error('托管根目录与档案或备份目录重叠');
    }
    const entries = await tree(managedRoot, true);
    validateReferences(personal, managedRoot, entries, managedRoot);
    staging = await fs.mkdtemp(path.join(path.dirname(destination), '.xike-backup-'));
    const snapshots = [];
    for (const [index, name] of databases.entries()) {
      const version = inspect(sources[index], index);
      const target = path.join(staging, name);
      await backup(sources[index], target);
      const copy = new DatabaseSync(target);
      try {
        copy.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE');
        if (inspect(copy, index) !== version) throw new Error('备份版本不一致');
      }
      finally { copy.close(); }
      snapshots.push({ name, version, ...await checksum(target) });
    }
    await copyTree(managedRoot, path.join(staging, managed), entries);
    if (JSON.stringify(await tree(managedRoot, true)) !== JSON.stringify(entries)) throw new Error('备份期间托管文件发生变化');
    const manifest = { format: 1, externalOriginals: 'references-only', managedRoot, files: entries, databases: snapshots };
    await fs.writeFile(path.join(staging, manifestName), JSON.stringify(manifest, null, 2), { flag: 'wx' });
    if (!await absent(destination)) throw new Error('备份目标已存在');
    await renameSettled(staging, destination);
    published = true;
    return manifest;
  } finally {
    try {
      for (const source of sources) source.close();
      for (const lock of locks.reverse()) lock.close();
    } finally {
      if (staging && !published) await fs.rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 35 }).catch(() => {});
    }
  }
}

async function checkBundle(source) {
  await regular(source, 'directory');
  const file = path.join(source, manifestName);
  await regular(file);
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  if (manifest?.format !== 1 || manifest.externalOriginals !== 'references-only' ||
      typeof manifest.managedRoot !== 'string' || !path.isAbsolute(manifest.managedRoot) ||
      !Array.isArray(manifest.databases) || manifest.databases.length !== databases.length) {
    throw new Error('备份清单无效');
  }
  const files = await tree(path.join(source, managed));
  if (JSON.stringify(files) !== JSON.stringify(manifest.files)) throw new Error('托管清单或校验和不匹配');
  for (const [index, name] of databases.entries()) {
    const entry = manifest.databases[index];
    const dbPath = path.join(source, name);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (!await absent(dbPath + suffix)) throw new Error('备份包含未封存的 SQLite 辅助文件');
    }
    const actual = await checksum(dbPath);
    if (entry.name !== name || entry.sha256 !== actual.sha256 || entry.size !== actual.size) throw new Error('数据库校验和不匹配');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { if (inspect(db, index) !== entry.version) throw new Error('数据库版本不匹配'); }
    finally { db.close(); }
  }
  return manifest;
}

async function restoreProfile(source, destination, { replace = false, publish = renameSettled } = {}) {
  source = path.resolve(source);
  destination = path.resolve(destination);
  const parent = path.dirname(destination);
  await regular(parent, 'directory');
  if (samePath(source, destination) || inside(source, destination) || inside(destination, source)) throw new Error('恢复档案与备份目录重叠');
  const existing = !await absent(destination);
  if (existing && !replace) throw new Error('恢复目标已存在');
  if (existing) await regular(destination, 'directory');
  const manifest = await checkBundle(source);
  let staging = '';
  let published = false;
  try {
    staging = await fs.mkdtemp(path.join(parent, '.xike-restore-'));
    const previous = path.join(parent, path.basename(staging) + '-previous');
    for (const name of databases) {
      const target = path.join(staging, name);
      await fs.copyFile(path.join(source, name), target, constants.COPYFILE_EXCL);
      if ((await checksum(target)).sha256 !== manifest.databases.find(entry => entry.name === name).sha256) throw new Error('暂存数据库校验失败');
    }
    await copyTree(path.join(source, managed), path.join(staging, managed), manifest.files);
    const personal = new DatabaseSync(path.join(staging, databases[0]));
    try {
      const targetRoot = path.join(destination, managed);
      const updated = validateReferences(personal, manifest.managedRoot, manifest.files, targetRoot);
      if (!samePath(targetRoot, manifest.managedRoot)) {
        const write = personal.prepare('UPDATE documents SET value = ? WHERE key = ?');
        personal.exec('BEGIN IMMEDIATE');
        try {
          if (updated) write.run(JSON.stringify(updated), 'materials');
          if (readDocument(personal, 'materialsRoot')) write.run(JSON.stringify(targetRoot), 'materialsRoot');
          personal.exec('COMMIT');
        } catch (error) { personal.exec('ROLLBACK'); throw error; }
      }
      inspect(personal, 0);
      personal.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { personal.close(); }
    if (existing) await renameSettled(destination, previous);
    try {
      await publish(staging, destination);
      published = true;
    } catch (error) {
      if (existing) {
        try { await renameSettled(previous, destination); }
        catch (rollback) { throw new AggregateError([error, rollback], `原档案保留于 ${previous}，请恢复目录后再启动`); }
      }
      throw error;
    }
    return { previous: existing ? previous : null, files: manifest.files };
  } finally {
    if (staging && !published) await fs.rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 35 }).catch(() => {});
  }
}

if (require.main === module) {
  const [verb, source, destination, offline] = process.argv.slice(2);
  if (!source || !destination || offline !== '--offline' || !['backup', 'restore'].includes(verb)) {
    console.error('Usage: node tooling/profile-maintenance.cjs backup|restore <source> <new-directory> --offline');
    process.exitCode = 1;
  } else {
    const task = verb === 'backup' ? backupProfile(source, destination) : restoreProfile(source, destination);
    void task.then(() => console.log('PASS: verified profile bundle')).catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

module.exports = { backupProfile, restoreProfile };

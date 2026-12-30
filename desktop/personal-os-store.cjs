const { FocusReviewStore } = require('../modules/focus-review/main.cjs');
/* oxlint-disable typescript/no-require-imports */
const { DatabaseSync, backup } = require('node:sqlite');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { normalizedBlock, dateForPosition, validDate, normalizeActions, planChanges, inspectPlanChanges, assertCoursesUnchanged, eventOnDate, validateEventWrites } = require('./calendar-domain.mjs');
const storageKeys = ['picker', 'courses', 'materials', 'materialCollections', 'milestones', 'meals', 'reviews', 'workouts', 'nutritionGoals', 'health', 'bodyProfile', 'chatHistory', 'ai', 'materialsRoot'];
const { CourseMetadataError, buildCourseMetadataPreview, applyCourseMetadataChanges, assertStableCourseBindings } = require('./course-metadata.mjs');
const { normalizeTaskDraft, normalizeTaskKnowledgeSource, assignmentTaskKey } = require('./task-domain.mjs');
const { buildImportPreview } = require('./course-import/domain.mjs');

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = action(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

const SQLITE_JOURNAL_SUFFIXES = ['-wal', '-shm', '-journal'];
const SQLITE_SIDECAR_SUFFIXES = ['', ...SQLITE_JOURNAL_SUFFIXES];
const SQLITE_HEADER_MAGIC = Buffer.from('SQLite format 3\0', 'utf8');
const BUSY_FS_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY', 'EROFS']);
const BUSY_SQLITE_ERRCODES = new Set([3, 5, 6, 8, 10, 14]);

function normalizePathForCompare(filePath) {
  return process.platform === 'win32' || process.platform === 'darwin' ? filePath.toLowerCase() : filePath;
}

async function resolveCanonicalPath(targetPath, depth = 0) {
  const resolved = path.resolve(targetPath);
  if (depth > 16) return resolved;
  try {
    return await fs.realpath(resolved);
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return resolved;
  }
  try {
    const stat = await fs.lstat(resolved);
    if (stat.isSymbolicLink()) {
      const linkTarget = await fs.readlink(resolved);
      const canonicalParent = await resolveCanonicalPath(path.dirname(resolved), depth + 1);
      return resolveCanonicalPath(path.resolve(canonicalParent, linkTarget), depth + 1);
    }
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return resolved;
  }
  const parent = path.dirname(resolved);
  if (parent === resolved) return resolved;
  const canonicalParent = await resolveCanonicalPath(parent, depth + 1);
  return path.join(canonicalParent, path.basename(resolved));
}

async function pathExistsStrict(filePath) {
  try {
    await fs.lstat(filePath);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    if (error?.code === 'ENOTDIR') {
      throw new Error('目标路径无效或不可写入，已保留原文件，请另选路径', { cause: error });
    }
    throw new Error('无法检查目标路径的附属文件状态，已保留原文件，请另选路径', { cause: error });
  }
}

function stripSqliteJournalSuffix(filePath) {
  const comparable = normalizePathForCompare(filePath);
  for (const suffix of SQLITE_JOURNAL_SUFFIXES) {
    if (comparable.endsWith(suffix) && filePath.length > suffix.length) {
      return filePath.slice(0, -suffix.length);
    }
  }
  return null;
}

async function assertNoDestinationSidecars(resolvedDest, canonicalDest) {
  const candidates = new Map();
  for (const candidate of [resolvedDest, canonicalDest]) {
    candidates.set(normalizePathForCompare(candidate), candidate);
  }
  for (const base of candidates.values()) {
    for (const suffix of SQLITE_JOURNAL_SUFFIXES) {
      if (await pathExistsStrict(`${base}${suffix}`)) {
        throw new Error('目标路径存在残留或正在使用的数据库附属文件（-wal/-shm/-journal），无法安全覆盖，已保留原文件组，请另选路径');
      }
    }
    const ownerBase = stripSqliteJournalSuffix(base);
    if (ownerBase) {
      for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
        if (await pathExistsStrict(`${ownerBase}${suffix}`)) {
          throw new Error('目标路径属于现有数据库附属文件组，无法安全覆盖，已保留原文件组，请另选路径');
        }
      }
    }
  }
}

async function assertSqliteTargetNotLocked(filePath) {
  let handle;
  const header = Buffer.alloc(100);
  let bytesRead = 0;
  try {
    handle = await fs.open(filePath, 'r');
    ({ bytesRead } = await handle.read(header, 0, header.length, 0));
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    if (BUSY_FS_ERROR_CODES.has(error?.code)) {
      throw new Error('目标路径当前被占用或无权覆盖，已保留原文件，请另选路径', { cause: error });
    }
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
  if (bytesRead < 100 || !header.subarray(0, 16).equals(SQLITE_HEADER_MAGIC)) return;
  if (header[18] !== 1 || header[19] !== 1) return;

  let probe;
  try {
    probe = new DatabaseSync(filePath);
    probe.exec('PRAGMA busy_timeout = 0');
    probe.exec('BEGIN EXCLUSIVE');
    probe.exec('ROLLBACK');
  } catch (error) {
    if (BUSY_SQLITE_ERRCODES.has(error?.errcode) || /locked|busy|readonly/i.test(error?.message || '')) {
      throw new Error('目标路径当前被占用或无法安全覆盖，已保留原文件，请另选路径', { cause: error });
    }
    if (error?.errcode !== 11 && error?.errcode !== 26) throw error;
  } finally {
    try { probe?.close(); } catch {}
  }
}

async function assertSafeBackupDestination(sourceFilename, resolvedDest) {
  const canonicalSource = await resolveCanonicalPath(sourceFilename);
  const protectedPaths = new Set();
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    protectedPaths.add(normalizePathForCompare(`${canonicalSource}${suffix}`));
    protectedPaths.add(normalizePathForCompare(await resolveCanonicalPath(`${sourceFilename}${suffix}`)));
  }
  const canonicalDest = await resolveCanonicalPath(resolvedDest);
  if (protectedPaths.has(normalizePathForCompare(canonicalDest))) {
    throw new Error('不能覆盖正在使用的数据库');
  }

  await assertNoDestinationSidecars(resolvedDest, canonicalDest);

  let lstatInfo;
  try {
    lstatInfo = await fs.lstat(resolvedDest);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    if (error?.code === 'ENOTDIR') {
      throw new Error('目标路径无效或不可写入，已保留原文件，请另选路径', { cause: error });
    }
    if (BUSY_FS_ERROR_CODES.has(error?.code)) {
      throw new Error('目标路径当前被占用或无权覆盖，已保留原文件，请另选路径', { cause: error });
    }
    throw error;
  }

  if (lstatInfo.isDirectory()) {
    throw new Error('目标路径是目录，无法覆盖，请另选路径');
  }

  let effectiveStat = lstatInfo;
  if (lstatInfo.isSymbolicLink()) {
    try {
      effectiveStat = await fs.stat(resolvedDest);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      if (BUSY_FS_ERROR_CODES.has(error?.code)) {
        throw new Error('目标路径当前被占用或无权覆盖，已保留原文件，请另选路径', { cause: error });
      }
      throw error;
    }
    if (effectiveStat.isDirectory()) {
      throw new Error('目标路径是目录，无法覆盖，请另选路径');
    }
  }

  if (!effectiveStat.isFile()) {
    throw new Error('目标路径不是可覆盖的普通文件，已保留原文件，请另选路径');
  }

  try {
    await fs.access(resolvedDest, fs.constants.W_OK);
  } catch (error) {
    if (BUSY_FS_ERROR_CODES.has(error?.code)) {
      throw new Error('目标路径当前被占用或无权覆盖，已保留原文件，请另选路径', { cause: error });
    }
    if (error?.code !== 'ENOENT') throw error;
  }

  await assertSqliteTargetNotLocked(canonicalDest);
}

async function removeSqliteArtifacts(filePath, includePrimary = true) {
  const targets = includePrimary ? SQLITE_SIDECAR_SUFFIXES : SQLITE_SIDECAR_SUFFIXES.slice(1);
  await Promise.all(
    targets.map((suffix) =>
      fs.rm(`${filePath}${suffix}`, { force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {}),
    ),
  );
}

class PersonalOsStore {
  constructor(filename) {
    this.filename = filename;
    this.db = null;
  }

  close() { if (this.db) { this.db.close(); this.db = null; } }

  async backupTo(destination) {
    if (!this.db) throw new Error('数据库尚未打开');
    if (typeof destination !== 'string' || !destination.trim()) throw new Error('无效的备份路径');
    const resolvedDest = path.resolve(destination);
    await assertSafeBackupDestination(this.filename, resolvedDest);

    const tempFile = `${resolvedDest}.${crypto.randomUUID()}.tmp`;
    let committed = false;
    try {
      await backup(this.db, tempFile);
      const copy = new DatabaseSync(tempFile, { readOnly: true });
      try {
        let checks;
        try {
          checks = copy.prepare('PRAGMA quick_check').all();
        } catch (error) {
          throw new Error('数据库备份校验失败', { cause: error });
        }
        if (checks.length !== 1 || checks[0]?.quick_check !== 'ok') throw new Error('数据库备份校验失败');
      } finally {
        copy.close();
      }
      await removeSqliteArtifacts(tempFile, false);
      await assertSafeBackupDestination(this.filename, resolvedDest);
      try {
        await fs.rename(tempFile, resolvedDest);
      } catch (error) {
        if (BUSY_FS_ERROR_CODES.has(error?.code)) {
          throw new Error('目标路径当前被占用或无权覆盖，已保留原文件，请另选路径', { cause: error });
        }
        if (error?.code === 'EISDIR') {
          throw new Error('目标路径是目录，无法覆盖，请另选路径', { cause: error });
        }
        throw error;
      }
      committed = true;
      return destination;
    } finally {
      if (!committed) await removeSqliteArtifacts(tempFile, true);
    }
  }

  async open(legacyPath, defaults) {
    if (this.db) return this;
    await fs.mkdir(path.dirname(this.filename), { recursive: true });
    const db = new DatabaseSync(this.filename);
    try {
      db.exec('PRAGMA foreign_keys = ON');
      db.exec('PRAGMA journal_mode = WAL');
      db.exec(`CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS documents (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, status TEXT NOT NULL, title TEXT NOT NULL, payload TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS calendar_blocks (id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL, date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT NOT NULL, time_zone TEXT NOT NULL, fixed INTEGER NOT NULL, completed INTEGER NOT NULL, payload TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, CHECK(end_at > start_at));
        CREATE INDEX IF NOT EXISTS blocks_by_day ON calendar_blocks(date, start_time);
        CREATE INDEX IF NOT EXISTS blocks_by_task ON calendar_blocks(task_id);
        CREATE TABLE IF NOT EXISTS activity_sessions (id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL, block_id TEXT REFERENCES calendar_blocks(id) ON DELETE SET NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, active_seconds INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS sessions_by_start ON activity_sessions(started_at);
        CREATE TABLE IF NOT EXISTS activity_segments (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES activity_sessions(id) ON DELETE CASCADE, started_at TEXT NOT NULL, ended_at TEXT);
        CREATE TABLE IF NOT EXISTS plan_proposals (id TEXT PRIMARY KEY, base_revision INTEGER NOT NULL, status TEXT NOT NULL, actions TEXT NOT NULL, task_id TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS daily_plan_snapshots (local_date TEXT PRIMARY KEY, blocks TEXT NOT NULL, captured_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS daily_reviews (id TEXT PRIMARY KEY, local_date TEXT NOT NULL, version INTEGER NOT NULL, facts TEXT NOT NULL, narrative TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(local_date, version));`);
      const initialized = db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get();
      if (initialized?.value === '2') {
        transaction(db, () => {
          db.exec("ALTER TABLE calendar_blocks ADD COLUMN start_at TEXT; ALTER TABLE calendar_blocks ADD COLUMN end_at TEXT; ALTER TABLE calendar_blocks ADD COLUMN time_zone TEXT");
          for (const row of db.prepare('SELECT id,payload FROM calendar_blocks').all()) {
            const block = normalizedBlock(JSON.parse(row.payload));
            db.prepare('UPDATE calendar_blocks SET start_at=?,end_at=?,time_zone=?,payload=? WHERE id=?').run(block.startAt, block.endAt, block.timeZone, JSON.stringify(block), row.id);
          }
          db.prepare("UPDATE metadata SET value='3' WHERE key='schema_version'").run();
        });
      } else if (initialized && !['3', '4', '5'].includes(initialized.value)) throw new Error('数据库版本不受支持，未修改现有数据');
      if (!initialized) {
        let source;
        try { source = JSON.parse(await fs.readFile(legacyPath, 'utf8')); }
        catch (error) { if (error.code !== 'ENOENT') throw new Error('旧数据读取失败，未迁移或覆盖原文件'); }
        if (source !== undefined && (!source || typeof source !== 'object' || Array.isArray(source))) throw new Error('旧数据格式无效，未迁移或覆盖原文件');
        if (source) {
          const backup = `${legacyPath}.pre-personal-os.bak`;
          try { await fs.copyFile(legacyPath, backup, require('node:fs').constants.COPYFILE_EXCL); }
          catch (error) { if (error.code !== 'EEXIST') throw error; }
        }
        transaction(db, () => {
          for (const key of storageKeys) db.prepare('INSERT INTO documents(key,value) VALUES (?,?)').run(key, JSON.stringify(source?.[key] ?? defaults[key] ?? (key === 'courses' && !source ? [] : null)));
          this.db = db;
          this.replaceTasks(Array.isArray(source?.tasks) ? source.tasks : []);
          this.replaceBlocks(Array.isArray(source?.events) ? source.events : [], false);
          db.prepare('INSERT INTO metadata(key,value) VALUES (?,?)').run('schema_version', '3');
          db.prepare('INSERT INTO metadata(key,value) VALUES (?,?)').run('calendar_revision', '1');
          db.prepare('INSERT INTO metadata(key,value) VALUES (?,?)').run('legacy_sha256', source ? crypto.createHash('sha256').update(JSON.stringify(source)).digest('hex') : 'none');
        });
      }
      this.db = db;
      if (Number(db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value) < 4) {
        const migrationBackup = `${this.filename}.pre-v4.sqlite`;
        try { await fs.access(migrationBackup); } catch (error) { if (error.code !== 'ENOENT') throw error; await this.backupTo(migrationBackup); }
        db.exec('PRAGMA foreign_keys = OFF');
        try {
          transaction(db, () => {
            db.exec(`CREATE TABLE calendar_blocks_v4 (id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL, date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT NOT NULL, time_zone TEXT NOT NULL, fixed INTEGER NOT NULL, completed INTEGER NOT NULL, payload TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, CHECK(end_at > start_at));
              INSERT INTO calendar_blocks_v4 SELECT id,task_id,date,start_time,end_time,start_at,end_at,time_zone,fixed,completed,payload,revision FROM calendar_blocks;
              DROP TABLE calendar_blocks;
              ALTER TABLE calendar_blocks_v4 RENAME TO calendar_blocks;
              CREATE INDEX blocks_by_day ON calendar_blocks(date,start_time);
              CREATE INDEX blocks_by_task ON calendar_blocks(task_id);
              CREATE INDEX blocks_by_interval ON calendar_blocks(start_at,end_at);
              CREATE TABLE calendar_annotations (id TEXT PRIMARY KEY, status TEXT NOT NULL, payload TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
              CREATE TABLE annotation_history (id INTEGER PRIMARY KEY, annotation_id TEXT NOT NULL, proposal_id TEXT NOT NULL, before_payload TEXT, after_payload TEXT, changed_at TEXT NOT NULL);
              UPDATE metadata SET value='4' WHERE key='schema_version';`);
            if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('迁移后的关联校验失败');
          });
        } finally { db.exec('PRAGMA foreign_keys = ON'); }
      }
      if (Number(db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value) < 5) {
        const migrationBackup = `${this.filename}.pre-v5.sqlite`;
        try { await fs.access(migrationBackup); } catch (error) { if (error.code !== 'ENOENT') throw error; await this.backupTo(migrationBackup); }
        transaction(db, () => {
          db.exec('ALTER TABLE plan_proposals ADD COLUMN new_task TEXT');
          db.prepare("UPDATE metadata SET value='5' WHERE key='schema_version'").run();
        });
      }
      const integrity = db.prepare('PRAGMA quick_check').get();
      if (integrity.quick_check !== 'ok') throw new Error('数据库完整性检查失败');
      transaction(db, () => {
        db.prepare("UPDATE activity_segments SET ended_at=started_at WHERE ended_at IS NULL").run();
        db.prepare("UPDATE activity_sessions SET status='interrupted' WHERE status IN ('running','paused')").run();
      });
      return this;
    } catch (error) { db.close(); this.db = null; throw error; }
  }

  getRevision() { return Number(this.db.prepare("SELECT value FROM metadata WHERE key='calendar_revision'").get().value); }
  bumpRevision() { this.db.prepare("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='calendar_revision'").run(); }
  readState() {
    const state = {};
    for (const row of this.db.prepare('SELECT key,value FROM documents').all()) state[row.key] = JSON.parse(row.value);
    state.tasks = this.db.prepare('SELECT payload FROM tasks ORDER BY rowid').all().map((row) => JSON.parse(row.payload));
    state.events = this.db.prepare('SELECT payload FROM calendar_blocks ORDER BY rowid').all().map((row) => JSON.parse(row.payload));
    state.annotations = this.db.prepare("SELECT payload FROM calendar_annotations WHERE status='active'").all().map((row) => JSON.parse(row.payload));
    state.calendarRevision = this.getRevision();
    return state;
  }

  replaceTasks(tasks) {
    let changedBlocks = false;
    const ids = new Set();
    for (const task of tasks) {
      if (typeof task?.id !== 'string' || !task.id || ids.has(task.id)) throw new Error('任务 ID 无效或重复');
      ids.add(task.id);
    }
    const existing = this.db.prepare('SELECT id FROM tasks').all().map((row) => row.id);
    for (const task of tasks) {
      const payload = JSON.stringify(task);
      const previous = this.db.prepare('SELECT payload FROM tasks WHERE id=?').get(task.id);
      if (previous?.payload === payload) continue;
      this.db.prepare(`INSERT INTO tasks(id,status,title,payload) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,title=excluded.title,payload=excluded.payload,revision=tasks.revision+1`).run(task.id, task.status || 'inbox', task.title || '', payload);
    }
    for (const id of existing) if (!ids.has(id)) {
      for (const block of this.db.prepare('SELECT id,payload FROM calendar_blocks WHERE task_id=?').all(id)) {
        const payload = JSON.parse(block.payload);
        delete payload.taskId;
        this.db.prepare('UPDATE calendar_blocks SET task_id=NULL,payload=?,revision=revision+1 WHERE id=?').run(JSON.stringify(payload), block.id);
        changedBlocks = true;
      }
      this.db.prepare('DELETE FROM tasks WHERE id=?').run(id);
    }
    return changedBlocks;
  }

  replaceBlocks(blocks, syncTraining = true) {
    const changes = new Map();
    let changed = false;
    const ids = new Set();
    for (const raw of blocks) {
      const block = normalizedBlock(raw);
      if (ids.has(block.id)) throw new Error('日程 ID 重复');
      ids.add(block.id);
      const linked = block.taskId && this.db.prepare('SELECT id FROM tasks WHERE id=?').get(block.taskId) ? block.taskId : null;
      if (!linked) delete block.taskId;
      const payload = JSON.stringify(block);
      const previous = this.db.prepare('SELECT payload FROM calendar_blocks WHERE id=?').get(block.id);
      if (previous?.payload === payload) continue;
      changes.set(block.id, block);
      changed = true;
      this.db.prepare(`INSERT INTO calendar_blocks(id,task_id,date,start_time,end_time,start_at,end_at,time_zone,fixed,completed,payload) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET task_id=excluded.task_id,date=excluded.date,start_time=excluded.start_time,end_time=excluded.end_time,start_at=excluded.start_at,end_at=excluded.end_at,time_zone=excluded.time_zone,fixed=excluded.fixed,completed=excluded.completed,payload=excluded.payload,revision=calendar_blocks.revision+1`).run(block.id, linked, block.date, block.startTime, block.endTime, block.startAt, block.endAt, block.timeZone, block.fixed ? 1 : 0, block.completed ? 1 : 0, payload);
    }
    for (const row of this.db.prepare('SELECT id FROM calendar_blocks').all()) if (!ids.has(row.id)) { changes.set(row.id, null); this.db.prepare('DELETE FROM calendar_blocks WHERE id=?').run(row.id); changed = true; }
    if (changed && syncTraining) {
      const raw = this.db.prepare("SELECT value FROM documents WHERE key='workouts'").get()?.value;
      const workouts = raw && JSON.parse(raw);
      if (Array.isArray(workouts) && workouts.some(item => changes.has(item.scheduleEventId))) {
        const next = require('../modules/fitness/main.cjs').reconcileScheduledTraining(workouts, changes);
        const serialized = JSON.stringify(next);
        if (serialized !== raw) this.db.prepare("UPDATE documents SET value=? WHERE key='workouts'").run(serialized);
      }
    }
    return changed;
  }

  previewCourseMetadata(rules) {
    const state = this.readState();
    const changes = buildCourseMetadataPreview(state.courses, rules);
    if (changes.length) assertStableCourseBindings(state.courses, applyCourseMetadataChanges(state.courses, changes), state);
    return { expectedRevision: state.calendarRevision, changes };
  }

  updateCourseMetadata(request) {
    return transaction(this.db, () => {
      if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).length !== 2 || !Object.hasOwn(request, 'changes') || !Object.hasOwn(request, 'expectedRevision') || !Number.isSafeInteger(request.expectedRevision)) throw new CourseMetadataError('课程修改请求无效');
      const state = this.readState();
      if (request.expectedRevision !== state.calendarRevision) throw new CourseMetadataError('课程数据已变化，请重新预览后确认');
      const courses = applyCourseMetadataChanges(state.courses, request.changes);
      assertStableCourseBindings(state.courses, courses, state);
      this.db.prepare("UPDATE documents SET value=? WHERE key='courses'").run(JSON.stringify(courses));
      this.bumpRevision();
      return { courses, calendarRevision: this.getRevision() };
    });
  }

  readPersonalToolsDocuments() {
    const read = this.db.prepare('SELECT value FROM documents WHERE key = ?');
    return { milestones: read.get('milestones')?.value, picker: read.get('picker')?.value };
  }

  savePatch(input, prepare) {
    return transaction(this.db, () => {
      const patch = prepare ? prepare(input) : input;
      if (Object.hasOwn(patch, 'courses')) assertCoursesUnchanged(this.readState().courses, patch.courses);
      if (Array.isArray(patch.events)) {
        const before = this.readState();
        validateEventWrites(patch.events, before.events, before.courses, before.annotations);
      }
      let calendarChanged = Array.isArray(patch.tasks) && this.replaceTasks(patch.tasks);
      if (Array.isArray(patch.events) && this.replaceBlocks(patch.events, !Object.hasOwn(patch, 'workouts'))) calendarChanged = true;
      if (Object.hasOwn(patch, 'courses')) {
        const previous = this.db.prepare("SELECT value FROM documents WHERE key='courses'").get();
        if (previous?.value !== JSON.stringify(patch.courses)) calendarChanged = true;
      }
      if (calendarChanged) this.bumpRevision();
      for (const key of storageKeys) if (Object.hasOwn(patch, key)) this.db.prepare('INSERT INTO documents(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(patch[key]));
      return this.readState();
    });
  }

  previewCourseImport(request) {
    if (JSON.stringify(request).length > 2_000_000) throw new Error('导入预览过大，请分批处理');
    const preview = buildImportPreview(this.readState(), request);
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify({ revision: preview.expectedRevision, changes: preview.changes, conflicts: preview.conflicts })).digest('hex');
    return { ...preview, request: structuredClone(request), fingerprint };
  }

  applyCourseImport(input, acceptConflicts = false) {
    return transaction(this.db, () => {
      if (!input || input.expectedRevision !== this.getRevision()) throw new Error('课程或日程已变化，请重新预览后确认');
      const preview = this.previewCourseImport(input.request);
      if (!preview.valid || preview.fingerprint !== input.fingerprint) throw new Error('导入内容已变化或仍有错误，请重新核对预览');
      if (preview.conflicts.length && acceptConflicts !== true) throw new Error('请明确确认本次预览中的时间冲突');
      if (preview.changes.length) {
        this.db.prepare("INSERT INTO documents(key,value) VALUES ('courses',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(preview.courses));
        this.bumpRevision();
      }
      return { courses: preview.courses, calendarRevision: this.getRevision(), count: preview.changes.length };
    });
  }

  listModels() {
    const state = this.readState();
    const legacyLinks = new Map();
    for (const task of state.tasks) if (task.scheduledEventId) legacyLinks.set(task.scheduledEventId,[...(legacyLinks.get(task.scheduledEventId)||[]),task.id]);
    return {
      revision: state.calendarRevision,
      annotations: state.annotations,
      tasks: state.tasks.map((task) => ({ id: task.id, title: task.title, status: task.status === 'scheduled' ? 'ready' : task.status, estimatedMinutes: task.estimatedMinutes ?? null, remainingMinutes: task.remainingMinutes ?? null, dueAt: task.dueAt ?? null, source: task.source ?? '', revision: this.db.prepare('SELECT revision FROM tasks WHERE id=?').get(task.id)?.revision ?? 1 })),
      calendarBlocks: state.events.map((block) => ({ id: block.id, taskId: block.taskId ?? (legacyLinks.get(block.id)?.length===1?legacyLinks.get(block.id)[0]:null), title: block.title, date: block.date, startTime: block.startTime, endTime: block.endTime, endDate: block.endDate, startAt: block.startAt, endAt: block.endAt, timeZone: block.timeZone, fixed: Boolean(block.fixed), completed: Boolean(block.completed), revision: this.db.prepare('SELECT revision FROM calendar_blocks WHERE id=?').get(block.id)?.revision ?? 1 })),
      activitySessions: this.db.prepare('SELECT * FROM activity_sessions ORDER BY started_at DESC LIMIT 1000').all().map((row) => ({ id: row.id, taskId: row.task_id, blockId: row.block_id, status: row.status, startedAt: row.started_at, endedAt: row.ended_at, activeSeconds: row.active_seconds, source: row.source })),
    };
  }

  findAssignmentTasks(source) {
    const key=assignmentTaskKey(normalizeTaskKnowledgeSource(source));
    return this.readState().tasks.filter(task=>task.knowledgeSource?.kind==='knowledge_assignment' && assignmentTaskKey(task.knowledgeSource)===key);
  }

  createAssignmentTask(draft, source, allowDuplicate=false) {
    if (typeof allowDuplicate!=='boolean') throw new Error('重复任务选项无效');
    const normalized=normalizeTaskDraft(draft), knowledgeSource=normalizeTaskKnowledgeSource(source);
    return transaction(this.db,()=>{
      const state=this.readState(), existing=this.findAssignmentTasks(knowledgeSource);
      if (existing.length && !allowDuplicate) return {created:false,task:existing[0],tasks:state.tasks,calendarRevision:this.getRevision()};
      if (state.tasks.length>=100000) throw new Error('任务数量已达到存储限制，请先整理现有任务');
      const task={...normalized,knowledgeSource,id:`task_${crypto.randomUUID()}`,status:'inbox',createdAt:new Date().toISOString()};
      // Same Task persistence path as manual creation; no Calendar or Proposal write.
      this.replaceTasks([...state.tasks,task]);
      return {created:true,task,tasks:this.readState().tasks,calendarRevision:this.getRevision()};
    });
  }

  createProposal(actions, taskId, now = new Date(), newTask = null) {
    actions = normalizeActions(actions);
    if (!actions.length) throw new Error('日程草案无效');
    if (taskId && !this.db.prepare('SELECT id FROM tasks WHERE id=?').get(taskId)) throw new Error('待安排任务不存在');
    const taskDraft = newTask == null ? null : normalizeTaskDraft(newTask);
    if (taskDraft && actions.some(action=>action.id)) throw new Error('新任务草案须创建新的日程，不能改绑已有日程');
    if (taskId && taskDraft || (taskId || taskDraft) && (actions.length !== 1 || actions[0].type !== 'upsert' || actions[0].kind === 'travel')) throw new Error('一个任务草案须对应一项普通日程');
    const proposal = { id: crypto.randomUUID(), baseRevision: this.getRevision(), status: 'pending', actions, taskId: taskId || null, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 24 * 3600000).toISOString() };
    this.db.prepare('INSERT INTO plan_proposals(id,base_revision,status,actions,task_id,created_at,expires_at,new_task) VALUES (?,?,?,?,?,?,?,?)').run(proposal.id, proposal.baseRevision, proposal.status, JSON.stringify(actions), proposal.taskId, proposal.createdAt, proposal.expiresAt, taskDraft ? JSON.stringify(taskDraft) : null);
    return taskDraft ? { ...proposal, newTask:taskDraft } : proposal;
  }

  getProposal(id) {
    const row = this.db.prepare('SELECT * FROM plan_proposals WHERE id=?').get(id);
    return row && { id: row.id, baseRevision: row.base_revision, status: row.status, actions: JSON.parse(row.actions), taskId: row.task_id, ...(row.new_task ? { newTask:JSON.parse(row.new_task) } : {}), createdAt: row.created_at, expiresAt: row.expires_at };
  }

  listProposals() {
    // Keep incomplete drafts discoverable after the validation window expires.
    // Applying still requires a fresh proposal and a matching calendar revision.
    return this.db.prepare("SELECT id FROM plan_proposals WHERE status='pending' ORDER BY created_at DESC LIMIT 20").all().map((row) => this.getProposal(row.id));
  }

  updateProposal(id, actions) {
    const current = this.getProposal(id);
    if (!current || current.status !== 'pending') throw new Error('草案不存在或已处理');
    actions = normalizeActions(actions);
    if ((current.taskId || current.newTask) && (actions.length !== 1 || actions[0].type !== 'upsert' || actions[0].kind === 'travel')) throw new Error('任务日程草案须保留一项普通日程');
    if (current.newTask && actions.some(action=>action.id)) throw new Error('新任务草案不能改绑已有日程');
    this.db.prepare('UPDATE plan_proposals SET actions=? WHERE id=?').run(JSON.stringify(actions), id);
    return this.getProposal(id);
  }

  rejectProposal(id) {
    const current = this.getProposal(id);
    if (!current || current.status !== 'pending') return { ok: true };
    this.db.prepare("UPDATE plan_proposals SET status='rejected' WHERE id=?").run(id);
    return { ok: true };
  }

  proposalSelection(id, now, selectedIndices) {
      const proposal = this.getProposal(id);
      if (!proposal || proposal.status !== 'pending') throw new Error('草案不存在或已处理');
      if (proposal.expiresAt <= now.toISOString()) throw new Error('草案已过期，请重新生成');
      if (proposal.baseRevision !== this.getRevision()) throw new Error('日程已变化，请重新生成草案');
      const indices = selectedIndices ?? proposal.actions.map((_, index) => index);
      if (!Array.isArray(indices) || !indices.length || new Set(indices).size !== indices.length || indices.some((index) => !Number.isInteger(index) || index < 0 || index >= proposal.actions.length)) throw new Error('请选择有效的草案事项');
      return { proposal, indices };
  }

  previewProposal(id, now = new Date(), selectedIndices) {
    const { proposal, indices } = this.proposalSelection(id, now, selectedIndices);
    const result = inspectPlanChanges(indices.map(index => proposal.actions[index]), this.readState(), now, () => crypto.randomUUID());
    if (result.conflicts.length > 1000) throw new Error('重叠事项过多，请减少本次选择或调整时间');
    return { proposalId: id, baseRevision: proposal.baseRevision,
      selectionKey: crypto.createHash('sha256').update(JSON.stringify([proposal, indices])).digest('hex'), conflicts: result.conflicts };
  }

  applyProposal(id, now = new Date(), selectedIndices, overlapConfirmation) {
    return transaction(this.db, () => {
      const { proposal, indices } = this.proposalSelection(id, now, selectedIndices);
      let preview;
      if (overlapConfirmation !== undefined) {
        const value = overlapConfirmation;
        if (!value || typeof value !== 'object' || Array.isArray(value)
          || Object.keys(value).some(key => !['proposalId','baseRevision','selectionKey','conflictKeys'].includes(key))
          || !Array.isArray(value.conflictKeys) || value.conflictKeys.length > 1000 || new Set(value.conflictKeys).size !== value.conflictKeys.length
          || value.conflictKeys.some(key => typeof key !== 'string' || key.length > 20000)) throw new Error('重叠确认格式无效，请逐项核对');
        preview = this.previewProposal(id, now, indices);
        if (value.proposalId !== id || value.baseRevision !== preview.baseRevision || value.selectionKey !== preview.selectionKey
          || value.conflictKeys.some(key => !preview.conflicts.some(item => item.key === key))) throw new Error('重叠确认已变化，请重新核对');
      }
      const state = this.readState();
      if (proposal.taskId && !state.tasks.some((task) => task.id === proposal.taskId)) throw new Error('待安排任务已不存在，请重新生成草案');
      let linkedTaskId=proposal.taskId;
      if (proposal.taskId) {
        const task=state.tasks.find(task=>task.id===proposal.taskId);
        if (['done','cancelled','blocked'].includes(task.status) || state.events.some(event=>event.taskId===task.id || task.scheduledEventId===event.id)) throw new Error('任务已完成、受阻或已有日程，请查看现有安排');
        if (task.dueAt && indices.some(index=>proposal.actions[index].type==='upsert' && require('./calendar-domain.mjs').interval(proposal.actions[index]).end>Date.parse(task.dueAt))) throw new Error('安排超出任务截止时间');
      }
      if (proposal.newTask) {
        const draft=normalizeTaskDraft(proposal.newTask);
        if (draft.dueAt && indices.some(index=>require('./calendar-domain.mjs').interval(proposal.actions[index]).end>Date.parse(draft.dueAt))) throw new Error('安排超出新任务截止时间');
        linkedTaskId=`task_${crypto.randomUUID()}`;
        const task={...draft,id:linkedTaskId,status:'inbox',createdAt:now.toISOString()};
        this.replaceTasks([...state.tasks,task]);
      }
      const result = planChanges(indices.map((index) => proposal.actions[index]), state, now, () => crypto.randomUUID(), overlapConfirmation?.conflictKeys);
      for (const [index, change] of result.changes.entries()) {
        delete change.overlapConfirmation;
        const actionIndex = indices.map(i => proposal.actions[i]).map((action, i) => action.type === 'upsert' ? i : -1).filter(i => i >= 0)[index];
        const conflicts = preview?.conflicts.filter(item => item.candidate.actionIndex === actionIndex || item.occupied.kind === 'proposal' && item.occupied.actionIndex === actionIndex) ?? [];
        if (conflicts.length) change.overlapConfirmation = { ...overlapConfirmation, confirmedAt: now.toISOString(), conflicts };
      }
      if (linkedTaskId) {
        if (result.changes.length !== 1) throw new Error('任务与日程关联不完整');
        if (result.changes[0].taskId && result.changes[0].taskId!==linkedTaskId) throw new Error('不能改绑其他任务的日程');
        result.changes[0].taskId=linkedTaskId;
      }
      this.replaceBlocks(result.events);
      for (const annotation of result.annotations) {
        const old = state.annotations.find((item) => item.id === annotation.id);
        if (JSON.stringify(old) === JSON.stringify(annotation)) continue;
        this.db.prepare("INSERT INTO calendar_annotations(id,status,payload) VALUES (?,'active',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,status='active',revision=calendar_annotations.revision+1").run(annotation.id, JSON.stringify(annotation));
        this.db.prepare('INSERT INTO annotation_history(annotation_id,proposal_id,before_payload,after_payload,changed_at) VALUES (?,?,?,?,?)').run(annotation.id, id, old ? JSON.stringify(old) : null, JSON.stringify(annotation), now.toISOString());
      }
      for (const old of state.annotations.filter((item) => !result.annotations.some((next) => next.id === item.id))) {
        this.db.prepare("UPDATE calendar_annotations SET status='revoked',revision=revision+1 WHERE id=?").run(old.id);
        this.db.prepare('INSERT INTO annotation_history(annotation_id,proposal_id,before_payload,after_payload,changed_at) VALUES (?,?,?,?,?)').run(old.id, id, JSON.stringify(old), null, now.toISOString());
      }
      this.bumpRevision();
      const remainingActions = proposal.actions.filter((_, index) => !indices.includes(index));
      this.db.prepare('UPDATE plan_proposals SET status=?,actions=?,base_revision=? WHERE id=?').run(remainingActions.length ? 'pending' : 'applied', JSON.stringify(remainingActions), this.getRevision(), id);
      return { ...result, tasks:this.readState().tasks, remainingActions, revision: this.getRevision() };
    });
  }

  get focusReview() {
    const db = this.db;
    return new FocusReviewStore(db, {
      hasTask: id => Boolean(db.prepare('SELECT id FROM tasks WHERE id=?').get(id)),
      hasBlock: id => Boolean(db.prepare('SELECT id FROM calendar_blocks WHERE id=?').get(id)),
      blocks: date => db.prepare('SELECT payload FROM calendar_blocks ORDER BY rowid').all()
        .map(row => normalizedBlock(JSON.parse(row.payload))).filter(block => eventOnDate(block, date)),
      completedTasks: date => {
        const start = Date.parse(`${date}T00:00:00+08:00`);
        const end = start + 86400000;
        return db.prepare("SELECT payload FROM tasks WHERE status='done'").all().filter(row => {
          const completed = Date.parse(JSON.parse(row.payload).completedAt);
          return completed >= start && completed < end;
        }).length;
      },
    }, transaction, validDate);
  }

  recordSession(...args) { return this.focusReview.recordSession(...args); }
  captureDailyPlan(...args) { return this.focusReview.captureDailyPlan(...args); }
  factsForDay(...args) { return this.focusReview.factsForDay(...args); }
  reviewDay(...args) { return this.focusReview.reviewDay(...args); }
  listReviews(...args) { return this.focusReview.listReviews(...args); }

}

module.exports = { PersonalOsStore, normalizedBlock, dateForPosition };

/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { PersonalOsStore } = require('./personal-os-store.cjs');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-personal-os-'));
  const oldPath = path.join(root, 'qishi-state.json');
  const dbPath = path.join(root, 'qishi-personal-os.sqlite');
  let store;
  let reopened;
  try {
    const legacy = {
      tasks: [{ id: 'task-1', title: '复习', status: 'scheduled', scheduledEventId: 'event-1' }],
      events: [{ id: 'event-1', title: '复习', taskId: 'task-1', date: '2026-09-24', week: 4, day: 4, row: 1, startTime: '10:00', endTime: '11:00' }],
      courses: [{ id: 'course-1', day: 3, row: 1, span: 1, activeWeeks: [4], time: '10:00–11:00' }], ai: { encryptedKey: 'ciphertext-fixture' }, materials: [{ id: 'asset-1', storedPath: 'placeholder' }],
    };
    await fs.writeFile(oldPath, JSON.stringify(legacy));
    store = await new PersonalOsStore(dbPath).open(oldPath, {});
    assert.equal(store.readState().tasks[0].id, 'task-1');
    assert.equal(store.readState().events[0].taskId, 'task-1');
    assert.equal(store.listModels().calendarBlocks[0].startAt, '2026-09-24T02:00:00.000Z');
    assert.equal(store.listModels().calendarBlocks[0].endAt, '2026-09-24T03:00:00.000Z');
    assert.equal(store.listModels().calendarBlocks[0].timeZone, 'Asia/Shanghai');
    assert.equal(store.readState().ai.encryptedKey, legacy.ai.encryptedKey);
    assert.deepEqual(JSON.parse(await fs.readFile(`${oldPath}.pre-personal-os.bak`, 'utf8')), legacy);
    assert.equal(store.listModels().activitySessions.length, 0, 'legacy completion must not invent actual work');
    const completed = [
      '2029-12-31T15:59:59.999Z', '2029-12-31T16:00:00Z', '2030-01-01T00:00:00+08:00',
      '2030-01-01T23:59:59+08:00', '2030-01-01T17:30:00.000Z',
    ].map((completedAt, index) => ({ id: `done-${index}`, title: '合成任务', status: 'done', completedAt }));
    store.savePatch({ tasks: [...legacy.tasks, ...completed] });
    assert.equal(store.factsForDay('2029-12-31').confirmedTasks, 1);
    assert.equal(store.factsForDay('2030-01-01').confirmedTasks, 3);
    assert.equal(store.factsForDay('2030-01-02').confirmedTasks, 1);
    store.savePatch({ tasks: legacy.tasks });
    const initialPlan = store.captureDailyPlan('2026-09-24', new Date('2026-09-23T23:00:00Z'));
    assert.equal(initialPlan.blocks.length, 1);

    store.savePatch({ events: [legacy.events[0], { ...legacy.events[0], id: 'event-2', startTime: '12:00', endTime: '13:00' }] });
    assert.equal(store.listModels().calendarBlocks.filter((item) => item.taskId === 'task-1').length, 2);
    const before = store.getRevision();
    assert.throws(() => store.savePatch({ events: [{ ...legacy.events[0], endTime: '09:00' }] }), /时间无效/);
    assert.equal(store.getRevision(), before);
    assert.equal(store.readState().events.length, 2);

    const proposal = store.createProposal([{ type: 'upsert', id: 'event-1', title: '复习', date: '2026-09-25', startTime: '10:00', endTime: '11:00' }], null, new Date('2026-09-23T00:00:00Z'));
    const applied = store.applyProposal(proposal.id, new Date('2026-09-23T01:00:00Z'));
    assert.equal(applied.events.find((item) => item.id === 'event-1').date, '2026-09-25');
    assert.throws(() => store.applyProposal(proposal.id, new Date('2026-09-23T01:00:00Z')), /已处理/);
    const stale = store.createProposal([{ type: 'upsert', id: 'event-1', title: '复习', date: '2026-09-26', startTime: '10:00', endTime: '11:00' }], null, new Date('2026-09-23T00:00:00Z'));
    store.savePatch({ events: [...applied.events, { ...legacy.events[0], id: 'event-3', startTime: '14:00', endTime: '15:00' }] });
    assert.throws(() => store.applyProposal(stale.id, new Date('2026-09-23T01:00:00Z')), /已变化/);
    assert.throws(() => store.savePatch({ courses: [] }), /课程记录保持固定/);
    const courseConflict = store.createProposal([{ type: 'upsert', title: '不能覆盖课程', date: '2026-09-23', startTime: '10:00', endTime: '11:00' }], null, new Date('2026-09-23T00:00:00Z'));
    assert.throws(() => store.applyProposal(courseConflict.id, new Date('2026-09-23T01:00:00Z')), /冲突|重叠/);

    const start = store.recordSession({ type: 'start', id: 'session-1', taskId: 'task-1', blockId: 'event-1' }, new Date('2026-09-24T02:00:00Z'));
    assert.equal(store.recordSession({ type: 'start', id: 'session-1' }, new Date('2026-09-24T02:00:01Z')).id, start.id);
    const paused = store.recordSession({ type: 'pause', sessionId: start.id }, new Date('2026-09-24T02:10:00Z'));
    assert.equal(paused.activeSeconds, 600);
    store.recordSession({ type: 'resume', sessionId: start.id }, new Date('2026-09-24T02:15:00Z'));
    const done = store.recordSession({ type: 'finish', sessionId: start.id }, new Date('2026-09-24T02:30:00Z'));
    assert.equal(done.activeSeconds, 1500);
    assert.equal(store.readState().tasks[0].status, 'scheduled');
    const review = store.reviewDay('2026-09-24', '已核对');
    assert.equal(review.facts.focusSeconds, 1500);
    assert.equal(review.facts.scheduledBlocks, 1);
    assert.equal(review.facts.addedBlocks, 2);
    assert.equal(review.facts.planSource, 'snapshot');
    assert.equal(store.listReviews()[0].narrative, '已核对');
    store.recordSession({ type: 'start', id: 'session-2', taskId: 'task-1' }, new Date('2026-09-24T04:00:00Z'));
    store.recordSession({ type: 'pause', sessionId: 'session-2' }, new Date('2026-09-24T04:01:00Z'));
    reopened = await new PersonalOsStore(dbPath).open(oldPath, {});
    assert.equal(reopened.readState().events.length, 3);
    assert.equal(reopened.listReviews().length, 1);
    assert.equal(reopened.readState().ai.encryptedKey, legacy.ai.encryptedKey);
    assert.equal(reopened.listModels().activitySessions.find((item) => item.id === 'session-2').status, 'interrupted');
    assert.equal(reopened.factsForDay('2026-09-24').focusSeconds, 1560, 'completed focus segments survive restart');
    const backupPath = path.join(root, 'export.sqlite');
    await store.backupTo(backupPath);
    const expectedCleanState = store.readState();
    const expectedCleanReviews = store.listReviews();
    const copy = await new PersonalOsStore(backupPath).open(oldPath, {});
    try {
      const copiedState = copy.readState();
      assert.deepEqual(copiedState.tasks, expectedCleanState.tasks);
      assert.deepEqual(copiedState.events, expectedCleanState.events);
      assert.deepEqual(copy.listReviews(), expectedCleanReviews);
      assert.equal(copiedState.ai.encryptedKey, expectedCleanState.ai.encryptedKey);
    } finally {
      copy.close();
    }

    // (a) Reject active database and its WAL/SHM/journal sidecars
    await fs.access(`${dbPath}-wal`);
    for (const forbidden of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]) {
      await assert.rejects(() => store.backupTo(forbidden), /不能覆盖正在使用的数据库/);
    }

    // (b) Reject symlinks pointing to active database or its sidecars (direct file symlink & directory link)
    const dbSymlink = path.join(root, 'live-db-symlink.sqlite');
    const walSymlink = path.join(root, 'live-wal-symlink.sqlite');
    const journalSymlink = path.join(root, 'live-journal-symlink.sqlite');
    let fileSymlinksCreated = false;
    try {
      await fs.symlink(dbPath, dbSymlink);
      await fs.symlink(`${dbPath}-wal`, walSymlink);
      await fs.symlink(`${dbPath}-journal`, journalSymlink);
      fileSymlinksCreated = true;
    } catch (error) {
      if (!(process.platform === 'win32' && error?.code === 'EPERM')) throw error;
    }
    if (fileSymlinksCreated) {
      await assert.rejects(() => store.backupTo(dbSymlink), /不能覆盖正在使用的数据库/);
      await assert.rejects(() => store.backupTo(walSymlink), /不能覆盖正在使用的数据库/);
      await assert.rejects(() => store.backupTo(journalSymlink), /不能覆盖正在使用的数据库/);
    }
    const dirLink = path.join(root, 'live-dir-link');
    await fs.symlink(root, dirLink, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(() => store.backupTo(path.join(dirLink, path.basename(dbPath))), /不能覆盖正在使用的数据库/);
    await assert.rejects(() => store.backupTo(path.join(dirLink, `${path.basename(dbPath)}-wal`)), /不能覆盖正在使用的数据库/);

    // Case-sensitive filesystems allow distinct-cased backup filenames
    const altCasePath = path.join(root, 'Qishi-Personal-OS.sqlite');
    if (process.platform === 'linux') {
      await store.backupTo(altCasePath);
      assert.equal((await fs.readdir(root)).some((name) => name.includes('.tmp')), false);
    } else {
      await assert.rejects(() => store.backupTo(altCasePath), /不能覆盖正在使用的数据库/);
    }

    // (c) Atomic overwrite of an existing valid backup leaves no .tmp or temp sidecar files
    const backupDir = path.join(root, 'atomic-backups');
    await fs.mkdir(backupDir);
    const atomicBackupPath = path.join(backupDir, 'export.sqlite');
    await store.backupTo(atomicBackupPath);
    assert.deepEqual(await fs.readdir(backupDir), ['export.sqlite']);

    store.savePatch({ events: [...store.readState().events, { ...legacy.events[0], id: 'event-4', startTime: '16:00', endTime: '17:00' }] });
    await store.backupTo(atomicBackupPath);
    assert.deepEqual(await fs.readdir(backupDir), ['export.sqlite']);
    const expectedAtomicState = store.readState();
    const expectedAtomicReviews = store.listReviews();
    const intactBackupBytes = await fs.readFile(atomicBackupPath);

    // (d1) Failure during PRAGMA quick_check preserves existing backup byte-for-byte and leaves no .tmp files
    const corruptQuickCheckPath = path.join(root, 'corrupt-quick-check.sqlite');
    const seedCorrupt = new DatabaseSync(corruptQuickCheckPath);
    try {
      seedCorrupt.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, tag TEXT);');
      for (let index = 0; index < 32; index += 1) seedCorrupt.prepare('INSERT INTO items(tag) VALUES (?)').run(`tag-${index}`);
    } finally {
      seedCorrupt.close();
    }
    const corruptBytes = await fs.readFile(corruptQuickCheckPath);
    const pageSize = corruptBytes.readUInt16BE(16);
    corruptBytes[pageSize] = 0xff;
    await fs.writeFile(corruptQuickCheckPath, corruptBytes);
    const brokenQuickCheckStore = new PersonalOsStore(corruptQuickCheckPath);
    brokenQuickCheckStore.db = new DatabaseSync(corruptQuickCheckPath);
    try {
      await assert.rejects(() => brokenQuickCheckStore.backupTo(atomicBackupPath), /数据库备份校验失败/);
    } finally {
      brokenQuickCheckStore.close();
    }
    assert.equal(Buffer.compare(await fs.readFile(atomicBackupPath), intactBackupBytes), 0, 'existing backup must remain byte-for-byte intact after quick_check failure');
    assert.deepEqual(await fs.readdir(backupDir), ['export.sqlite']);

    // (d2) Failure during backup() preserves existing backup byte-for-byte and leaves no .tmp files
    const corruptHeaderPath = path.join(root, 'corrupt-header.sqlite');
    const seedBadHeader = new DatabaseSync(corruptHeaderPath);
    try {
      seedBadHeader.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, tag TEXT);');
    } finally {
      seedBadHeader.close();
    }
    const badHeaderBytes = await fs.readFile(corruptHeaderPath);
    badHeaderBytes.fill(0, 0, 16);
    await fs.writeFile(corruptHeaderPath, badHeaderBytes);
    const brokenBackupStore = new PersonalOsStore(corruptHeaderPath);
    brokenBackupStore.db = new DatabaseSync(corruptHeaderPath);
    try {
      await assert.rejects(() => brokenBackupStore.backupTo(atomicBackupPath));
    } finally {
      brokenBackupStore.close();
    }
    assert.equal(Buffer.compare(await fs.readFile(atomicBackupPath), intactBackupBytes), 0, 'existing backup must remain byte-for-byte intact after backup() failure');
    assert.deepEqual(await fs.readdir(backupDir), ['export.sqlite']);

    // (d3) Target path is a directory -> refused cleanly with existing contents preserved
    await assert.rejects(() => store.backupTo(backupDir), /目录.*另选路径/);
    assert.equal(Buffer.compare(await fs.readFile(atomicBackupPath), intactBackupBytes), 0);
    assert.deepEqual(await fs.readdir(backupDir), ['export.sqlite']);

    const verifiedAtomicCopy = await new PersonalOsStore(atomicBackupPath).open(oldPath, {});
    try {
      const atomicState = verifiedAtomicCopy.readState();
      assert.deepEqual(atomicState.tasks, expectedAtomicState.tasks);
      assert.deepEqual(atomicState.events, expectedAtomicState.events);
      assert.deepEqual(atomicState.events.map((item) => item.id), ['event-1', 'event-2', 'event-3', 'event-4']);
      assert.deepEqual(verifiedAtomicCopy.listReviews(), expectedAtomicReviews);
    } finally {
      verifiedAtomicCopy.close();
    }

    // (e) Clean target vs residual WAL/SHM/journal file group regression (exact WAL repro)
    const walCaseDir = path.join(root, 'wal-cases');
    await fs.mkdir(walCaseDir);
    const newWalDbPath = path.join(walCaseDir, 'source-new.sqlite');
    const oldWalDbPath = path.join(walCaseDir, 'source-old.sqlite');
    const residualDir = path.join(walCaseDir, 'residual-target');
    const cleanWalDir = path.join(walCaseDir, 'clean-target');
    await fs.mkdir(residualDir);
    await fs.mkdir(cleanWalDir);

    const newWalStore = new PersonalOsStore(newWalDbPath);
    newWalStore.db = new DatabaseSync(newWalDbPath);
    try {
      newWalStore.db.exec("PRAGMA journal_mode = WAL; CREATE TABLE cases (id TEXT PRIMARY KEY, content TEXT NOT NULL); INSERT INTO cases(id, content) VALUES ('NEW', 'new-content');");

      const residualTargetPath = path.join(residualDir, 'target.sqlite');
      const oldWalDb = new DatabaseSync(oldWalDbPath);
      try {
        oldWalDb.exec("PRAGMA journal_mode = WAL; CREATE TABLE cases (id TEXT PRIMARY KEY, content TEXT NOT NULL); INSERT INTO cases(id, content) VALUES ('OLD', 'old-content');");
        await fs.copyFile(oldWalDbPath, residualTargetPath);
        await fs.copyFile(`${oldWalDbPath}-wal`, `${residualTargetPath}-wal`);
        await fs.copyFile(`${oldWalDbPath}-shm`, `${residualTargetPath}-shm`);
      } finally {
        oldWalDb.close();
      }
      assert((await fs.stat(`${residualTargetPath}-wal`)).size > 0, 'residual -wal must carry uncheckpointed frames');

      // (e1) Clean target succeeds and reopened DB matches source IDs and content
      const cleanWalTargetPath = path.join(cleanWalDir, 'clean.sqlite');
      await newWalStore.backupTo(cleanWalTargetPath);
      assert.deepEqual(await fs.readdir(cleanWalDir), ['clean.sqlite']);
      const cleanReopened = new DatabaseSync(cleanWalTargetPath);
      try {
        assert.equal(cleanReopened.prepare('PRAGMA quick_check').get()?.quick_check, 'ok');
        assert.deepEqual(
          cleanReopened.prepare('SELECT id, content FROM cases ORDER BY id').all().map((row) => ({ id: row.id, content: row.content })),
          [{ id: 'NEW', content: 'new-content' }],
        );
      } finally {
        cleanReopened.close();
      }

      // (e2) Residual WAL/SHM target MUST be refused, original file group preserved byte-for-byte, and still reads OLD
      const residualMainBefore = await fs.readFile(residualTargetPath);
      const residualWalBefore = await fs.readFile(`${residualTargetPath}-wal`);
      const residualShmBefore = await fs.readFile(`${residualTargetPath}-shm`);
      await assert.rejects(() => newWalStore.backupTo(residualTargetPath), /另选路径/);
      assert.deepEqual((await fs.readdir(residualDir)).sort(), ['target.sqlite', 'target.sqlite-shm', 'target.sqlite-wal']);
      assert.equal(Buffer.compare(await fs.readFile(residualTargetPath), residualMainBefore), 0, 'residual main DB must remain untouched');
      assert.equal(Buffer.compare(await fs.readFile(`${residualTargetPath}-wal`), residualWalBefore), 0, 'residual -wal must not be deleted or modified');
      assert.equal(Buffer.compare(await fs.readFile(`${residualTargetPath}-shm`), residualShmBefore), 0, 'residual -shm must not be deleted or modified');

      // Also refuse orphaned -wal without a main file, sidecar target path, and symlink pointing to residual WAL target
      const orphanWalDir = path.join(walCaseDir, 'orphan-wal');
      await fs.mkdir(orphanWalDir);
      const orphanTargetPath = path.join(orphanWalDir, 'orphan.sqlite');
      await fs.copyFile(`${residualTargetPath}-wal`, `${orphanTargetPath}-wal`);
      await assert.rejects(() => newWalStore.backupTo(orphanTargetPath), /另选路径/);
      assert.deepEqual(await fs.readdir(orphanWalDir), ['orphan.sqlite-wal']);
      assert.equal(Buffer.compare(await fs.readFile(`${orphanTargetPath}-wal`), residualWalBefore), 0);

      await assert.rejects(() => newWalStore.backupTo(`${residualTargetPath}-wal`), /另选路径/);
      assert.equal(Buffer.compare(await fs.readFile(`${residualTargetPath}-wal`), residualWalBefore), 0);
      const residualDirLink = path.join(walCaseDir, 'residual-dir-link');
      await fs.symlink(residualDir, residualDirLink, process.platform === 'win32' ? 'junction' : 'dir');
      await assert.rejects(() => newWalStore.backupTo(path.join(residualDirLink, 'target.sqlite')), /另选路径/);
      if (fileSymlinksCreated) {
        const residualFileLink = path.join(walCaseDir, 'residual-file-link.sqlite');
        await fs.symlink(residualTargetPath, residualFileLink);
        await assert.rejects(() => newWalStore.backupTo(residualFileLink), /另选路径/);
      }

      const residualReopened = new DatabaseSync(residualTargetPath);
      try {
        assert.equal(residualReopened.prepare('PRAGMA quick_check').get()?.quick_check, 'ok');
        assert.deepEqual(
          residualReopened.prepare('SELECT id, content FROM cases ORDER BY id').all().map((row) => ({ id: row.id, content: row.content })),
          [{ id: 'OLD', content: 'old-content' }],
        );
      } finally {
        residualReopened.close();
      }

      // (e3) Residual -journal sidecar at target path is also refused without deleting the journal
      const journalDir = path.join(walCaseDir, 'residual-journal');
      await fs.mkdir(journalDir);
      const journalTargetPath = path.join(journalDir, 'target.sqlite');
      const seedJournalTarget = new DatabaseSync(journalTargetPath);
      try {
        seedJournalTarget.exec("PRAGMA journal_mode = DELETE; CREATE TABLE cases (id TEXT PRIMARY KEY, content TEXT NOT NULL); INSERT INTO cases(id, content) VALUES ('JOURNAL', 'journal-content');");
      } finally {
        seedJournalTarget.close();
      }
      await fs.writeFile(`${journalTargetPath}-journal`, Buffer.from('synthetic-rollback-journal'));
      const journalMainBefore = await fs.readFile(journalTargetPath);
      const journalSidecarBefore = await fs.readFile(`${journalTargetPath}-journal`);
      await assert.rejects(() => newWalStore.backupTo(journalTargetPath), /另选路径/);
      assert.deepEqual((await fs.readdir(journalDir)).sort(), ['target.sqlite', 'target.sqlite-journal']);
      assert.equal(Buffer.compare(await fs.readFile(journalTargetPath), journalMainBefore), 0);
      assert.equal(Buffer.compare(await fs.readFile(`${journalTargetPath}-journal`), journalSidecarBefore), 0);

      // (f1) Target occupied by an open WAL PersonalOsStore -> refused cleanly with zero temp files
      const occupiedWalDir = path.join(walCaseDir, 'occupied-wal');
      await fs.mkdir(occupiedWalDir);
      const occupiedWalPath = path.join(occupiedWalDir, 'occupied.sqlite');
      const occupiedLegacyPath = path.join(occupiedWalDir, 'occupied-legacy.json');
      await fs.writeFile(occupiedLegacyPath, JSON.stringify({
        tasks: [{ id: 'task-occupied', title: '保留原库', status: 'inbox' }],
        events: [{ id: 'event-occupied', title: '保留日程', taskId: 'task-occupied', date: '2026-09-28', week: 5, day: 1, row: 1, startTime: '09:00', endTime: '10:00' }],
        courses: [],
      }));
      const occupiedStore = await new PersonalOsStore(occupiedWalPath).open(occupiedLegacyPath, {});
      try {
        await assert.rejects(() => store.backupTo(occupiedWalPath), /另选路径/);
        assert.equal((await fs.readdir(occupiedWalDir)).some((name) => name.includes('.tmp')), false);
        assert.deepEqual(occupiedStore.readState().tasks.map((item) => item.id), ['task-occupied']);
      } finally {
        occupiedStore.close();
      }
      const reopenedOccupiedWal = await new PersonalOsStore(occupiedWalPath).open(occupiedLegacyPath, {});
      try {
        assert.deepEqual(reopenedOccupiedWal.readState().tasks.map((item) => item.id), ['task-occupied']);
        assert.deepEqual(reopenedOccupiedWal.readState().events.map((item) => item.id), ['event-occupied']);
      } finally {
        reopenedOccupiedWal.close();
      }

      // (f2) Target occupied by an active SQLite lock in DELETE mode (no -wal/-shm/-journal sidecars on disk)
      const occupiedLockDir = path.join(walCaseDir, 'occupied-lock');
      await fs.mkdir(occupiedLockDir);
      const occupiedLockPath = path.join(occupiedLockDir, 'locked.sqlite');
      const seedLocked = new DatabaseSync(occupiedLockPath);
      try {
        seedLocked.exec("PRAGMA journal_mode = DELETE; CREATE TABLE cases (id TEXT PRIMARY KEY, content TEXT NOT NULL); INSERT INTO cases(id, content) VALUES ('LOCKED', 'locked-content');");
      } finally {
        seedLocked.close();
      }
      const lockedBytesBefore = await fs.readFile(occupiedLockPath);
      const lockHolder = new DatabaseSync(occupiedLockPath);
      try {
        lockHolder.exec('BEGIN EXCLUSIVE');
        assert.deepEqual(await fs.readdir(occupiedLockDir), ['locked.sqlite']);
        await assert.rejects(() => newWalStore.backupTo(occupiedLockPath), /被占用.*另选路径/);
        assert.deepEqual(await fs.readdir(occupiedLockDir), ['locked.sqlite']);
      } finally {
        try { lockHolder.exec('ROLLBACK'); } catch {}
        lockHolder.close();
      }
      assert.equal(Buffer.compare(await fs.readFile(occupiedLockPath), lockedBytesBefore), 0, 'locked target must remain byte-for-byte intact');
      const reopenedLocked = new DatabaseSync(occupiedLockPath);
      try {
        assert.deepEqual(
          reopenedLocked.prepare('SELECT id, content FROM cases').all().map((row) => ({ id: row.id, content: row.content })),
          [{ id: 'LOCKED', content: 'locked-content' }],
        );
      } finally {
        reopenedLocked.close();
      }

      // (f3) Commit-time fs.rename EBUSY (e.g. Windows open handle) preserves original backup and cleans up temp files
      const busyRenameDir = path.join(walCaseDir, 'busy-rename');
      await fs.mkdir(busyRenameDir);
      const busyTargetPath = path.join(busyRenameDir, 'existing.sqlite');
      const seedBusyTarget = new DatabaseSync(busyTargetPath);
      try {
        seedBusyTarget.exec("PRAGMA journal_mode = DELETE; CREATE TABLE cases (id TEXT PRIMARY KEY, content TEXT NOT NULL); INSERT INTO cases(id, content) VALUES ('KEEP', 'keep-content');");
      } finally {
        seedBusyTarget.close();
      }
      const busyTargetBytesBefore = await fs.readFile(busyTargetPath);
      const originalRename = fs.rename;
      fs.rename = async () => {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      };
      try {
        await assert.rejects(() => newWalStore.backupTo(busyTargetPath), /被占用.*另选路径/);
      } finally {
        fs.rename = originalRename;
      }
      assert.deepEqual(await fs.readdir(busyRenameDir), ['existing.sqlite']);
      assert.equal(Buffer.compare(await fs.readFile(busyTargetPath), busyTargetBytesBefore), 0, 'existing backup must remain byte-for-byte intact after EBUSY rename failure');
      const reopenedBusyTarget = new DatabaseSync(busyTargetPath);
      try {
        assert.deepEqual(
          reopenedBusyTarget.prepare('SELECT id, content FROM cases').all().map((row) => ({ id: row.id, content: row.content })),
          [{ id: 'KEEP', content: 'keep-content' }],
        );
      } finally {
        reopenedBusyTarget.close();
      }
      // (f4) TOCTOU: residual -wal appearing after backup() and before commit is refused and temp files are cleaned up
      const toctouDir = path.join(walCaseDir, 'toctou-wal');
      await fs.mkdir(toctouDir);
      const toctouTargetPath = path.join(toctouDir, 'toctou.sqlite');
      const seedToctou = new DatabaseSync(toctouTargetPath);
      try {
        seedToctou.exec("PRAGMA journal_mode = DELETE; CREATE TABLE cases (id TEXT PRIMARY KEY, content TEXT NOT NULL); INSERT INTO cases(id, content) VALUES ('TOCTOU', 'original-toctou');");
      } finally {
        seedToctou.close();
      }
      const toctouMainBefore = await fs.readFile(toctouTargetPath);
      const originalRm = fs.rm;
      let injectedToctouWal = false;
      fs.rm = async (target, options) => {
        const result = await originalRm(target, options);
        if (!injectedToctouWal && typeof target === 'string' && target.endsWith('.tmp-wal')) {
          injectedToctouWal = true;
          await fs.writeFile(`${toctouTargetPath}-wal`, residualWalBefore);
        }
        return result;
      };
      try {
        await assert.rejects(() => newWalStore.backupTo(toctouTargetPath), /另选路径/);
      } finally {
        fs.rm = originalRm;
      }
      assert.equal(injectedToctouWal, true, 'TOCTOU hook must have injected residual -wal before commit');
      assert.deepEqual((await fs.readdir(toctouDir)).sort(), ['toctou.sqlite', 'toctou.sqlite-wal']);
      assert.equal(Buffer.compare(await fs.readFile(toctouTargetPath), toctouMainBefore), 0, 'target DB must remain byte-for-byte intact after TOCTOU refusal');
      assert.equal(Buffer.compare(await fs.readFile(`${toctouTargetPath}-wal`), residualWalBefore), 0, 'residual -wal must remain untouched after TOCTOU refusal');
    } finally {
      newWalStore.close();
    }

    for (const filename of ['package.json', 'desktop/package.json']) {
      const manifest = JSON.parse(await fs.readFile(path.join(__dirname, '..', filename), 'utf8'));
      assert(manifest.build.files.some(item =>
        typeof item === 'string' ? item.endsWith('personal-os-store.cjs')
          : item.to === 'desktop' && item.filter?.includes('personal-os-store.cjs')));
    }
    console.log('PASS: SQLite migration, backup, rollback, linked blocks, proposal revision, focus segments, review and reopen');
  } finally {
    reopened?.close();
    store?.close();
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'Unsafe cleanup');
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });

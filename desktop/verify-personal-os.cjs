/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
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
    const emptyGuard = store.createProposal([{ type: 'upsert', title: '空更新保护', date: '2026-09-27', startTime: '10:00', endTime: '11:00' }], null, new Date('2026-09-23T00:00:00Z'));
    assert.throws(() => store.updateProposal(emptyGuard.id, []), /日程草案无效/);
    assert.equal(store.getProposal(emptyGuard.id).status, 'pending');
    assert.deepEqual(store.getProposal(emptyGuard.id).actions, emptyGuard.actions);
    store.rejectProposal(emptyGuard.id);
    const taskAction = { type: 'upsert', title: '任务草案', date: '2026-09-27', startTime: '14:00', endTime: '15:00' };
    const taskProposal = store.createProposal([taskAction], 'task-1', new Date('2026-09-23T00:00:00Z'));
    assert.throws(() => store.updateProposal(taskProposal.id, []), /日程草案无效/);
    assert.throws(() => store.updateProposal(taskProposal.id, [taskAction, { ...taskAction, startTime: '15:00', endTime: '16:00' }]), /任务日程草案须保留一项普通日程/);
    assert.deepEqual(store.getProposal(taskProposal.id).actions, taskProposal.actions);
    store.rejectProposal(taskProposal.id);
    const newTaskProposal = store.createProposal([{ ...taskAction, title: '新任务草案', startTime: '16:00', endTime: '17:00' }], null, new Date('2026-09-23T00:00:00Z'), { title: '新任务草案' });
    assert.throws(() => store.updateProposal(newTaskProposal.id, []), /日程草案无效/);
    assert.deepEqual(store.getProposal(newTaskProposal.id).actions, newTaskProposal.actions);
    store.rejectProposal(newTaskProposal.id);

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
    const copy = await new PersonalOsStore(backupPath).open(oldPath, {});
    assert.equal(copy.readState().events.length, 3);
    assert.equal(copy.listReviews().length, 1);
    copy.close();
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
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });

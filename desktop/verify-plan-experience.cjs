/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { courseOccurrences, effectiveCourses, dailySegments, validateEventWrites, normalizedBlock } = require('./calendar-domain.mjs');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-plan-experience-'));
  const legacyPath = path.join(root, 'legacy.json');
  const dbPath = path.join(root, 'calendar.sqlite');
  const now = new Date('2026-09-28T08:01:33Z');
  const courses = [
    { id: 'synthetic-slot-36', name: '光电子', day: 1, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [6] },
    { id: 'synthetic-slot-37', name: '电介质', day: 1, row: 2, span: 1, time: '10:20–11:55', activeWeeks: [6] },
  ];
  const holiday = { type: 'holiday', title: '国庆假期', date: '2026-10-01', endDate: '2026-10-07', startTime: '', endTime: '' };
  const travel = { type: 'upsert', kind: 'travel', title: '旅游度假', date: '2026-10-01', startTime: '06:00', endDate: '2026-10-05', endTime: '' };
  let store;
  try {
    await fs.writeFile(legacyPath, JSON.stringify({ courses, tasks: [], events: [] }));
    store = await new PersonalOsStore(dbPath).open(legacyPath, {});
    const unchanged = JSON.stringify(store.readState().courses);
    for (const changed of [[], courses.map((course) => ({ ...course, day: 2 })), courses.map((course) => ({ ...course, fixed: false }))]) {
      assert.throws(() => store.savePatch({ courses: changed }), /课程记录保持固定/);
      assert.equal(JSON.stringify(store.readState().courses), unchanged);
    }
    assert.throws(() => store.createProposal([{ ...travel, type: 'delete_course' }], null, now), /不支持/);
    assert.throws(() => store.createProposal([{ ...travel, id: 'course:synthetic-slot-36:6' }], null, now), /课程记录保持固定/);
    const proposal = store.createProposal([holiday, travel], null, now);
    assert.equal(store.readState().annotations.length, 0);
    assert.equal(store.readState().events.length, 0, 'no writes before confirmation');
    assert.throws(() => store.applyProposal(proposal.id, now), /返程时间/);
    assert.equal(store.readState().annotations.length, 0, 'failed batch is atomic');
    const first = store.applyProposal(proposal.id, now, [0]);
    assert.equal(first.remainingActions.length, 1);
    assert.equal(store.getProposal(proposal.id).status, 'pending');
    assert.equal(store.readState().annotations[0].courseRefs.length, 2);
    assert.equal(courseOccurrences(store.readState().courses).length, 2);
    assert.equal(effectiveCourses(courses, store.readState().annotations).length, 0);
    assert.equal(store.readState().events.length, 0);
    assert.equal(JSON.stringify(store.readState().courses), unchanged);
    store.close();
    store = await new PersonalOsStore(dbPath).open(legacyPath, {});
    const actionsBeforeEmptyUpdate = store.getProposal(proposal.id).actions;
    assert.equal(actionsBeforeEmptyUpdate[0].endTime, '', 'incomplete trip survives restart without invented time');
    assert.throws(() => store.updateProposal(proposal.id, []), /日程草案无效/);
    assert.equal(store.getProposal(proposal.id).status, 'pending');
    assert.deepEqual(store.getProposal(proposal.id).actions, actionsBeforeEmptyUpdate, 'failed empty update preserves pending proposal actions');
    store.updateProposal(proposal.id, [{ ...travel, endTime: '05:00' }]);
    const done = store.applyProposal(proposal.id, now);
    assert.equal(done.events[0].startAt, '2026-09-30T22:00:00.000Z');
    assert.equal(done.events[0].endAt, '2026-10-04T21:00:00.000Z');
    assert.equal(dailySegments(done.events, '2026-10-01', 7).length, 5);
    assert.equal(dailySegments(done.events, '2026-10-02', 1)[0].startTime, '00:00');
    assert.equal(store.readState().annotations.length, 1, 'holiday and travel coexist');
    const crossing = store.createProposal([{ ...travel, title: '重叠旅行', date: '2026-10-03', endDate: '2026-10-04', startTime: '18:00', endTime: '07:00' }], null, now);
    assert.throws(() => store.applyProposal(crossing.id, now), /重叠/);
    const annotation = store.readState().annotations[0];
    const lateTrip = { ...done.events[0], endTime: '20:00' };
    store.savePatch({ events: [lateTrip] });
    const unsafeRevoke = store.createProposal([{ ...holiday, type: 'remove_holiday', id: annotation.id }], null, now);
    assert.throws(() => store.applyProposal(unsafeRevoke.id, now), /恢复.*出席安排/);
    assert.equal(store.readState().annotations.length, 1, 'failed revocation preserves the holiday');
    store.savePatch({ events: done.events });
    const extended = store.createProposal([{ ...holiday, id: annotation.id, endDate: '2026-10-08' }], null, now);
    store.applyProposal(extended.id, now);
    assert.equal(store.readState().annotations[0].endDate, '2026-10-08');
    const revoke = store.createProposal([{ ...holiday, type: 'remove_holiday', id: annotation.id }], null, now);
    store.applyProposal(revoke.id, now); // Return is 05:00, before that day's courses.
    assert.equal(store.readState().annotations.length, 0);
    assert.equal(effectiveCourses(courses, []).length, 2);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM annotation_history').get().n, 3);
    assert.equal(JSON.stringify(store.readState().courses), unchanged);
    assert.throws(() => validateEventWrites([{ id: 'manual', ...travel, endTime: '20:00' }], [], courses, [], now), /冲突/);
    assert.throws(() => store.createProposal([{ ...travel, fixed: false }], null, now), /未授权/);
    const expired = store.createProposal([travel], null, new Date('2026-01-01T00:00:00Z'));
    assert(store.listProposals().some((item) => item.id === expired.id), 'expired incomplete drafts remain visible');
    assert.throws(() => store.applyProposal(expired.id, now), /已过期/);
    const original = normalizedBlock({ id: 'old', title: '旧记录', date: '2026-09-29', startTime: '10:00', endTime: '11:00' });
    store.close(); store = null;

    // Reproduce the previous schema's restrictive time CHECK and real foreign keys.
    const oldPath = path.join(root, 'v3.sqlite');
    const db = new DatabaseSync(oldPath);
    db.exec(`CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      INSERT INTO metadata VALUES ('schema_version','3'),('calendar_revision','7');
      CREATE TABLE documents(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT NOT NULL,title TEXT NOT NULL,payload TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1);
      INSERT INTO tasks(id,status,title,payload) VALUES ('t','inbox','任务','{"id":"t","status":"inbox","title":"任务"}');
      CREATE TABLE calendar_blocks(id TEXT PRIMARY KEY,task_id TEXT REFERENCES tasks(id),date TEXT NOT NULL,start_time TEXT NOT NULL,end_time TEXT NOT NULL,start_at TEXT NOT NULL,end_at TEXT NOT NULL,time_zone TEXT NOT NULL,fixed INTEGER NOT NULL,completed INTEGER NOT NULL,payload TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,CHECK(end_time>start_time OR end_time='00:00'));
      CREATE TABLE activity_sessions(id TEXT PRIMARY KEY,task_id TEXT REFERENCES tasks(id),block_id TEXT REFERENCES calendar_blocks(id) ON DELETE SET NULL,status TEXT NOT NULL,started_at TEXT NOT NULL,ended_at TEXT,active_seconds INTEGER NOT NULL DEFAULT 0,source TEXT NOT NULL,created_at TEXT NOT NULL);`);
    db.prepare('INSERT INTO documents VALUES (?,?)').run('courses', JSON.stringify(courses));
    db.prepare('INSERT INTO calendar_blocks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('old', 't', original.date, original.startTime, original.endTime, original.startAt, original.endAt, 'Asia/Shanghai', 0, 0, JSON.stringify(original), 2);
    db.prepare("INSERT INTO activity_sessions VALUES ('s','t','old','completed',?,?,600,'timer',?)").run(original.startAt, original.endAt, original.startAt);
    db.close();
    store = await new PersonalOsStore(oldPath).open(legacyPath, {});
    assert.equal(store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
    assert.equal(store.getRevision(), 7);
    assert.equal(store.listModels().activitySessions[0].blockId, 'old');
    assert.equal(store.db.prepare('PRAGMA foreign_key_check').all().length, 0);
    const backup = new DatabaseSync(`${oldPath}.pre-v4.sqlite`, { readOnly: true });
    assert.equal(backup.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '3');
    backup.close();
    const migratedProposal = store.createProposal([holiday, { ...travel, endTime: '05:00' }], null, now);
    store.applyProposal(migratedProposal.id, now);
    assert.equal(store.readState().events.length, 2, 'migration supports end clock earlier on a later date');
    console.log('PASS: course protection, holiday audit/revocation, partial confirmation, missing return, multi-day overlap, restart and v3 migration');
  } finally {
    store?.close();
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });

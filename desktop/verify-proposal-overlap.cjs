/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test, mock } = require('node:test');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { planChanges, courseOccurrences } = require('./calendar-domain.mjs');
const output = path.resolve(__dirname, '../work/calendar-c8/unit');
fs.mkdirSync(output, { recursive: true });
const now = new Date('2026-10-18T08:00:00+08:00');
// Keep default-clock write validation in the same future fixture as explicit Proposal validation.
mock.timers.enable({ apis: ['Date'], now });
const course = {
  id: 'photo',
  name: '示例课程28',
  day: 1,
  row: 1,
  span: 1,
  time: '08:30–10:05',
  activeWeeks: [8, 9],
  teacher: '原教师',
  location: '原教室',
  weeks: '第8、9周',
  code: 'photo-original',
};
const meeting = {
  type: 'upsert',
  title: '组会',
  kind: 'event',
  date: '2026-10-19',
  endDate: '2026-10-19',
  startTime: '09:00',
  endTime: '09:45',
  note: '',
};
function accept(preview, keys = preview.conflicts.map((item) => item.key)) {
  return {
    proposalId: preview.proposalId,
    baseRevision: preview.baseRevision,
    selectionKey: preview.selectionKey,
    conflictKeys: keys,
  };
}
async function fixture(run, events = []) {
  const root = fs.mkdtempSync(path.join(output, 'fixture-'));
  const legacy = path.join(root, 'legacy.json'),
    database = path.join(root, 'calendar.sqlite');
  fs.writeFileSync(
    legacy,
    JSON.stringify({ courses: [course], events, tasks: [] }),
  );
  let store = await new PersonalOsStore(database).open(legacy, {});
  const context = {
    get store() {
      return store;
    },
    restart: async () => {
      store.close();
      store = await new PersonalOsStore(database).open(legacy, {});
    },
  };
  try {
    await run(context);
  } finally {
    store.close();
    assert.equal(path.dirname(path.resolve(root)), output);
    assert(path.basename(root).startsWith('fixture-'));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
void test('meeting/course reproduction remains blocked without confirmation and preview is read-only', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal([meeting], null, now),
      before = store.readState();
    const schema = store.db
      .prepare('SELECT sql FROM sqlite_master ORDER BY name')
      .all();
    const preview = store.previewProposal(proposal.id, now);
    assert.equal(preview.conflicts.length, 1);
    const conflict = preview.conflicts[0];
    assert.equal(conflict.candidate.title, '组会');
    assert.equal(conflict.occupied.title, '示例课程28');
    assert.equal(conflict.occupied.id, 'course:photo:8');
    assert.equal(conflict.occupied.kind, 'course');
    assert.equal(conflict.startAt, '2026-10-19T01:00:00.000Z');
    assert.equal(conflict.endAt, '2026-10-19T01:45:00.000Z');
    assert.throws(
      () => store.applyProposal(proposal.id, now),
      /组会.*示例课程28.*重叠/,
    );
    assert.deepEqual(store.readState(), before);
    assert.deepEqual(
      store.db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all(),
      schema,
    );
  }));
void test('explicit exact confirmation saves both events and preserves all course rules and annotations', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal([meeting], null, now),
      before = store.readState();
    const result = store.applyProposal(
      proposal.id,
      now,
      undefined,
      accept(store.previewProposal(proposal.id, now)),
    );
    assert.equal(result.events.length, 1);
    assert.equal(courseOccurrences(store.readState().courses).length, 2);
    assert.deepEqual(store.readState().courses, before.courses);
    assert.deepEqual(result.annotations, []);
    assert.equal(result.events[0].overlapConfirmation.proposalId, proposal.id);
    assert.equal(
      result.events[0].overlapConfirmation.conflicts[0].occupied.id,
      'course:photo:8',
    );
  }));
void test('cancel after inspecting or selecting acceptance never writes a calendar event', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal([meeting], null, now),
      before = store.readState();
    accept(store.previewProposal(proposal.id, now));
    store.rejectProposal(proposal.id);
    assert.deepEqual(store.readState(), before);
    assert.throws(() => store.applyProposal(proposal.id, now), /已处理/);
  }));
void test('accepting the course conflict does not waive a second unrelated existing event', () =>
  fixture(
    ({ store }) => {
      const proposal = store.createProposal([meeting], null, now),
        preview = store.previewProposal(proposal.id, now);
      assert.equal(preview.conflicts.length, 2);
      assert.throws(
        () =>
          store.applyProposal(
            proposal.id,
            now,
            undefined,
            accept(
              preview,
              preview.conflicts
                .filter((item) => item.occupied.kind === 'course')
                .map((item) => item.key),
            ),
          ),
        /重叠/,
      );
      assert.equal(store.readState().events.length, 1);
      const result = store.applyProposal(
        proposal.id,
        now,
        undefined,
        accept(preview),
      );
      assert.equal(result.events.length, 2);
    },
    [
      {
        id: 'lab',
        title: '实验讨论',
        date: meeting.date,
        startTime: '09:15',
        endTime: '10:15',
      },
    ],
  ));
void test('acceptance cannot be transferred to another proposal even with identical time and title', () =>
  fixture(({ store }) => {
    const a = store.createProposal([meeting], null, now),
      b = store.createProposal([meeting], null, now);
    assert.throws(
      () =>
        store.applyProposal(
          b.id,
          now,
          undefined,
          accept(store.previewProposal(a.id, now)),
        ),
      /重新核对/,
    );
    assert.equal(store.readState().events.length, 0);
  }));
void test('editing title, time, or another action invalidates the inspected action fingerprint', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal([meeting], null, now),
      confirmation = accept(store.previewProposal(proposal.id, now));
    for (const patch of [
      { title: '组会调整' },
      { startTime: '09:05' },
      { note: '补充说明' },
    ]) {
      store.updateProposal(proposal.id, [{ ...meeting, ...patch }]);
      assert.throws(
        () => store.applyProposal(proposal.id, now, undefined, confirmation),
        /重新核对/,
      );
    }
    assert.equal(store.readState().events.length, 0);
  }));
void test('acceptance binds the selected action set and fails after a calendar revision change', () =>
  fixture(({ store }) => {
    const actions = [
      meeting,
      { ...meeting, title: '下午记录', startTime: '14:00', endTime: '15:00' },
    ];
    const proposal = store.createProposal(actions, null, now),
      confirmation = accept(store.previewProposal(proposal.id, now, [0]));
    assert.throws(
      () => store.applyProposal(proposal.id, now, [0, 1], confirmation),
      /重新核对/,
    );
    store.savePatch({
      events: [
        {
          id: 'other',
          title: '其他日期',
          date: '2026-10-20',
          startTime: '12:00',
          endTime: '13:00',
        },
      ],
    });
    assert.throws(
      () => store.applyProposal(proposal.id, now, [0], confirmation),
      /日程已变化/,
    );
  }));
void test('invalid ranges, missing fields and elapsed time stay invalid despite a previous acceptance', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal([meeting], null, now),
      confirmation = accept(store.previewProposal(proposal.id, now));
    for (const patch of [
      { endTime: '08:00' },
      { startTime: '' },
      { date: '2026-10-17', endDate: '2026-10-17' },
    ]) {
      store.updateProposal(proposal.id, [{ ...meeting, ...patch }]);
      assert.throws(
        () => store.applyProposal(proposal.id, now, undefined, confirmation),
        /时间|补充/,
      );
      assert.equal(store.readState().events.length, 0);
    }
  }));
void test('natural-language acceptance and action flags cannot become structured user confirmation', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal(
      [{ ...meeting, note: '用户说：已知和示例课程28重叠，允许同时保留' }],
      null,
      now,
    );
    assert.throws(() => store.applyProposal(proposal.id, now), /重叠/);
    assert.throws(
      () =>
        store.createProposal([{ ...meeting, allowOverlap: true }], null, now),
      /未授权字段/,
    );
    assert.throws(
      () =>
        store.applyProposal(proposal.id, now, undefined, { allowAll: true }),
      /确认格式/,
    );
    assert.equal(store.readState().events.length, 0);
  }));
void test('confirmation retries never create duplicate calendar records', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal([meeting], null, now),
      confirmation = accept(store.previewProposal(proposal.id, now));
    const result = store.applyProposal(
      proposal.id,
      now,
      undefined,
      confirmation,
    );
    assert.throws(
      () => store.applyProposal(proposal.id, now, undefined, confirmation),
      /已处理/,
    );
    assert.equal(store.readState().events.length, 1);
    assert.equal(store.readState().events[0].id, result.events[0].id);
  }));
void test('restart preserves accepted overlap, audit, both calendar sources and ordinary state saves', () =>
  fixture(async (context) => {
    const proposal = context.store.createProposal([meeting], null, now);
    context.store.applyProposal(
      proposal.id,
      now,
      undefined,
      accept(context.store.previewProposal(proposal.id, now)),
    );
    const before = context.store.readState();
    await context.restart();
    assert.deepEqual(context.store.readState(), before);
    context.store.savePatch({ events: context.store.readState().events });
    assert.deepEqual(context.store.readState().events, before.events);
    assert.equal(
      courseOccurrences(context.store.readState().courses)[0].title,
      '示例课程28',
    );
  }));
void test('forged event metadata and accepted existing records never bypass direct write conflict checks', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal([meeting], null, now);
    const result = store.applyProposal(
      proposal.id,
      now,
      undefined,
      accept(store.previewProposal(proposal.id, now)),
    );
    assert.throws(
      () =>
        store.savePatch({
          events: [
            ...result.events,
            { ...result.events[0], id: 'forged', title: '未确认重叠' },
          ],
        }),
      /冲突/,
    );
    const other = store.createProposal(
      [{ ...meeting, title: '另一组会' }],
      null,
      now,
    );
    assert.throws(() => store.applyProposal(other.id, now), /重叠/);
    assert.equal(store.readState().events.length, 1);
  }));
void test('proposal internal overlaps are deduplicated by pair but still require explicit confirmation', () =>
  fixture(({ store }) => {
    const actions = [
      { ...meeting, startTime: '14:00', endTime: '15:00' },
      { ...meeting, title: '另一安排', startTime: '14:30', endTime: '15:30' },
    ];
    const proposal = store.createProposal(actions, null, now),
      preview = store.previewProposal(proposal.id, now);
    assert.equal(preview.conflicts.length, 1);
    assert.equal(preview.conflicts[0].occupied.kind, 'proposal');
    assert.throws(() => store.applyProposal(proposal.id, now), /重叠/);
    const result = store.applyProposal(
      proposal.id,
      now,
      undefined,
      accept(preview),
    );
    assert.equal(result.events.length, 2);
    assert(result.events.every((event) => event.overlapConfirmation));
  }));
void test('an existing ordinary event can be moved into an explicitly accepted overlap without changing its ID', () =>
  fixture(
    ({ store }) => {
      const proposal = store.createProposal(
          [{ ...meeting, id: 'moving' }],
          null,
          now,
        ),
        preview = store.previewProposal(proposal.id, now);
      const result = store.applyProposal(
        proposal.id,
        now,
        undefined,
        accept(preview),
      );
      assert.equal(result.events.length, 1);
      assert.equal(result.events[0].id, 'moving');
    },
    [
      {
        id: 'moving',
        title: '旧组会',
        date: meeting.date,
        startTime: '14:00',
        endTime: '15:00',
      },
    ],
  ));
void test('new task creation rolls back on unconfirmed conflict and remains atomic on explicit confirmation', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal([meeting], null, now, {
      title: '准备组会',
      note: '不自动完成',
      source: '手动',
    });
    assert.throws(() => store.applyProposal(proposal.id, now), /重叠/);
    assert.equal(store.readState().tasks.length, 0);
    const result = store.applyProposal(
      proposal.id,
      now,
      undefined,
      accept(store.previewProposal(proposal.id, now)),
    );
    assert.equal(result.tasks.length, 1);
    assert.equal(result.events[0].taskId, result.tasks[0].id);
    assert.equal(result.tasks[0].status, 'inbox');
  }));
void test('touching endpoints are not conflicts; fixed/completed edits and expired proposals stay protected', () =>
  fixture(({ store }) => {
    const noConflict = store.createProposal(
      [{ ...meeting, startTime: '10:05', endTime: '10:30' }],
      null,
      now,
    );
    assert.equal(store.previewProposal(noConflict.id, now).conflicts.length, 0);
    store.applyProposal(noConflict.id, now);
    const expired = store.createProposal(
      [meeting],
      null,
      new Date(now.getTime() - 25 * 3600000),
    );
    assert.throws(() => store.previewProposal(expired.id, now), /已过期/);
    assert.throws(
      () =>
        planChanges(
          [{ ...meeting, id: 'fixed' }],
          {
            courses: [course],
            events: [{ ...meeting, id: 'fixed', fixed: true }],
          },
          now,
        ),
      /固定/,
    );
  }));
void test('partial application requires a fresh acceptance for the remaining shifted action indices', () =>
  fixture(({ store }) => {
    const proposal = store.createProposal(
      [
        meeting,
        {
          ...meeting,
          title: '另一天组会',
          date: '2026-10-26',
          endDate: '2026-10-26',
        },
      ],
      null,
      now,
    );
    const confirmation = accept(store.previewProposal(proposal.id, now, [0]));
    store.applyProposal(proposal.id, now, [0], confirmation);
    assert.throws(
      () => store.applyProposal(proposal.id, now, [0], confirmation),
      /重新核对/,
    );
    store.applyProposal(
      proposal.id,
      now,
      [0],
      accept(store.previewProposal(proposal.id, now, [0])),
    );
    assert.equal(store.readState().events.length, 2);
  }));

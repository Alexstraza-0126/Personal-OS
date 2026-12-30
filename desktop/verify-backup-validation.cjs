const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { normalizeTaskDraft } = require('./task-domain.mjs');
const { normalizedBlock } = require('./calendar-domain.mjs');

const { persistSnapshot } = load(path.resolve(__dirname, '../lib/persistence.ts'));
const { validateBackupEntities } = load(path.resolve(__dirname, '../lib/backup-validation.ts'));

function makeBackup(patch = {}) {
  return {
    schema: 'qishi.schedule',
    version: 1,
    events: [],
    courses: [],
    milestones: [],
    picker: [],
    ...patch,
  };
}

const baseEvent = {
  id: 'event-1',
  title: '晚间复习',
  note: '',
  week: 2,
  day: 2,
  row: 1,
  date: '2026-09-08',
  startTime: '08:30',
  endTime: '10:05',
};

const baseTask = {
  id: 'task-1',
  title: '完成实验报告',
  note: '',
  source: '个人任务',
  createdAt: '2026-09-08T08:00:00Z',
  status: 'inbox',
};

const baseMeal = {
  id: 'meal-1',
  date: '2026-09-08',
  meal: '早餐',
  foods: '燕麦牛奶',
  calories: 320,
  protein: 16,
  carbs: 42,
  fat: 8,
};

const baseWorkout = {
  id: 'workout-1',
  title: '下肢力量',
  date: '2026-09-08',
  startTime: '18:00',
  duration: 45,
  exercises: '深蹲',
  completed: false,
  status: 'planned',
};

void test('persistSnapshot rejects prototype-chain keys without writing to storage', async () => {
  const writes = new Map();
  const storage = { setItem: (key, value) => writes.set(key, value) };

  const protoPayload = JSON.parse('{"__proto__":"pwned"}');
  for (const snapshot of [
    { toString: 'pwned' },
    { constructor: 'pwned' },
    { valueOf: 'pwned' },
    { hasOwnProperty: 'pwned' },
    protoPayload,
    { events: [], toString: 'pwned' },
  ]) {
    await assert.rejects(
      persistSnapshot(snapshot, undefined, storage),
      /未知存储字段/,
    );
  }
  assert.equal(writes.size, 0);

  await persistSnapshot(
    { events: [baseEvent], tasks: [baseTask], nutritionGoals: { calories: 2000, protein: 90, carbs: 250, fat: 65 } },
    undefined,
    storage,
  );
  assert.equal(writes.size, 3);
  assert.equal(writes.get('qishi-events'), JSON.stringify([baseEvent]));
  assert.equal(writes.get('qishi-study-tasks'), JSON.stringify([baseTask]));
});

void test('validateBackupEntities never mutates caller input on failure and applies defaults on success', () => {
  const failingEvents = makeBackup({
    events: [
      { id: 'e1', title: '日程一', week: 2, day: 2, row: 1 },
      { id: 'e2', title: '日程二', week: 2, day: 2, row: 99 },
    ],
  });
  const eventsBefore = structuredClone(failingEvents);
  assert.throws(() => validateBackupEntities(failingEvents), /原数据未修改/);
  assert.deepEqual(failingEvents, eventsBefore);
  assert.equal(Object.hasOwn(failingEvents.events[0], 'note'), false);

  const failingTasks = makeBackup({
    tasks: [
      { id: 't1', title: '任务一', status: 'inbox' },
      { id: 't2', title: '任务二', status: 'invalid_status' },
    ],
  });
  const tasksBefore = structuredClone(failingTasks);
  assert.throws(() => validateBackupEntities(failingTasks), /原数据未修改/);
  assert.deepEqual(failingTasks, tasksBefore);
  assert.equal(Object.hasOwn(failingTasks.tasks[0], 'note'), false);
  assert.equal(Object.hasOwn(failingTasks.tasks[0], 'source'), false);

  const failingProfile = makeBackup({
    bodyProfile: { eligible: false },
    health: { version: 2 },
  });
  const profileBefore = structuredClone(failingProfile);
  assert.throws(() => validateBackupEntities(failingProfile), /原数据未修改/);
  assert.deepEqual(failingProfile, profileBefore);
  assert.equal(Object.hasOwn(failingProfile.bodyProfile, 'age'), false);

  const validMinimal = makeBackup({
    events: [{ id: 'e1', title: '日程一', week: 2, day: 2, row: 1 }],
    bodyProfile: { eligible: false },
  });
  validateBackupEntities(validMinimal);
  assert.equal(validMinimal.events[0].note, '');
  assert.equal(validMinimal.bodyProfile.age, '');
});

void test('validateBackupEntities rejects array and object coercion for tasks.status and meals.meal', () => {
  for (const status of [['inbox'], ['done'], { toString: () => 'inbox' }, 123, null]) {
    assert.throws(
      () => validateBackupEntities(makeBackup({ tasks: [{ ...baseTask, status }] })),
      /tasks\[1\]\.status/,
    );
  }
  for (const meal of [['早餐'], ['午餐'], { toString: () => '晚餐' }, 42, null]) {
    assert.throws(
      () => validateBackupEntities(makeBackup({ meals: [{ ...baseMeal, meal }] })),
      /meals\[1\]\.meal/,
    );
  }
  validateBackupEntities(makeBackup({ tasks: [baseTask], meals: [baseMeal] }));
});

void test('tasks.dueAt enforces strict ISO zoned timestamps with 4-digit year 0001..9999', () => {
  const invalidDueAts = [
    '2026-04-01 09:00+08:00',
    '2026-04-01T09:00+08:00',
    '2026-04-01T09:00:00',
    '2026-04-01T09:00:00+25:00',
    '2026-02-29T09:00:00+08:00',
    '0000-01-01T00:00:00+08:00',
    '0000-06-15T12:00:00Z',
    '0001-01-01T00:00:00+08:00',
    '9999-12-31T23:59:59-08:00',
    ['2026-04-01T09:00:00Z'],
  ];
  for (const dueAt of invalidDueAts) {
    assert.throws(
      () => validateBackupEntities(makeBackup({ tasks: [{ ...baseTask, dueAt }] })),
      /tasks\[1\]\.dueAt/,
      `backup should reject dueAt=${JSON.stringify(dueAt)}`,
    );
    assert.throws(
      () => normalizeTaskDraft({ title: '作业', dueAt }),
      /截止日期无效/,
      `normalizeTaskDraft should reject dueAt=${JSON.stringify(dueAt)}`,
    );
  }

  for (const dueAt of [
    '2026-04-01T09:00:00+08:00',
    '2026-04-01T01:00:00.500Z',
    '0001-01-01T00:00:00Z',
    '9999-12-31T23:59:59Z',
    null,
    undefined,
  ]) {
    validateBackupEntities(makeBackup({ tasks: [{ ...baseTask, dueAt }] }));
    const draft = normalizeTaskDraft({ title: '作业', dueAt });
    assert.equal(draft.dueAt === null, dueAt == null);
    if (draft.dueAt !== null) assert.equal(draft.dueAt.length, 24);
  }
});

void test('events reject course: IDs and inconsistent partial date/time fields while preserving valid fixtures', () => {
  assert.throws(
    () => validateBackupEntities(makeBackup({ events: [{ ...baseEvent, id: 'course:fake' }] })),
    /events\[1\]\.id/,
  );
  assert.throws(
    () => validateBackupEntities(makeBackup({ events: [{ ...baseEvent, id: 'course:' }] })),
    /events\[1\]\.id/,
  );
  assert.throws(
    () => validateBackupEntities(makeBackup({ events: [{ ...baseEvent, startTime: '23:00', endTime: undefined }] })),
    /events\[1\]\.起止时间/,
  );
  assert.throws(
    () => validateBackupEntities(makeBackup({ events: [{ ...baseEvent, startTime: undefined, endTime: '10:05' }] })),
    /events\[1\]\.起止时间/,
  );
  assert.throws(
    () => validateBackupEntities(makeBackup({ events: [{ ...baseEvent, date: undefined, endDate: '2026-09-09' }] })),
    /events\[1\]\.endDate/,
  );
  assert.throws(
    () =>
      validateBackupEntities(
        makeBackup({
          events: [{ ...baseEvent, date: '2026-09-08', endDate: '2026-09-08', startTime: '23:00', endTime: '00:00' }],
        }),
      ),
    /events\[1\]\.起止时间/,
  );

  const validEvents = [
    { id: 'slot-only', title: '按节次', week: 2, day: 2, row: 1 },
    { id: 'date-only', title: '仅日期', week: 2, day: 2, row: 1, date: '2026-09-08' },
    { id: 'midnight', title: '跨午夜', week: 2, day: 2, row: 6, date: '2026-09-08', startTime: '23:00', endTime: '00:00' },
    { id: 'multi-day', title: '跨天', week: 2, day: 2, row: 1, date: '2026-09-08', endDate: '2026-09-09', startTime: '23:00', endTime: '08:00' },
  ];
  validateBackupEntities(makeBackup({ events: structuredClone(validEvents) }));
  for (const event of validEvents) {
    assert.ok(normalizedBlock(event).startAt);
  }
});

void test('workouts validate plannedSession and actualDuration even when recordKind is undefined', () => {
  for (const actualDuration of [-1, 361, '30', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => validateBackupEntities(makeBackup({ workouts: [{ ...baseWorkout, actualDuration }] })),
      /workouts\[1\]\.actualDuration/,
    );
  }
  for (const plannedSession of [null, { broken: true }, { ...baseWorkout }]) {
    assert.throws(
      () => validateBackupEntities(makeBackup({ workouts: [{ ...baseWorkout, plannedSession }] })),
      /workouts\[1\]\.原计划/,
    );
  }
  assert.throws(
    () =>
      validateBackupEntities(
        makeBackup({
          workouts: [
            {
              ...baseWorkout,
              recordKind: 'actual',
              status: ['completed'],
              completed: true,
              actualDuration: 40,
            },
          ],
        }),
      ),
    /workouts\[1\]\.recordKind/,
  );
  assert.throws(
    () =>
      validateBackupEntities(
        makeBackup({
          workouts: [
            {
              ...baseWorkout,
              recordKind: 'actual',
              status: 'completed',
              completed: true,
              actualDuration: 40,
              plannedSession: { ...baseWorkout, status: ['planned'] },
            },
          ],
        }),
      ),
    /workouts\[1\]\.原计划/,
  );

  validateBackupEntities(
    makeBackup({
      workouts: [
        baseWorkout,
        { ...baseWorkout, id: 'workout-2', status: 'skipped', actualDuration: 0 },
        { ...baseWorkout, id: 'workout-3', status: 'completed', completed: true, actualDuration: 40 },
        {
          ...baseWorkout,
          id: 'workout-4',
          recordKind: 'actual',
          status: 'completed',
          completed: true,
          actualDuration: 45,
          plannedSession: { ...baseWorkout, id: 'workout-4' },
        },
      ],
    }),
  );
});

void test('nutritionGoals require strictly positive numbers while 0-kcal meals remain valid', () => {
  const validGoals = { calories: 2000, protein: 90, carbs: 250, fat: 65 };
  assert.throws(
    () => validateBackupEntities(makeBackup({ nutritionGoals: { calories: 0, protein: 0, carbs: 0, fat: 0 } })),
    /nutritionGoals\.calories/,
  );
  for (const field of ['calories', 'protein', 'carbs', 'fat']) {
    for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, '100']) {
      assert.throws(
        () => validateBackupEntities(makeBackup({ nutritionGoals: { ...validGoals, [field]: bad } })),
        new RegExp(`nutritionGoals\\.${field}`),
      );
    }
  }

  validateBackupEntities(
    makeBackup({
      nutritionGoals: validGoals,
      meals: [
        {
          id: 'zero-kcal-meal',
          date: '2026-09-08',
          meal: '加餐',
          foods: '黑咖啡',
          calories: 0,
          protein: 0,
          carbs: 0,
          fat: 0,
        },
      ],
    }),
  );
});

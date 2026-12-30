const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { assertAgendaBasis, createAgendaOwner } = require('../application/workflows/main/agenda-owner.cjs');

const dir = path.resolve(__dirname, '../work/agenda-tests');
const task = { id: 'fixture-task', title: '测试作业', note: '', source: '课程作业', dueAt: null, status: 'in_progress' };
const event = { id: 'fixture-event', taskId: task.id, title: '测试日程', date: '2090-12-03', startTime: '11:30', endTime: '12:30' };
async function fixture(run) {
  await fs.mkdir(dir, { recursive: true });
  const root = await fs.mkdtemp(path.join(dir, 'profile-'));
  const store = await new PersonalOsStore(path.join(root, 'personal.sqlite')).open(path.join(root, 'missing.json'), { courses: [] });
  const generation = randomUUID();
  const owner = createAgendaOwner(generation);
  const command = (scope, patch, extra) => ({
    scope, patch, id: randomUUID(), generation, issuedAt: Date.now(),
    baseWellness: require('../application/workflows/main/agenda-owner.cjs').wellnessBasis(store.readState()), expectedCalendarRevision: store.getRevision(), baseTasks: store.readState().tasks, baseReviews: store.readState().reviews ?? [],
    ...extra,
  });
  const execute = args => owner.execute(store, args, patch => patch);
  try { await run({ root, store, owner, command, execute }); }
  finally { store.close(); }
}

void test('Tasks rejects old authority, mixed writes, expired replay and parallel stale task facts', () => fixture(({ store, owner, command, execute }) => {
  assert.throws(() => owner.assertLegacy({ chatHistory: [], tasks: [task] }), /OWNER_CHANGED/);
  assert.throws(() => owner.assertLegacy({ chatHistory: [] }), /OWNER_CHANGED/);
  assert.throws(() => execute(command('tasks', { tasks: [task] }, { generation: 'old' })), /OWNER_CHANGED/);
  assert.throws(() => execute(command('tasks', { tasks: [task], workouts: [] })), /FORBIDDEN/);
  assert.throws(() => execute(command('tasks', { tasks: [task] }, { issuedAt: Date.now() - 600001 })), /COMMAND_EXPIRED/);
  assert.deepEqual(store.readState().tasks, []);
  const original = command('tasks', { tasks: [task] });
  const interleaved = command('tasks', { tasks: [{ ...task, title: '其他窗口' }] });
  const committed = execute(original);
  assert.equal(committed.state.tasks[0].title, task.title);
  assert.deepEqual(execute(original), { state: null, result: committed.result });
  assert.throws(() => execute({ ...original, patch: interleaved.patch }), /COMMAND_ID_REUSED/);
  assert.throws(() => execute(interleaved), /VERSION_CONFLICT/);
  assert.equal(store.readState().tasks[0].dueAt, null);
}));

void test('Calendar and Tasks keep linked save, mid-transaction rollback and deletion atomic', () => fixture(({ store, command, execute }) => {
  const create = command('calendar', { events: [event], tasks: [{ ...task, scheduledEventId: event.id }] });
  store.db.exec("CREATE TRIGGER fail_agenda BEFORE INSERT ON calendar_blocks BEGIN SELECT RAISE(ABORT, 'synthetic constraint'); END");
  const before = store.readState();
  assert.throws(() => execute(create), /synthetic constraint/);
  assert.deepEqual(store.readState(), before);
  store.db.exec('DROP TRIGGER fail_agenda');
  assert.deepEqual(execute(create).state.events.map(item => item.taskId), [task.id]);
  const revision = store.getRevision();
  const completed = { ...store.readState().tasks[0], status: 'done', completedAt: '2090-12-01T00:00:00Z' };
  const next = execute(command('tasks', { tasks: [completed] })).state;
  assert.equal(next.events[0].completed, undefined);
  assert.equal(next.tasks[0].completedAt, completed.completedAt);
  assert.equal(next.calendarRevision, revision);
  const removed = execute(command('tasks', { tasks: [] })).state;
  assert.equal(removed.events[0].id, event.id);
  assert.equal(removed.events[0].taskId, undefined);
  assert.equal(store.db.prepare('SELECT task_id FROM calendar_blocks').get().task_id, null);
  assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(), []);
  const reverseOwner = createAgendaOwner(randomUUID());
  assert.throws(() => reverseOwner.execute(store, create, patch => patch), /OWNER_CHANGED/);
}));

void test('Calendar historical serialization and legacy review transactions round-trip through identical schema', () => fixture(async ({ root, store, command, execute }) => {
  const beforeSchema = store.db.prepare('SELECT name,sql FROM sqlite_schema ORDER BY name').all();
  const review = { id: 'fixture-review', date: event.date, courseId: 'course', courseName: '课程', summary: '记录', createdAt: '2090-12-01T00:00:00Z' };
  const initial = execute(command('review', { tasks: [task], reviews: [review] })).state;
  const coreDraft = command('review', { reviews: [{ ...review, summary: '过期草稿' }] });
  store.close();
  const legacy = await new PersonalOsStore(path.join(root, 'personal.sqlite')).open(path.join(root, 'missing.json'), {});
  try {
    assert.deepEqual(legacy.readState(), initial);
    legacy.savePatch({ tasks: [{ ...task, title: '旧版回写' }], reviews: [{ ...review, summary: '旧版回写' }] });
    assert.deepEqual(legacy.db.prepare('SELECT name,sql FROM sqlite_schema ORDER BY name').all(), beforeSchema);
  } finally { legacy.close(); }
  await store.open(path.join(root, 'missing.json'), {});
  assert.throws(() => execute(coreDraft), /VERSION_CONFLICT/);
  assert.equal(store.readState().reviews[0].summary, '旧版回写');
}));

void test('Calendar training schedule and Wellness documents commit or roll back together', () => fixture(({ store, command, execute }) => {
  const workout = { id: 'fixture-training', date: event.date, startTime: event.startTime, duration: 30, title: '训练', scheduleEventId: event.id };
  const scheduled = { ...event, title: '健身 · 训练', taskId: undefined };
  const patch = { events: [scheduled], workouts: [workout], health: { version: 1, advice: [] } };
  const request = command('training', patch);
  const before = store.readState();
  store.db.exec("CREATE TRIGGER fail_health BEFORE UPDATE ON documents WHEN NEW.key='health' BEGIN SELECT RAISE(ABORT, 'synthetic write interruption'); END");
  assert.throws(() => execute(request), /synthetic write interruption/);
  assert.deepEqual(store.readState(), before);
  store.db.exec('DROP TRIGGER fail_health');
  const result = execute(request).state;
  assert.equal(result.events[0].id, result.workouts[0].scheduleEventId);
  assert.deepEqual(result.health, patch.health);
  const moved = { ...scheduled, startTime: '13:00', endTime: '13:30' };
  store.db.exec("CREATE TRIGGER fail_relink BEFORE UPDATE ON documents WHEN NEW.key='workouts' BEGIN SELECT RAISE(ABORT,'relink failure'); END");
  assert.throws(() => execute(command('calendar', {events:[moved]})), /relink failure/);
  assert.deepEqual(store.readState(), result);
  store.db.exec('DROP TRIGGER fail_relink');
  assert.equal(execute(command('calendar',{events:[moved]})).state.workouts[0].startTime,'13:00');
  assert.equal(execute(command('calendar',{events:[]})).state.workouts[0].scheduleEventId,undefined);
}));

void test('health owners reject mixed snapshots and concurrent document edits without replaying a lost response', () => fixture(({ store, command, execute, owner }) => {
  for (const key of ['workouts', 'health', 'meals', 'nutritionGoals', 'bodyProfile']) {
    assert.throws(() => owner.assertLegacy({ chatHistory: [], [key]: [] }), /OWNER_CHANGED/);
  }
  assert.throws(() => execute(command('nutrition', { meals: [], workouts: [] })), /FORBIDDEN/);
  const meal = { id: 'm7-meal', date: '2090-12-03', meal: '午餐', foods: '合成餐', calories: 400, protein: 20, carbs: 40, fat: 10 };
  const add = command('nutrition', { meals: [meal] });
  const stale = command('nutrition', { meals: [] });
  const accepted = execute(add);
  assert.deepEqual(execute(add).result, accepted.result);
  assert.equal(store.readState().meals.length, 1);
  assert.throws(() => execute(stale), /VERSION_CONFLICT/);
  assert.throws(() => execute({ ...add, generation: 'old-profile' }), /OWNER_CHANGED/);
  const oldPlan = command('training', { events: [], workouts: [], health: { version: 1 } });
  execute(command('fitness', { health: { version: 1, advice: [] } }));
  assert.throws(() => execute(oldPlan), /VERSION_CONFLICT/);
}));

void test('chat ownership checks the stored transcript, generation, and bounded clock skew', () => fixture(({ store, owner, command, execute }) => {
  const { chatBasis } = require('../application/workflows/main/agenda-owner.cjs');
  const baseChat = chatBasis(store.readState());
  const patch = { chatHistory: [{role: 'user', text: '合成对话'}] };
  const now = Date.now();
  const request = command('assistant', patch, {baseChat, issuedAt: now + 200});
  assert.throws(() => execute({...request, issuedAt:now+10000}), /COMMAND_EXPIRED/);
  assert.throws(() => execute({...request, issuedAt:now-600001}), /COMMAND_EXPIRED/);
  assert.throws(() => execute({...request, generation:'closed'}), /OWNER_CHANGED/);
  const committed = execute(request).result;
  assert.equal(committed.baseChat, chatBasis(store.readState()));
  assert.deepEqual(execute(request).result, committed);
  assert.throws(() => execute({...request, id:randomUUID()}), /VERSION_CONFLICT/);
  assert.throws(() => owner.assertLegacy({...patch, events:[]}), /OWNER_CHANGED/);
}));

void test('Nutrition checks exact clock boundaries before commit and replay', t => fixture(({ command, execute, store }) => {
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const request = command('nutrition', { meals: [{ id: 'clock-meal', date: '2090-12-03', meal: '午餐', calories: 400, protein: 20, carbs: 40, fat: 10, foods: '合成午餐' }] }, { issuedAt: now + 1000 });
  assert.throws(() => execute({ ...request, issuedAt: now + 1001 }), /COMMAND_EXPIRED/);
  assert.throws(() => execute({ ...request, issuedAt: now - 600000 }), /COMMAND_EXPIRED/);
  const first = execute(request).result;
  clock.mock.mockImplementation(() => request.issuedAt + 599999);
  assert.deepEqual(execute(request).result, first);
  clock.mock.mockImplementation(() => request.issuedAt + 600000);
  assert.throws(() => execute(request), /COMMAND_EXPIRED/);
  assert.deepEqual(store.readState().meals, request.patch.meals);
}));

void test('Tasks and reviews reject malformed base records with VERSION_CONFLICT instead of throwing TypeError', () => fixture(({ store, owner, command, execute }) => {
  const review = { id: 'fixture-review', date: event.date, courseId: 'course', courseName: '课程', summary: '记录', createdAt: '2090-12-01T00:00:00Z' };
  const seeded = execute(command('review', { tasks: [task], reviews: [review] })).state;
  const sparse = [];
  sparse.length = 1;
  const dateWithId = Object.assign(new Date('2090-12-01T00:00:00Z'), { id: task.id });
  const arrayWithId = Object.assign([], { id: task.id });
  const toJsonUndefined = { id: task.id, toJSON: () => undefined };
  const throwingId = Object.defineProperty({}, 'id', { enumerable: true, get() { throw new Error('getter-boom'); } });
  const inheritedId = Object.create({ id: task.id });
  const malformedBases = [
    [undefined],
    [null],
    [{ id: 123 }],
    [{}],
    [() => {}],
    [toJsonUndefined],
    sparse,
    [dateWithId],
    [arrayWithId],
    [inheritedId],
    'not-an-array',
    null,
  ];
  for (const baseTasks of malformedBases) {
    assert.throws(
      () => execute(command('tasks', { tasks: [{ ...task, title: '被拦截' }] }, { baseTasks })),
      { name: 'Error', message: /VERSION_CONFLICT/ },
    );
  }
  assert.throws(
    () => execute(command('tasks', { tasks: [{ ...task, title: '被拦截' }] }, { baseTasks: [throwingId] })),
    { name: 'Error', message: /INVALID_INPUT/ },
  );
  assert.throws(
    () => assertAgendaBasis(store, { expectedCalendarRevision: store.getRevision(), baseTasks: [throwingId] }, ['tasks']),
    { name: 'Error', message: /VERSION_CONFLICT/ },
  );
  for (const baseReviews of [[undefined], [null], [{ id: 123 }], [toJsonUndefined], sparse]) {
    assert.throws(
      () => execute(command('review', { reviews: [{ ...review, summary: '被拦截' }] }, { baseReviews })),
      { name: 'Error', message: /VERSION_CONFLICT/ },
    );
  }
  const circular = { id: task.id };
  circular.self = circular;
  assert.throws(
    () => assertAgendaBasis(store, { expectedCalendarRevision: store.getRevision(), baseTasks: [circular] }, ['tasks']),
    { name: 'Error', message: /VERSION_CONFLICT/ },
  );
  assert.throws(
    () => assertAgendaBasis(store, { expectedCalendarRevision: store.getRevision(), baseTasks: [{ id: task.id, big: 1n }] }, ['tasks']),
    { name: 'Error', message: /VERSION_CONFLICT/ },
  );
  assert.throws(
    () => execute(command('tasks', { tasks: [task] }, { baseTasks: [circular] })),
    { name: 'Error', message: /INVALID_INPUT/ },
  );
  assert.throws(
    () => assertAgendaBasis(store, null, ['tasks']),
    { name: 'Error', message: /VERSION_CONFLICT/ },
  );
  assert.throws(
    () => assertAgendaBasis(store, { expectedCalendarRevision: store.getRevision(), baseWellness: null }, ['meals']),
    { name: 'Error', message: /VERSION_CONFLICT/ },
  );
  assert.throws(
    () => assertAgendaBasis(store, { expectedCalendarRevision: store.getRevision() }, 'tasks'),
    { name: 'Error', message: /INVALID_INPUT/ },
  );
  const corruptStore = { readState: () => ({ calendarRevision: 0, tasks: [null], reviews: undefined }) };
  assert.throws(
    () => assertAgendaBasis(corruptStore, { expectedCalendarRevision: 0, baseTasks: [null] }, ['tasks']),
    { name: 'Error', message: /VERSION_CONFLICT/ },
  );
  assert.throws(
    () => assertAgendaBasis({ readState: () => ({ calendarRevision: 0, tasks: undefined }) }, { expectedCalendarRevision: 0, baseTasks: [] }, ['tasks']),
    { name: 'Error', message: /VERSION_CONFLICT/ },
  );
  assert.throws(
    () => owner.execute(store, null, patch => patch),
    { name: 'Error', message: /OWNER_CHANGED/ },
  );
  assert.throws(
    () => owner.execute(store, command('tasks', { tasks: [task] }), () => null),
    { name: 'Error', message: /INVALID_INPUT/ },
  );
  const { chatBasis, wellnessBasis } = require('../application/workflows/main/agenda-owner.cjs');
  assert.equal(chatBasis(null), chatBasis({}));
  assert.deepEqual(wellnessBasis(null), wellnessBasis({}));
  assert.deepEqual(store.readState(), seeded);

  const task2 = { ...task, id: 'fixture-task-2', title: '第二项任务' };
  const twoTasks = execute(command('tasks', { tasks: [task, task2] })).state;
  assert.throws(
    () => execute(command('tasks', { tasks: [task] }, { baseTasks: [task, task] })),
    { name: 'Error', message: /VERSION_CONFLICT/ },
  );
  const reordered = execute(command('tasks', { tasks: [{ ...task, title: '重排后保存' }, task2] }, { baseTasks: [twoTasks.tasks[1], twoTasks.tasks[0]] })).state;
  assert.equal(reordered.tasks[0].title, '重排后保存');
}));

void test('Cross-realm plain objects from vm contexts succeed while cross-realm non-plain objects are rejected', () => fixture(({ store, owner, command, execute }) => {
  const seeded = execute(command('tasks', { tasks: [task] })).state;
  const crossRealmSanitize = vm.runInNewContext('(p) => ({ ...p })');
  const viaCrossRealmSanitize = owner.execute(
    store,
    command('tasks', { tasks: [{ ...task, title: '跨上下文 sanitize 更新' }] }),
    crossRealmSanitize,
  ).state;
  assert.equal(viaCrossRealmSanitize.tasks[0].title, '跨上下文 sanitize 更新');

  const crossRealmRequest = vm.runInNewContext(
    `(${JSON.stringify(command('tasks', { tasks: [{ ...task, title: '跨上下文更新' }] }))})`,
  );
  const updated = execute(crossRealmRequest).state;
  assert.equal(updated.tasks[0].title, '跨上下文更新');

  const meal = { id: 'cross-realm-meal', date: '2090-12-03', meal: '午餐', foods: '合成餐', calories: 420, protein: 22, carbs: 45, fat: 12 };
  const crossRealmNutrition = vm.runInNewContext(
    `(${JSON.stringify(command('nutrition', { meals: [meal] }))})`,
  );
  assert.equal(execute(crossRealmNutrition).state.meals[0].id, meal.id);

  const nullProtoTask = Object.assign(Object.create(null), updated.tasks[0]);
  const afterNullProto = execute(
    command('tasks', { tasks: [{ ...updated.tasks[0], title: '无原型基线更新' }] }, { baseTasks: [nullProtoTask] }),
  ).state;
  assert.equal(afterNullProto.tasks[0].title, '无原型基线更新');

  const crossRealmNonPlain = vm.runInNewContext(`
    class CrossRealmTask { constructor(id) { this.id = id; } }
    [
      Object.assign(new Date('2090-12-01T00:00:00Z'), { id: ${JSON.stringify(task.id)} }),
      Object.assign(new Map(), { id: ${JSON.stringify(task.id)} }),
      Object.assign([], { id: ${JSON.stringify(task.id)} }),
      new CrossRealmTask(${JSON.stringify(task.id)}),
      Object.create({ id: ${JSON.stringify(task.id)} }),
    ]
  `);
  for (const invalidRecord of crossRealmNonPlain) {
    assert.throws(
      () => execute(command('tasks', { tasks: [{ ...task, title: '跨上下文非法记录' }] }, { baseTasks: [invalidRecord] })),
      { name: 'Error', message: /VERSION_CONFLICT/ },
    );
  }
  const crossRealmBadRequest = vm.runInNewContext('new Date()');
  assert.throws(() => execute(crossRealmBadRequest), { name: 'Error', message: /OWNER_CHANGED/ });
  const crossRealmBadPatch = vm.runInNewContext('new Map()');
  assert.throws(() => execute(command('tasks', crossRealmBadPatch)), { name: 'Error', message: /FORBIDDEN/ });
  assert.equal(store.readState().tasks[0].title, '无原型基线更新');
  assert.equal(seeded.tasks[0].id, task.id);
}));


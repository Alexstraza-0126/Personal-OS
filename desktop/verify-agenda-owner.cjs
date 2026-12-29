const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { createAgendaOwner } = require('../application/workflows/main/agenda-owner.cjs');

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

void test('Nutrition rejects zero or negative nutritionGoals while allowing zero-calorie meals', () => fixture(({ command, execute, store }) => {
  const validGoals = { calories: 2000, protein: 90, carbs: 250, fat: 65 };
  assert.deepEqual(execute(command('nutrition', { nutritionGoals: validGoals })).state.nutritionGoals, validGoals);
  for (const invalidGoals of [
    { calories: 0, protein: 0, carbs: 0, fat: 0 },
    { calories: 2000, protein: 0, carbs: 250, fat: 65 },
    { calories: 2000, protein: 90, carbs: 0, fat: 65 },
    { calories: 2000, protein: 90, carbs: 250, fat: 0 },
    { calories: -100, protein: 90, carbs: 250, fat: 65 },
    { calories: Number.NaN, protein: 90, carbs: 250, fat: 65 },
    { calories: Number.POSITIVE_INFINITY, protein: 90, carbs: 250, fat: 65 },
  ]) {
    assert.throws(() => execute(command('nutrition', { nutritionGoals: invalidGoals })), /营养目标无效/);
  }
  assert.deepEqual(store.readState().nutritionGoals, validGoals);
  const water = { id: 'zero-cal-drink', date: '2090-12-03', meal: '加餐', foods: '黑咖啡', calories: 0, protein: 0, carbs: 0, fat: 0 };
  assert.deepEqual(execute(command('nutrition', { meals: [water] })).state.meals, [water]);
}));


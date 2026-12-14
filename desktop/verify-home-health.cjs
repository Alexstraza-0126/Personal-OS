const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const cache = new Map();
function load(name, filename = path.resolve(__dirname, '../lib', `${name}.ts`)) {
  if (cache.has(filename)) return cache.get(filename);
  const scope = { exports: {}, structuredClone, Date, Intl, console, require: specifier => {
    if (!specifier.startsWith('.')) return require(specifier);
    const target = path.resolve(path.dirname(filename), specifier);
    return specifier.endsWith('.mjs') ? require(target) : load(specifier, `${target}.ts`);
  } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, scope);
  cache.set(filename, scope.exports); return scope.exports;
}
async function verify() {
  const d = load('important-dates'), h = load('health'), r = load('workout-records');
  const now = new Date('2026-10-31T12:00:00+08:00');
  const tasks = [{ id: 't', title: '高优先级任务', priority: 'high', status: 'ready', dueAt: '2026-11-01T12:00:00+08:00' },
    { id: 'normal', title: '普通任务', priority: 'normal', status: 'ready', dueAt: '2026-10-31T16:00:00+08:00' },
    { id: 'old', title: '考试已逾期', status: 'ready', dueAt: '2026-10-31T11:00:00+08:00' },
    { id: 'done', title: '考试已完成', status: 'done', dueAt: '2026-11-01T16:00:00+08:00' }];
  const events = [{ id: 'duplicate', title: '截止复习', taskId: 't', date: '2026-11-01' },
    { id: 'exam', title: '物理考试', date: '2026-11-02', startTime: '09:00' },
    { id: 'class', title: '普通课程', date: '2026-11-01' },
    { id: 'marked', title: '阶段评审', important: true, date: '2026-11-03' }];
  const dates = [{ id: 'm', title: '重要日期', date: '2026-10-31', note: '', annual: false }, { id: 'past', title: '已过去', date: '2026-10-30', note: '', annual: false }];
  const originals = JSON.stringify({ tasks, events, dates });
  const items = d.importantDates(tasks, events, dates, now);
  assert.equal(items.length, 4); assert.equal(items[0].days, 0); assert.equal(items[1].days, 1);
  assert.equal(items[2].id, 'exam'); assert.equal(items[3].id, 'marked');
  assert.equal(d.countdownLabel(0), '今天'); assert.equal(d.countdownLabel(1), '明天');
  assert.equal(d.calendarDays('2026-11-01', '2026-10-31'), 1);
  assert.equal(d.calendarDays('2026-03-09', '2026-03-08'), 1, 'date arithmetic independent of DST');
  assert.equal(d.occurrence({ ...dates[0], date: '2024-02-29', annual: true }, '2026-02-01'), '2026-02-28');
  assert.equal(d.importantDates([{ ...tasks[0], dueAt: '2026-10-31T16:30:00Z' }], [], [], now)[0].date, '2026-11-01');
  assert.equal(d.importantDates([tasks[0], tasks[0]], [], [], now).length, 1);
  assert.equal(d.importantDates([{ ...tasks[0], scheduledEventId: 'legacy-link' }], [{ id: 'legacy-link', title: '考试', date: '2026-11-01' }], [], now).length, 1, 'legacy task-to-calendar links also dedupe');
  assert.equal(d.importantDates([], [], Array.from({ length: 8 }, (_, i) => ({ ...dates[0], id: String(i) })), now).length, 5);
  assert.equal(d.importantDates([], [], [], now).length, 0);
  assert.equal(JSON.stringify({ tasks, events, dates }), originals);
  const plan = { id: 'w', title: '腿部计划', date: '2026-10-30', startTime: '18:00', duration: 45, exercises: '深蹲', completed: false, status: 'planned', scheduleEventId: 'event-plan' };
  const recorded = { ...plan, date: '2026-10-29', actualDuration: 40, status: 'completed', completed: true, workoutType: '力量训练', fatigue: 4 };
  let workouts = r.saveWorkoutRecord([plan], recorded, now);
  assert.equal(workouts.length, 1); assert.equal(workouts[0].plannedSession.date, plan.date);
  assert.equal(workouts[0].createdAt, now.toISOString()); assert.equal(workouts[0].date, '2026-10-29');
  workouts = r.saveWorkoutRecord(workouts, { ...workouts[0], actualDuration: 50 }, new Date(now.getTime() + 60000));
  assert.equal(workouts.length, 1); assert.equal(workouts[0].createdAt, now.toISOString());
  assert.equal(r.workoutHistory(workouts, '2026-10-31').minutes, 50);
  assert.equal(h.reconcileWorkouts(workouts, [{ id: 'event-plan', date: '2026-11-09', title: '改期', startTime: '09:00', endTime: '10:00', completed: false }])[0].date, '2026-10-29');
  assert.equal(h.reconcileWorkouts(workouts, [])[0].scheduleEventId, undefined, 'deleted calendar detaches actual record');
  assert.equal(h.reconcileWorkouts([plan], [{ id: 'event-plan', date: plan.date, title: plan.title, startTime: '18:00', endTime: '18:45', completed: true }])[0].status, 'planned', 'calendar completion never fabricates actual training');
  assert.equal(r.saveWorkoutRecord([{ ...plan, createdAt: '2026-01-01T00:00:00Z' }], recorded, now)[0].createdAt, now.toISOString(), 'actual creation differs from plan creation');
  assert.equal(r.deleteWorkoutRecord(workouts, 'w')[0].date, plan.date);
  assert.throws(() => r.saveWorkoutRecord([], { ...recorded, date: '2026-11-01' }, now));
  assert.throws(() => r.saveWorkoutRecord([], { ...recorded, actualDuration: -1 }, now));
  assert.throws(() => r.saveWorkoutRecord([], { ...recorded, distanceKm: Infinity }, now));
  const cardio = { ...recorded, id: 'cardio', scheduleEventId: undefined, workoutType: '有氧', distanceKm: 5, actualDuration: 30 };
  workouts = r.saveWorkoutRecord(workouts, cardio, now);
  assert.equal(workouts[1].plannedSession, undefined); assert.equal(r.workoutHistory(workouts, '2026-10-31').count, 2);
  const base = { calories: 2000, protein: 90, carbs: 250, fat: 65 };
  const meal = { ...base, id: 'meal', date: '2026-10-29' };
  const profile = { age: '21', height: '170', weight: '65', sex: 'male', activity: '1.2', goal: 'maintain', eligible: true };
  const summary = h.dailyHealth(meal.date, base, [meal, meal], workouts, h.defaultHealth, profile, now);
  assert.equal(summary.mealCount, 1); assert.equal(summary.consumed.calories, 2000); assert.equal(summary.completed, 2);
  assert.equal(summary.nutrition.targets.calories, 2000);
  assert.equal(h.dailyHealth('2026-10-28', base, [], workouts, h.defaultHealth, profile, now).mealCount, 0);
  assert.match(r.nutritionTrainingContext(workouts, now), /2次，共80分钟/);
  const validator = load('backup-validation');
  const backup = { schema: 'qishi.schedule', events: [], courses: [], milestones: [], picker: [], workouts };
  validator.validateBackupEntities(backup);
  assert.throws(() => validator.validateBackupEntities({ ...backup, workouts: [{ ...workouts[0], actualDuration: undefined }] }));
  assert.throws(() => validator.validateBackupEntities({ ...backup, workouts: [{ ...workouts[0], plannedSession: workouts[1] }] }));
  console.log('PASS: countdown date/priority/dedup/source rules; actual/history/edit/delete/plan separation; shared nutrition and unchanged goals');
  fs.mkdirSync(path.resolve(__dirname, "../work/home-health"), { recursive: true });
  const root = fs.mkdtempSync(path.resolve(__dirname, '../work/home-health/store-'));
  const file = path.join(root, 'test.sqlite');
  let store = new PersonalOsStore(file);
  try {
    await store.open(path.join(root, 'legacy.json'), { courses: [], events: [], tasks: [] });
    store.savePatch({ workouts, meals: [meal], milestones: dates });
    const before = JSON.stringify(store.readState());
    store.db.exec("CREATE TRIGGER reject_test_workouts BEFORE UPDATE ON documents WHEN NEW.key='workouts' BEGIN SELECT RAISE(ABORT,'test disk failure'); END;");
    assert.throws(() => store.savePatch({ workouts: [], meals: [] }), /test disk failure/);
    assert.equal(JSON.stringify(store.readState()), before, 'whole transaction rolls back');
    store.db.exec('DROP TRIGGER reject_test_workouts'); store.close();
    store = new PersonalOsStore(file); await store.open(path.join(root, 'legacy.json'), {});
    assert.equal(store.readState().workouts.length, 2); assert.equal(store.readState().milestones.length, 2);
    assert.equal(store.readState().workouts[0].plannedSession.date, plan.date);
    assert.equal(store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
    console.log('PASS: isolated SQLite restart, optional fields, schema unchanged, transactional rollback');
  } finally { store.close(); }
}
void verify().catch(error => { console.error(error); process.exitCode = 1; });

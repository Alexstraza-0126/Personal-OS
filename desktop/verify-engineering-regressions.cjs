const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');
const cache = new Map();
function load(name) {
  const file = path.resolve(__dirname, '../lib', name + '.ts');
  if (cache.has(file)) return cache.get(file);
  const scope = { exports: {}, structuredClone, Date, Error, console, require: specifier => {
    if (!specifier.startsWith('.')) return require(specifier);
    const target = path.resolve(path.dirname(file), specifier);
    return specifier.endsWith('.mjs') ? require(target) : load(target);
  } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, scope);
  cache.set(file, scope.exports); return scope.exports;
}

(async () => {
  const safety = load('schedule-safety'), calendar = load('ai-schedule');
  for (const row of [-100, 0, 7, 100, NaN, Infinity]) assert.match(safety.slotRange(row, NaN), /^\d\d:\d\d–\d\d:\d\d$/);
  assert.equal(safety.slotRange(5, 2), '19:30–21:55');
  assert.equal(safety.nearestSlot('23:10'), 6);
  assert.equal(safety.nearestSlot('08:00'), 1);
  assert.equal(safety.endMinutes(23 * 60, '00:00'), 1440);
  assert.equal(safety.endMinutes(23 * 60, undefined), 1440);
  assert.equal(safety.remainingSeconds(1500000, 600000), 900, 'a delayed callback catches up ten minutes in one refresh');
  assert.equal(safety.remainingSeconds(1500000, 2000000), 0);
  const old = { id: 'event', title: '复习', note: '', completed: true, week: 2, day: 2, row: 1, date: '2026-09-08', startTime: '08:30', endTime: '10:05' };
  assert.equal(safety.resetCompletionOnReschedule(old, { ...old, title: 'renamed' }).completed, true);
  assert.equal(safety.resetCompletionOnReschedule(old, { ...old, date: '2026-09-09', day: 3 }).completed, false);
  assert.equal(safety.resetCompletionOnReschedule({ ...old, date: undefined }, old).completed, true);
  for (const zone of ['Asia/Shanghai', 'America/Los_Angeles', 'Europe/Berlin']) {
    const previous = process.env.TZ;
    try {
      process.env.TZ = zone;
      const day = calendar.shanghaiClock(new Date('2026-09-08T16:01:00Z')).date;
      assert.equal(day, '2026-09-09');
      const position = calendar.positionForDate(day);
      assert.equal(position.week, 2); assert.equal(position.day, 3);
      assert.equal(calendar.dateForWeekDay(position.week, position.day), day);
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
  }
  const validate = load('backup-validation').validateBackupEntities;
  const good = { schema: 'qishi.schedule', version: 1, events: [old], courses: [], milestones: [], picker: [], meals: [], workouts: [] };
  validate(structuredClone(good));
  for (const events of [[null], [{ ...old, row: 0 }], [{ ...old, title: 3 }], [{ ...old, date: '2026-02-30' }], [old, old]]) {
    assert.throws(() => validate({ ...good, events }), /格式无效/);
  }
  assert.throws(() => validate({ ...good, version: 2 }), /版本/);
  assert.throws(() => validate({ ...good, workouts: [{ id: 'w', title: '训练', date: '2026-09-09', startTime: '18:00', duration: 45, fullPlan: { duration: 45, exercises: [null] } }] }), /格式无效/);
  assert.throws(() => validate({ ...good, meals: [{ id: 'm', date: '2026-09-09', meal: '午餐', calories: 'abc' }] }), /格式无效/);
  assert.throws(() => validate({ ...good, tasks: [null] }), /格式无效/);
  validate({ ...good, picker: ['a', 'b'], workouts: [{ id: 'w', title: '旧训练', date: '2026-09-09', startTime: '18:00', duration: 45, exercises: '卧推', completed: true }] });

  const { persistSnapshot } = load('persistence');
  const writes = new Map();
  await persistSnapshot({ tasks: [], bodyProfile: { weight: '65' }, chatHistory: [] }, undefined, { setItem: (key, value) => writes.set(key, value) });
  assert.equal(writes.get('qishi-study-tasks'), '[]');
  assert.equal(writes.get('qishi-chat-history'), '[]');
  await assert.rejects(persistSnapshot({ events: [] }, async () => { throw new Error('disk full'); }), /disk full/);
  await assert.rejects(persistSnapshot({ events: [] }, undefined, { setItem() { throw new Error('QuotaExceeded'); } }), /QuotaExceeded/);

  // Exercise the real page's manual-edit orchestration with stateful setters.
  const source = fs.readFileSync(path.join(__dirname, '../app/page.tsx'), 'utf8');
  const create = source.slice(source.indexOf('  const createEvent ='), source.indexOf('  const editCustomEvent ='));
  const { prepareEvent } = load('../modules/calendar/events');
  const runEdit = async (editing, token, title) => {
    let tasks = [{ id: 'linked', title: '复习', status: 'done', scheduledEventId: 'event' }, { id: 'other', title, status: 'inbox' }];
    let events = [{ ...old, taskId: 'linked', title: '复习', note: '' }];
    const scope = { ...calendar, prepareEvent, calendarRevision: { current: 1 }, courseEntries: [], annotations: [],
      eventForm: { title, note: '', date: '2026-09-09', startTime: '11:00', endTime: '12:00' }, editingEventId: editing,
      aiSchedulingTaskId: token, eventLibrary: '', weekNumber: 2, selectedDay: 3, customEvents: events, studyTasks: tasks,
      createRecordId: () => 'new', localStorage: { setItem() {} },
      async commitEventChanges(updated, linked) { events = updated; if (linked) tasks = linked; },
      setAiSchedulingTaskId() {}, setEditingEventId() {}, setEventForm() {}, setModal() {}, showNotice() {} };
    vm.runInNewContext(ts.transpile(create + '\nglobalThis.create = createEvent;'), scope);
    await scope.create({ preventDefault() {} }); return { tasks, events };
  };
  const edited = await runEdit('event', null, '复习');
  assert.equal(edited.events[0].completed, false);
  assert.equal(edited.tasks[0].status, 'done', 'moving a calendar block must not undo explicit task completion');
  const added = await runEdit(null, null, '同名任务');
  assert.equal(added.events.at(-1).taskId, undefined, 'matching title alone must not link a task');
  assert.equal(added.tasks[1].status, 'inbox');
  assert.equal((await runEdit(null, 'other', '同名任务')).events.at(-1).taskId, 'other');
  assert(!source.includes("entry.taskId === task.id || entry.title.trim() === task.title.trim()"), 'same-title events must not hide unrelated inbox tasks');
  assert(source.includes('导入预览') && source.includes('await window.qishiDesktop.backupData(current)'), 'imports require a preview and a current-data snapshot');
  const healthPanel = fs.readFileSync(path.join(__dirname, '../modules/fitness/health-panel.tsx'), 'utf8');
  assert(healthPanel.includes('readWorkoutDraft') && healthPanel.includes('已恢复上次未保存的训练草稿'), 'workout edits must have a recoverable local draft');
  const drafts = load('workout-draft');
  const stored = new Map();
  const storage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
  const draft = { id: 'draft', title: '', date: '2026-09-09', startTime: '18:00', duration: 45, exercises: '', completed: false };
  assert.equal(drafts.writeWorkoutDraft(draft, '', storage), true);
  const recovered = drafts.readWorkoutDraft(undefined, [], storage, Date.now());
  assert.equal(recovered.recovered, true); assert.equal(recovered.draft.id, 'draft');
  drafts.clearWorkoutDraft(storage); assert.equal(stored.size, 0);
  console.log('PASS: invalid slots, delayed timer, midnight, timezones, backup rejection, save failures, reschedule/task integration and explicit task links');
})().catch((error) => { console.error(error); process.exitCode = 1; });

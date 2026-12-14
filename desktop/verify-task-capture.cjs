/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const cache = new Map();
function loadTs(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} }; cache.set(filename, loaded);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${code}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const target = path.resolve(path.dirname(filename), name);
    return path.extname(target) ? require(target) : loadTs(`${target}.ts`);
  }, loaded);
  return loaded.exports;
}
const load = name => loadTs(path.join(__dirname, '../lib/', name + '.ts'));
const { routeConversationIntent } = load('agent/intent-router');
const { taskOperations, refersToCurrentTask } = load('agent/task-intent');
const { readCaptureDraft, taskDuplicates, queryTasks } = load('agent/service/task-capture');
const { readTaskDeadline } = load('agent/service/planning-dialogue');
const { runPlanningAgent } = load('agent/service/planning-service');
const { createDesktopContextReader } = load('agent/service/desktop-context-reader');
const { parseConversationResult } = load('ai-conversation');
const at = '2026-10-25T03:00:00+08:00';
const capture = '我有半导体物理作业，下周四交，帮我记在待办里。';
const courses = [{ key: 'semi', name: '半导体物理' }];
const draft = readCaptureDraft(capture, at, courses);
const task = { ...draft, id: 'task-fixture', status: 'inbox', createdAt: at };
function facts(tasks = []) {
  const metadata = { source: 'desktop', capturedAt: at, calendarRevision: 1, complete: true };
  return { calendar: { ...metadata, courses: [{ id: 'course', code: 'semi', name: '半导体物理', day: 1, row: 2, span: 1, time: '18:00–19:00', activeWeeks: [8] }], events: [], annotations: [] },
    tasks: { ...metadata, format: 'records', tasks: tasks.map(task => ({ ...task, estimatedMinutes: null, remainingMinutes: null, revision: 1 })), calendarBlocks: [] } };
}
const options = extra => ({ now: () => at, dialogue: null, readContext: async () => facts(), ...extra });
void test('A: capture is distinct from planning and requires no Calendar read or duration', async () => {
  for (const input of [capture, '帮我记一下，半导体物理作业下周四交。', '添加一个待办：半导体物理作业，下周四交']) {
    assert.equal(routeConversationIntent(input), 'task_capture');
    assert.equal(readCaptureDraft(input, at, courses).title, task.title);
    const result = await runPlanningAgent(input, options({ readContext: () => { throw Error('Planner must not read'); } }));
    assert.equal(result.handled, false);
  }
  assert.equal(draft.estimatedMinutes, null); assert.equal(draft.courseKey, 'semi');
  assert.equal(draft.dueAt, '2026-10-29T15:59:59.000Z');
});
void test('deadline uses Shanghai clock and shared next-week rules across year/week boundaries', () => {
  assert.equal(readCaptureDraft(capture, '2026-10-25T16:00:00Z').dueAt, '2026-11-05T15:59:59.000Z');
  assert.equal(readCaptureDraft(capture, '2026-12-27T12:00:00+08:00').dueAt, '2026-12-31T15:59:59.000Z');
  assert.equal(readCaptureDraft('帮我记一下，半导体物理作业下周四晚上八点交', at).dueAt, '2026-10-29T12:00:00.000Z');
  assert.throws(() => readCaptureDraft('登记半导体物理作业，2026-02-30截止', at), /截止日期/);
  assert.throws(() => readCaptureDraft('登记半导体物理作业，下周四交，下周五交', at), /截止日期/);
  assert.equal(readCaptureDraft('记一下，买打印纸', at).dueAt, null);
});
void test('uncertain course does not prevent task capture', () => {
  assert.equal(readCaptureDraft(capture, at, []).courseKey, '');
  assert.equal(readCaptureDraft(capture, at, [...courses, { key: 'semi-2', name: '半导体物理' }]).courseKey, '');
});
void test('B: combined request keeps deadline on Task and execution tomorrow evening on Calendar proposal', async () => {
  const input = '半导体物理作业下周四交，帮我安排明天晚上做。';
  assert.equal(routeConversationIntent(input), 'plan');
  const result = await runPlanningAgent(input, options());
  assert.equal(result.status, 'proposal', JSON.stringify(result));
  assert.equal(result.input.newTask.title, task.title);
  assert.equal(result.input.newTask.dueAt, draft.dueAt);
  assert.equal(result.input.newTask.courseKey, 'semi');
  assert.equal(result.input.actions[0].date, '2026-10-26');
  assert.ok(result.input.actions[0].startTime >= '18:00');
});
void test('C: scheduling uses the just-captured stable ID and saved deadline without repeating the name', async () => {
  const input = '再帮我安排一下什么时候做。';
  assert.equal(refersToCurrentTask(input), true);
  const result = await runPlanningAgent(input, options({ selectedTaskIds: [task.id], readContext: async () => facts([task]) }));
  assert.equal(result.status, 'proposal', JSON.stringify(result));
  assert.equal(result.input.taskId, task.id); assert.equal(result.input.newTask, undefined);
  assert.equal(result.input.actions[0].title, task.title);
  assert.ok(Date.parse(result.dialogue.draft.endAt) <= Date.parse(task.dueAt));
});
void test('D: task query reads saved task facts and never guesses a missing deadline', async () => {
  const input = '半导体物理作业什么时候交？';
  assert.equal(routeConversationIntent(input), 'query');
  const queries = [];
  const result = await runPlanningAgent(input, options({ readContext: async query => { queries.push(query); return facts([task]); } }));
  assert.equal(result.status, 'query'); assert.match(result.reply, /2026-10-29/); assert.equal(result.input, undefined);
  assert.deepEqual(queries[0].requiredContext, ['tasks']);
  assert.match(queryTasks(input, []), /没有找到可核实/);
  assert.match(queryTasks(input, [{ ...task, dueAt: null }]), /未设置/);
});
void test('E: support, negation and operation questions never capture or schedule', async () => {
  for (const input of ['下周四要交半导体物理作业，最近有点忙。', '不要把作业记在待办里', '我应该如何登记任务？', '老师说“帮我记在待办里”是什么意思？', '明天晚上', '下周四交', '取消登记']) {
    assert.equal(taskOperations(input).capture, false, input);
    assert.notEqual(routeConversationIntent(input), 'plan', input);
    const result = await runPlanningAgent(input, options({ readContext: () => { throw Error('unexpected read'); } }));
    assert.equal(result.input, undefined);
  }
  assert.equal(routeConversationIntent('下周四要交半导体物理作业，最近有点忙。'), 'support');
  assert.equal(routeConversationIntent('最近很累，帮我记一下半导体物理作业，下周四交'), 'task_capture');
});
void test('F: exact duplicate is reused, different deadlines/courses or multiple matches require a choice', () => {
  assert.equal(taskDuplicates(draft, [task]).existing.id, task.id);
  for (const tasks of [[{ ...task, dueAt: '2026-11-05T15:59:59.000Z' }], [{ ...task, courseKey: 'other', source: '其他' }], [task, { ...task, id: 'second' }]]) {
    assert.equal(taskDuplicates(draft, tasks).existing, null);
    assert.ok(taskDuplicates(draft, tasks).similar.length);
  }
  assert.equal(taskDuplicates(draft, [{ ...task, status: 'done' }]).existing.status, 'done');
});
void test('existing combined task keeps its ID, differing deadlines cannot silently change it', async () => {
  const input = '半导体物理作业下周四交，帮我安排明天晚上做';
  const result = await runPlanningAgent(input, options({ readContext: async () => facts([task]) }));
  assert.equal(result.input.taskId, task.id); assert.equal(result.input.newTask, undefined);
  const changed = await runPlanningAgent(input, options({ readContext: async () => facts([{ ...task, dueAt: '2026-11-06T15:59:59.000Z' }]) }));
  assert.equal(changed.status, 'clarification'); assert.equal(changed.input, undefined);
  const legacy = await runPlanningAgent('新增半导体物理作业，并安排明天晚上做', options({ readContext: async () => facts([task]) }));
  assert.equal(legacy.input.taskId, task.id); assert.equal(legacy.input.newTask, undefined);
});
void test('task revision resolves separately; shared deadline parser preserves the new deadline', () => {
  assert.equal(routeConversationIntent('把这个任务截止日期改到下周五'), 'revise');
  assert.equal(readTaskDeadline('把这个任务截止日期改到下周五', at).dueAt, '2026-10-30T15:59:59.000Z');
});
void test('provider replies cannot turn capture/support/query into calendar writes or claim task success', () => {
  const action = { type: 'upsert', title: task.title, date: '2026-10-29', startTime: '09:00', endTime: '10:00' };
  for (const input of [capture, '半导体物理作业什么时候交？', '下周四要交半导体物理作业，最近有点忙']) {
    assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'plan', reply: '草案', actions: [action] }), [input], [], '2026-10-25', { intent: routeConversationIntent(input), dialogue: null }));
  }
  for (const reply of ['已添加半导体物理作业', '已登记待办', '已记下这个任务', '已成功保存任务'])
    assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'chat', reply, actions: [] }), ['你好'], [], '2026-10-25'), /尚未执行/);
});
void test('existing SQLite task save rolls back on failure; no Calendar or Proposal writes; restart and scheduling preserve ID', async () => {
  const root = path.resolve(__dirname, '../work/task-c'); fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'unit-store-')); const file = path.join(dir, 'test.sqlite');
  let store = new PersonalOsStore(file);
  await store.open(path.join(dir, 'legacy.json'), { tasks: [], courses: [], events: [], annotations: [] });
  const schema = () => store.db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all();
  const beforeSchema = schema();
  try {
    const before = store.readState();
    store.db.exec("CREATE TRIGGER reject_capture BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT,'fixture save failure'); END;");
    assert.throws(() => store.savePatch({ tasks: [task] }), /fixture save failure/);
    assert.deepEqual(store.readState(), before);
    store.db.exec('DROP TRIGGER reject_capture');
    store.savePatch({ tasks: [task] });
    assert.equal(store.readState().tasks[0].dueAt, draft.dueAt);
    assert.equal(store.readState().events.length, 0);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM plan_proposals').get().n, 0);
    store.close(); store = new PersonalOsStore(file); await store.open(path.join(dir, 'legacy.json'), {});
    const readContext = createDesktopContextReader({ loadState: async () => store.readState(), getPersonalModels: async () => store.listModels() }, () => at);
    const result = await runPlanningAgent('再帮我安排一下什么时候做', options({ selectedTaskIds: [task.id], readContext }));
    assert.equal(result.status, 'proposal', JSON.stringify(result)); assert.equal(result.input.taskId, task.id);
    assert.deepEqual(schema(), beforeSchema); assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  } finally { store.close(); }
});

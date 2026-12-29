/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const cache = new Map();
function loadTs(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} }; cache.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  vm.runInThisContext(`(function(exports, require, module){${output}\n})`, { filename })(loaded.exports, (name) => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loaded);
  return loaded.exports;
}
const { runPlanningAgent, createDesktopContextReader } = loadTs(path.join(__dirname, '../lib/agent/index.ts'));
const now = '2030-01-01T10:00:00+08:00';
const date = '2030-01-02';
const input = '帮我安排明天复习60分钟，09:00-12:00';
const task = { id: 't1', title: '半导体复习', status: 'inbox', estimatedMinutes: 60, remainingMinutes: 45, dueAt: null, source: 'manual', revision: 3 };
function data(extra = {}) {
  const meta = { source: 'desktop', capturedAt: now, calendarRevision: 7, complete: true };
  return { calendar: { ...meta, courses: [], events: [], annotations: [], ...extra.calendar },
    tasks: { ...meta, format: 'records', tasks: [task], calendarBlocks: [], ...extra.tasks } };
}
const options = (extra = {}) => ({ now: () => now, readContext: async () => data(), ...extra });
function proposal(result) { assert.equal(result.handled, true); assert.equal(result.status, 'proposal'); return result; }

test('general Chat and unknown intent do not read Context or clock', async () => {
  for (const text of ['你好', '什么是半导体物理', '谢谢', '随便聊聊', '删除所有课程']) {
    const result = await runPlanningAgent(text, { now: () => { throw new Error('clock read'); }, readContext: () => { throw new Error('context read'); } });
    assert.deepEqual(result, { handled: false });
  }
});
test('complete natural-language planning reads Context twice and generates compatible input', async () => {
  const queries = [];
  const result = proposal(await runPlanningAgent(input, options({ readContext: async (query) => { queries.push(query); return data(); } })));
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[0].requiredContext, ['calendar', 'tasks']);
  assert.deepEqual(queries[1].requiredContext, ['calendar']);
  assert.equal(result.input.actions[0].startTime, '09:00');
  assert.equal(result.input.actions[0].endTime, '10:00');
  assert.equal(result.input.expectedRevision, 7);
  assert.deepEqual(result.basis, { expectedRevision: 7, taskId: null, taskRevision: null });
  assert.match(result.reply, /核对后确认/);
});
test('missing duration/window requests clarification without Context reads', async () => {
  const result = await runPlanningAgent('帮我安排明天复习', options({ readContext: async () => { throw new Error('unnecessary read'); } }));
  assert.equal(result.status, 'clarification');
  assert.match(result.reply, /时段/);
  assert.equal('input' in result, false);
});
test('explicit Task selection uses recorded duration and retains task identity', async () => {
  const result = proposal(await runPlanningAgent('帮我安排明天复习，09:00-12:00', options({ selectedTaskIds: ['t1'] })));
  assert.equal(result.input.taskId, 't1');
  assert.equal(result.input.actions[0].title, task.title);
  assert.equal(result.input.actions[0].endTime, '09:45');
  assert.equal(result.basis.taskRevision, 3);
});
test('existing draft is preserved without new reads or replacement', async () => {
  const result = await runPlanningAgent(input, options({ hasPendingProposal: true, readContext: async () => { throw new Error('unexpected read'); } }));
  assert.equal(result.status, 'blocked');
  assert.match(result.reply, /确认或取消/);
});
test('task organization uses only Task Context and creates no Proposal', async () => {
  const result = await runPlanningAgent('整理我的待办任务', options({ readContext: async (query) => {
    assert.deepEqual(query.requiredContext, ['tasks']);
    return { tasks: data().tasks, get calendar() { throw new Error('calendar access'); } };
  } }));
  assert.equal(result.status, 'task_summary');
  assert.match(result.reply, /半导体复习/);
  assert.equal('input' in result, false);
});
test('no free window never generates a Proposal', async () => {
  const result = await runPlanningAgent(input, options({ readContext: async () => data({ calendar: {
    events: [{ id: 'busy', title: '会议', date, startTime: '09:00', endTime: '12:00' }],
  } }) }));
  assert.equal(result.status, 'no_solution');
  assert.equal('input' in result, false);
});
test('Calendar revision change between Planner and Adapter requires replanning', async () => {
  let reads = 0;
  const result = await runPlanningAgent(input, options({ readContext: async () => ++reads === 1 ? data() : data({ calendar: { calendarRevision: 8 } }) }));
  assert.equal(result.status, 'replan_required');
  assert.equal('input' in result, false);
});
test('Task deletion on refresh does not turn into an unbound Proposal', async () => {
  let reads = 0;
  const result = await runPlanningAgent(input, options({ selectedTaskIds: ['t1'], readContext: async () => ++reads === 1 ? data() : data({ tasks: { tasks: [] } }) }));
  assert.equal(result.status, 'replan_required');
});
test('failed saved-data read reports an error without side effects', async () => {
  const result = await runPlanningAgent(input, options({ readContext: async () => { throw new Error('private error'); } }));
  assert.equal(result.status, 'error');
  assert.equal(JSON.stringify(result).includes('private error'), false);
  assert.equal('input' in result, false);
});
test('desktop reader detects Calendar changes while assembling Context', async () => {
  let reads = 0;
  const reader = createDesktopContextReader({ loadState: async () => ({ calendarRevision: ++reads,
    courses: [], events: [], annotations: [] }), getPersonalModels: async () => ({ revision: 1, tasks: [], calendarBlocks: [] }) }, () => now);
  await assert.rejects(reader({ requiredContext: ['calendar', 'tasks'], selectedTaskIds: [] }), /读取期间变化/);
});
test('Task-only desktop reader never calls loadState or fabricates empty Task arrays', async () => {
  const reader = createDesktopContextReader({ loadState: async () => { throw new Error('loadState'); },
    getPersonalModels: async () => ({ revision: 7, tasks: [task], calendarBlocks: [] }) }, () => now);
  const snapshot = await reader({ requiredContext: ['tasks'], selectedTaskIds: [] });
  assert.equal(snapshot.tasks.tasks[0].id, 't1');
  assert.equal('calendar' in snapshot, false);
});

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xike-agent-service-'));
  const stores = [], handlers = new Map();
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, safeStorage: { isEncryptionAvailable: () => false } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: (name) => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name),
    __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
  });
  t.after(() => {
    stores.forEach((store) => store.close());
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const call = (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args);
  await call('state:load');
  await call('state:save', { courses: [], tasks: [{ ...task, revision: undefined }] });
  const reader = createDesktopContextReader({ loadState: () => call('state:load'), getPersonalModels: () => call('personal:models') }, () => now);
  const plan = proposal(await runPlanningAgent(input, options({ readContext: reader, selectedTaskIds: ['t1'] })));
  return { call, plan, store: stores[0] };
}
test('actual service + IPC: draft stays pending until explicit existing apply', async (t) => {
  const { call, plan, store } = await fixture(t);
  assert.equal(store.listProposals().length, 0);
  const p = await call('personal:proposal:create', plan.input.actions, plan.input.taskId, plan.input.expectedRevision, plan.basis);
  assert.equal(p.status, 'pending');
  assert.equal(store.readState().events.length, 0);
  const applied = await call('personal:proposal:apply', p.id, [0], plan.basis);
  assert.equal(applied.changes.length, 1);
  assert.equal(store.readState().events[0].taskId, 't1');
});
test('actual IPC cancellation rejects only draft and leaves business data unchanged', async (t) => {
  const { call, plan, store } = await fixture(t);
  const p = await call('personal:proposal:create', plan.input.actions, plan.input.taskId, plan.input.expectedRevision, plan.basis);
  const before = JSON.stringify(store.readState());
  await call('personal:proposal:reject', p.id);
  assert.equal(store.getProposal(p.id).status, 'rejected');
  assert.equal(JSON.stringify(store.readState()), before);
});
test('Calendar changes after creating a draft prevent confirmation writes', async (t) => {
  const { call, plan, store } = await fixture(t);
  const p = await call('personal:proposal:create', plan.input.actions, plan.input.taskId, plan.input.expectedRevision, plan.basis);
  await call('state:save', { events: [{ id: 'another', title: '另一安排', date, startTime: '11:00', endTime: '12:00' }] });
  await assert.rejects(call('personal:proposal:apply', p.id, [0], plan.basis), /重新规划/);
  assert.equal(store.readState().events.length, 1);
  assert.equal(store.getProposal(p.id).status, 'pending');
});
test('Task revision change without Calendar revision change blocks creation and execution', async (t) => {
  const { call, plan, store } = await fixture(t);
  const p = await call('personal:proposal:create', plan.input.actions, plan.input.taskId, plan.input.expectedRevision, plan.basis);
  await call('state:save', { tasks: [{ ...task, title: '新的任务标题' }] });
  assert.equal(store.getRevision(), plan.basis.expectedRevision);
  await assert.rejects(call('personal:proposal:create', plan.input.actions, plan.input.taskId, plan.input.expectedRevision, plan.basis), /任务已变化/);
  await assert.rejects(call('personal:proposal:apply', p.id, [0], plan.basis), /任务已变化/);
  assert.equal(store.readState().events.length, 0);
});
test('Task deleted between draft and confirmation prevents any execution', async (t) => {
  const { call, plan, store } = await fixture(t);
  const p = await call('personal:proposal:create', plan.input.actions, plan.input.taskId, plan.input.expectedRevision, plan.basis);
  await call('state:save', { tasks: [] });
  await assert.rejects(call('personal:proposal:apply', p.id, [0], plan.basis), /任务已变化/);
  assert.equal(store.readState().events.length, 0);
});
test('restored Task Proposal cannot invent a lost session revision', async (t) => {
  const { call, plan, store } = await fixture(t);
  const p = await call('personal:proposal:create', plan.input.actions, plan.input.taskId, plan.input.expectedRevision, plan.basis);
  await assert.rejects(call('personal:proposal:apply', p.id, [0], { ...plan.basis, taskRevision: null }), /重新规划/);
  assert.equal(store.readState().events.length, 0);
});
test('IPC retains unguarded legacy behavior and validates the Task deadline after Card edits', async (t) => {
  const { call, plan, store } = await fixture(t);
  const p = await call('personal:proposal:create', plan.input.actions, plan.input.taskId, plan.input.expectedRevision);
  await call('state:save', { tasks: [{ ...task, dueAt: `${date}T10:00:00+08:00` }] });
  const models = await call('personal:models');
  const updated = await call('personal:proposal:update', p.id, [{ ...p.actions[0], endTime: '11:00' }]);
  await assert.rejects(call('personal:proposal:apply', p.id, [0], { expectedRevision: models.revision, taskId: 't1', taskRevision: models.tasks[0].revision }), /截止时间/);
  assert.equal(store.readState().events.length, 0);
  await call('personal:proposal:update', updated.id, plan.input.actions);
  assert.equal((await call('personal:proposal:apply', p.id, [0])).changes.length, 1);
});

test('conversational planning asks for duration instead of erroring when task recorded minutes exceed 1440 or are fractional', async () => {
  const oversized = { ...task, id: 't-big', title: '毕业设计', estimatedMinutes: 1800, remainingMinutes: null };
  const readOversized = async () => data({ tasks: { tasks: [oversized] } });
  const first = await runPlanningAgent('帮我安排毕业设计', options({ dialogue: null, readContext: readOversized }));
  assert.equal(first.handled, true);
  assert.equal(first.status, 'clarification');
  assert.match(first.reply, /1–1440/);
  assert.equal('input' in first, false);
  assert.deepEqual(first.dialogue.selectedTaskIds, ['t-big']);
  assert.equal(first.dialogue.effectiveDurationMinutes, null);
  const resolved = proposal(await runPlanningAgent('120分钟', options({ dialogue: first.dialogue, readContext: readOversized })));
  assert.equal(resolved.input.taskId, 't-big');
  assert.equal(resolved.dialogue.draft.durationMinutes, 120);

  const fractional = { ...task, id: 't-frac', title: '实验报告', estimatedMinutes: 45.5, remainingMinutes: null };
  const readFractional = async () => data({ tasks: { tasks: [fractional] } });
  const fracFirst = await runPlanningAgent('帮我安排明天实验报告，09:00-12:00', options({ dialogue: null, readContext: readFractional }));
  assert.equal(fracFirst.status, 'clarification');
  assert.match(fracFirst.reply, /1–1440/);
  assert.deepEqual(fracFirst.dialogue.selectedTaskIds, ['t-frac']);
  const fracResolved = proposal(await runPlanningAgent('60分钟', options({ dialogue: fracFirst.dialogue, readContext: readFractional })));
  assert.equal(fracResolved.input.taskId, 't-frac');
  assert.equal(fracResolved.input.actions[0].startTime, '09:00');
  assert.equal(fracResolved.input.actions[0].endTime, '10:00');
});

test('conversational planning treats estimatedMinutes: 0 with null remainingMinutes as missing duration while keeping remainingMinutes: 0 guard', async () => {
  const zeroEstimate = { ...task, id: 't-zero-est', title: '课程整理', estimatedMinutes: 0, remainingMinutes: null };
  const readZeroEst = async () => data({ tasks: { tasks: [zeroEstimate] } });
  const asked = await runPlanningAgent('帮我安排明天课程整理，09:00-12:00', options({ dialogue: null, askForMissingDuration: true, readContext: readZeroEst }));
  assert.equal(asked.status, 'clarification');
  assert.equal(asked.reply, '这项安排需要多少分钟？');
  assert.deepEqual(asked.dialogue.selectedTaskIds, ['t-zero-est']);
  const defaulted = proposal(await runPlanningAgent('帮我安排明天课程整理，09:00-12:00', options({ dialogue: null, readContext: readZeroEst })));
  assert.equal(defaulted.input.actions[0].startTime, '09:00');
  assert.equal(defaulted.input.actions[0].endTime, '10:00');
  assert.match(defaulted.reply, /1 小时默认值/);

  const zeroRemaining = { ...task, id: 't-zero-rem', title: '已完成余量', estimatedMinutes: 60, remainingMinutes: 0 };
  const readZeroRem = async () => data({ tasks: { tasks: [zeroRemaining] } });
  const guarded = await runPlanningAgent('帮我安排明天已完成余量，09:00-12:00', options({ dialogue: null, askForMissingDuration: true, readContext: readZeroRem }));
  assert.equal(guarded.status, 'clarification');
  assert.match(guarded.reply, /剩余时长为零/);
});


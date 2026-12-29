/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} }; modules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loaded);
  return loaded.exports;
}
const runtime = process.env.MEMORY_RUNTIME_PATH ? require(path.resolve(process.env.MEMORY_RUNTIME_PATH)) : loadTs(path.join(__dirname, 'memory-runtime.ts'));
const { runPlanningAgent, createPlanningRequest, createDesktopContextReader } = loadTs(path.join(__dirname, '../lib/agent/index.ts'));
const { applyPlanningMemory, canUseScheduleMemory, restrictPlanningMemoryContext, assertPlanningMemoryCurrent } = loadTs(path.join(__dirname, '../lib/agent/memory/index.ts'));
const clock = '2030-01-01T02:00:00.000Z', date = '2030-01-02';
const input = '帮我安排明天复习60分钟';
const schedule = { category: 'schedule_preference', key: 'preferred_planning_window', value: { startTime: '19:00', endTime: '21:00', timeZone: 'Asia/Shanghai' }, source: 'user_confirmed' };
const focused = { category: 'task_preference', key: 'preferred_focus_minutes', value: 25, source: 'user_confirmed' };
function memory(extra = {}) {
  const records = [schedule, focused].map((record, index) => ({ ...record, id: `memory_${index}`, enabled: true, createdAt: clock, updatedAt: clock }));
  return runtime.readMemoryContext({ schemaVersion: 1, generation: 'generation_1', revision: 5, enabled: true, memories: records, ...extra }, { intent: 'schedule_planning', now: clock });
}
function snapshots(extra = {}) {
  const metadata = { source: 'desktop', capturedAt: clock, calendarRevision: 7, complete: true };
  return { calendar: { ...metadata, courses: [], events: [], annotations: [], ...extra.calendar },
    tasks: { ...metadata, format: 'records', tasks: [], calendarBlocks: [], ...extra.tasks } };
}
const options = (extra = {}) => ({ now: () => clock, readContext: async () => snapshots(), readMemoryContext: async () => memory(), ...extra });
const proposal = result => { assert.equal(result.status, 'proposal'); return result; };
const task = extra => ({ id: 't1', title: '复习', status: 'inbox', remainingMinutes: 90, estimatedMinutes: 120, dueAt: null, source: 'manual', revision: 3, ...extra });
const consent = snapshot => ({ userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });

test('only the confirmed schedule category influences missing windows, never focus duration', () => {
  const request = createPlanningRequest('安排复习', { now: clock }), influence = applyPlanningMemory(request, memory());
  assert.deepEqual(influence.request.constraints.dailyWindow, { startTime: '19:00', endTime: '21:00' });
  assert.equal(influence.request.constraints.durationMinutes, null);
  assert.deepEqual(influence.request.clarifications.map(item => item.field), ['durationMinutes']);
  assert.equal(influence.basis.preferenceId, 'memory_0');
  assert.deepEqual(restrictPlanningMemoryContext(memory()).preferences.map(item => item.category), ['schedule_preference']);
});
test('influence owns immutable copies without freezing or modifying the raw request', () => {
  const request = structuredClone(createPlanningRequest(input, { now: clock })), before = JSON.stringify(request);
  const influence = applyPlanningMemory(request, memory());
  assert.equal(JSON.stringify(request), before); assert.equal(Object.isFrozen(request.constraints), false);
  assert.equal(request.constraints.dailyWindow, null); assert.ok(Object.isFrozen(influence.request.constraints));
  assert.equal(influence.request.userGoal, request.userGoal); assert.deepEqual(influence.request.timeframe, request.timeframe);
});
test('Memory end 24:00 maps to the unchanged Planner midnight convention', () => {
  const context = memory();
  const changed = { ...context, preferences: [{ ...context.preferences[0], value: { ...schedule.value, endTime: '24:00' } }] };
  const influence = applyPlanningMemory(createPlanningRequest(input, { now: clock }), changed);
  assert.equal(influence.request.constraints.dailyWindow.endTime, '00:00');
  assert.match(influence.description, /24:00/);
});
test('enabled Memory produces a compatible preferred-time Proposal with visible provenance', async () => {
  let reads = 0;
  const result = proposal(await runPlanningAgent(input, options({ readMemoryContext: async () => { reads++; return memory(); } })));
  assert.equal(result.input.actions[0].startTime, '19:00'); assert.equal(result.input.actions[0].endTime, '20:00');
  assert.equal(result.basis.memory.revision, 5); assert.equal(reads, 2);
  assert.match(result.reply, /用户确认/); assert.match(result.input.actions[0].note, /^Memory 偏好参考：/);
});
test('global disable, disabled item, empty Memory and no reader retain the original missing-window behavior', async () => {
  const disabledItem = { ...schedule, id: 'window', enabled: false, createdAt: clock, updatedAt: clock };
  for (const value of [memory({ enabled: false }), memory({ memories: [disabledItem] }), memory({ memories: [] })]) {
    const result = await runPlanningAgent(input, options({ readMemoryContext: async () => value, readContext: async () => { throw new Error('no business reads expected'); } }));
    assert.equal(result.status, 'clarification'); assert.match(result.reply, /时段/); assert.equal('input' in result, false);
  }
  assert.equal((await runPlanningAgent(input, options({ readMemoryContext: undefined }))).status, 'clarification');
});
test('missing duration remains a question even when both time and focus preferences exist', async () => {
  const result = await runPlanningAgent('安排复习', options({ readContext: async () => { throw new Error('unnecessary facts'); } }));
  assert.equal(result.status, 'clarification'); assert.match(result.reply, /多长时间/);
  assert.match(result.reply, /19:00–21:00/); assert.equal('input' in result, false);
});
test('task/interaction-only contexts cannot supply either duration or a planning window', async () => {
  const context = memory({ memories: [{ ...focused, id: 'focus', enabled: true, createdAt: clock, updatedAt: clock }] });
  const result = await runPlanningAgent(input, options({ readMemoryContext: async () => context }));
  assert.equal(result.status, 'clarification'); assert.match(result.reply, /时段/);
});
test('explicit user window and duration do not inspect Memory capability or apply a preference', async () => {
  const config = options(); Object.defineProperty(config, 'readMemoryContext', { get() { throw new Error('forbidden capability read'); } });
  const result = proposal(await runPlanningAgent('安排明天复习30分钟，09:00-12:00', config));
  assert.equal(result.input.actions[0].startTime, '09:00'); assert.equal(result.input.actions[0].endTime, '09:30');
  assert.equal('memory' in result.basis, false); assert.doesNotMatch(result.reply, /Memory|常用/);
});
test('explicit but unparsed time language, negative constraints and ambiguity remain clarification', async () => {
  for (const text of ['安排明天复习60分钟，上午', '安排明天复习60分钟，19点以后', '安排明天复习60分钟，不要晚上',
    '安排明天复习60分钟，尽快', '安排明天复习60分钟，09:00之后', '安排明天复习30分钟或60分钟']) {
    assert.equal(canUseScheduleMemory(createPlanningRequest(text, { now: clock })), false);
    const result = await runPlanningAgent(text, options({ readMemoryContext: async () => { throw new Error('forbidden read'); } }));
    assert.equal(result.status, 'clarification', text);
  }
});
test('ordinary Chat, unknown, Task organization and pending proposals never read Memory', async () => {
  const config = options(); Object.defineProperty(config, 'readMemoryContext', { get() { throw new Error('forbidden read'); } });
  for (const text of ['你好', '什么是半导体', '删除所有任务']) assert.deepEqual(await runPlanningAgent(text, config), { handled: false });
  assert.equal((await runPlanningAgent('整理我的待办', config)).status, 'task_summary');
  assert.equal((await runPlanningAgent(input, { ...options(), hasPendingProposal: true, readMemoryContext: async () => { throw new Error('forbidden read'); } })).status, 'blocked');
});
test('Calendar occupancy wins within the preferred window', async () => {
  const result = proposal(await runPlanningAgent(input, options({ readContext: async () => snapshots({ calendar: {
    events: [{ id: 'busy', title: '会议', date, startTime: '19:00', endTime: '20:00' }],
  } }) })));
  assert.equal(result.input.actions[0].startTime, '20:00'); assert.equal(result.input.actions[0].endTime, '21:00');
});
test('occupied preference relaxes to the same dates, preserves duration and explains the fallback', async () => {
  const result = proposal(await runPlanningAgent(input, options({ readContext: async () => snapshots({ calendar: {
    events: [{ id: 'busy', title: '会议', date, startTime: '19:00', endTime: '21:00' }],
  } }) })));
  assert.equal(result.input.actions[0].date, date); assert.equal(result.input.actions[0].startTime, '00:00');
  assert.equal(result.input.actions[0].endTime, '01:00'); assert.match(result.reply, /已放宽偏好/);
  assert.equal(result.basis.memory.preferenceId, 'memory_0');
});
test('explicit fully occupied window is never relaxed using Memory or a default', async () => {
  const result = await runPlanningAgent('安排明天复习60分钟，19:00-21:00', options({ readMemoryContext: async () => { throw new Error('forbidden'); },
    readContext: async () => snapshots({ calendar: { events: [{ id: 'busy', title: '会议', date, startTime: '19:00', endTime: '21:00' }] } }) }));
  assert.equal(result.status, 'no_solution'); assert.equal('input' in result, false);
});
test('complete day occupancy and unavailable Tasks remain unschedulable', async () => {
  const blocked = await runPlanningAgent(input, options({ readContext: async () => snapshots({ calendar: {
    events: [{ id: 'busy', title: '全天占用', date, endDate: '2030-01-03', startTime: '00:00', endTime: '00:00' }],
  } }) }));
  assert.equal(blocked.status, 'no_solution');
  for (const status of ['blocked', 'done', 'cancelled']) {
    const result = await runPlanningAgent(input, options({ selectedTaskIds: ['t1'], readContext: async () => snapshots({ tasks: { tasks: [task({ status })] } }) }));
    assert.equal(result.status, 'clarification'); assert.equal('input' in result, false);
  }
});
test('Task remaining work, zero work and deadlines outrank preference duration', async () => {
  const text = '安排明天复习';
  const result = proposal(await runPlanningAgent(text, options({ selectedTaskIds: ['t1'], readContext: async () => snapshots({ tasks: { tasks: [task()] } }) })));
  assert.equal(result.input.actions[0].startTime, '19:00'); assert.equal(result.input.actions[0].endTime, '20:30');
  const zero = await runPlanningAgent(text, options({ selectedTaskIds: ['t1'], readContext: async () => snapshots({ tasks: { tasks: [task({ remainingMinutes: 0 })] } }) }));
  assert.equal(zero.status, 'clarification');
  const deadline = proposal(await runPlanningAgent(text, options({ selectedTaskIds: ['t1'], readContext: async () => snapshots({ tasks: { tasks: [task({ dueAt: `${date}T12:00:00+08:00` })] } }) })));
  assert.equal(deadline.input.actions[0].startTime, '00:00'); assert.match(deadline.reply, /已放宽偏好/);
});
test('calendar changes still reject candidates before any executable Proposal input', async () => {
  let reads = 0;
  const result = await runPlanningAgent(input, options({ readContext: async () => ++reads === 1 ? snapshots() : snapshots({ calendar: { calendarRevision: 8 } }) }));
  assert.equal(result.status, 'replan_required');
});
test('Memory update, close, item disable, deletion and restore between reads require replanning', async () => {
  for (const changed of [memory({ revision: 6 }), memory({ enabled: false, revision: 6 }), memory({ memories: [] }), memory({ generation: 'restored_generation', revision: 6 })]) {
    let reads = 0;
    const result = await runPlanningAgent(input, options({ readMemoryContext: async () => ++reads === 1 ? memory() : changed }));
    assert.equal(result.status, 'replan_required'); assert.equal('input' in result, false);
  }
});
test('Memory failures and illegal Contexts never become a successful default plan', async () => {
  for (const reader of [async () => { throw new Error('unavailable'); }, async () => ({}), async () => ({ ...memory(), preferences: [{ ...memory().preferences[0], source: 'inferred' }] })]) {
    assert.equal((await runPlanningAgent(input, options({ readMemoryContext: reader }))).status, 'error');
  }
  let reads = 0;
  assert.equal((await runPlanningAgent(input, options({ readMemoryContext: async () => { if (++reads > 1) throw new Error('offline'); return memory(); } }))).status, 'replan_required');
});
test('actual basis check rejects missing or changed references without updating old versions', () => {
  const basis = applyPlanningMemory(createPlanningRequest(input, { now: clock }), memory()).basis;
  assert.doesNotThrow(() => assertPlanningMemoryCurrent(basis, memory()));
  assert.throws(() => assertPlanningMemoryCurrent(basis, memory({ revision: 6 })), error => error.code === 'REPLAN_REQUIRED');
  assert.equal(basis.revision, 5);
});

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-agent-memory-'));
  const stores = [];
  function startHost() {
    const handlers = new Map();
    class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
    const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} },
      ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => false } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
      require: name => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : name.endsWith('memory-core.cjs') ? runtime : require(name),
      __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout,
    });
    return { call: (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args) };
  }
  const host = startHost(); await host.call('state:load');
  await host.call('state:save', { courses: [], tasks: [], chatHistory: [] });
  let data = (await host.call('memory:snapshot')).snapshot;
  data = (await host.call('memory:create', schedule, consent(data))).snapshot;
  data = (await host.call('memory:create', focused, consent(data))).snapshot;
  data = (await host.call('memory:enabled', true, consent(data))).snapshot;
  const readContext = createDesktopContextReader({ loadState: () => host.call('state:load'), getPersonalModels: () => host.call('personal:models') }, () => clock);
  const config = { now: () => clock, readContext, readMemoryContext: () => host.call('agent:memory:context') };
  const create = result => host.call('personal:proposal:create', result.input.actions, result.input.taskId, result.input.expectedRevision, result.basis);
  t.after(() => {
    stores.forEach(store => store.close());
    const resolved = path.resolve(root); assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith('qishi-agent-memory-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return { ...host, store: stores[0], data, config, create, startHost, stores };
}
test('desktop planning endpoint emits only schedule preferences, not task or interaction values', async t => {
  const { call } = await fixture(t), context = await call('agent:memory:context');
  assert.deepEqual(context.preferences.map(item => item.category), ['schedule_preference']);
  assert.equal(context.preferences.length, 1);
});
test('real service/IPC remains pending until confirmation and persists guard metadata in existing tables', async t => {
  const { call, config, create, store } = await fixture(t);
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const result = proposal(await runPlanningAgent(input, config)), staged = await create(result);
  assert.equal(store.readState().events.length, 0); assert.equal(staged.status, 'pending');
  const guards = runtime.parseProposalMemoryGuards(store.db.prepare('SELECT value FROM metadata WHERE key=?').get(runtime.proposalMemoryGuardKey(staged.id)).value);
  assert.equal(guards.entries[0].proposalId, staged.id); assert.deepEqual(guards.entries[0].basis, result.basis.memory);
  await call('personal:proposal:apply', staged.id, [0], result.basis);
  assert.equal(store.readState().events[0].startTime, '19:00');
  assert.deepEqual(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all(), tables);
});
test('version change after service validation blocks draft creation without partial writes', async t => {
  const { call, config, create, store } = await fixture(t), result = proposal(await runPlanningAgent(input, config));
  const data = (await call('memory:snapshot')).snapshot; await call('memory:enabled', false, consent(data));
  await assert.rejects(create(result), /重新规划/); assert.equal(store.listProposals().length, 0); assert.equal(store.readState().events.length, 0);
});
test('pending guard survives missing caller evidence and user removal of the visible source note', async t => {
  const { call, config, create, store } = await fixture(t), result = proposal(await runPlanningAgent(input, config)), staged = await create(result);
  await call('personal:proposal:update', staged.id, staged.actions.map(action => ({ ...action, note: '' })));
  const data = (await call('memory:snapshot')).snapshot; await call('memory:enabled', false, consent(data));
  await assert.rejects(call('personal:proposal:apply', staged.id, [0]), /重新规划/);
  assert.equal(store.readState().events.length, 0); assert.equal(store.getProposal(staged.id).status, 'pending');
});
test('pending Memory-dependent draft cannot bypass version validation by replacing its basis with the latest one', async t => {
  const { call, config, create, store } = await fixture(t), result = proposal(await runPlanningAgent(input, config)), staged = await create(result);
  const data = (await call('memory:snapshot')).snapshot;
  await call('memory:update', data.memories[0].id, { source: 'user_confirmed', value: { ...schedule.value, startTime: '18:00' } }, consent(data));
  const latest = (await call('memory:snapshot')).snapshot;
  await assert.rejects(call('personal:proposal:apply', staged.id, [0], { ...result.basis, memory: { ...result.basis.memory, revision: latest.revision } }), /依据不一致/);
  assert.equal(store.readState().events.length, 0);
});
test('restart restores persisted Memory guards; disabling after restart still prevents execution', async t => {
  const fixtureData = await fixture(t), result = proposal(await runPlanningAgent(input, fixtureData.config)), staged = await fixtureData.create(result);
  fixtureData.store.close(); const restarted = fixtureData.startHost(); await restarted.call('state:load');
  const data = (await restarted.call('memory:snapshot')).snapshot;
  await restarted.call('memory:enabled', false, consent(data));
  await assert.rejects(restarted.call('personal:proposal:apply', staged.id, [0]), /重新规划/);
  assert.equal(fixtureData.stores.at(-1).readState().events.length, 0);
});
test('valid recovered ordinary-goal draft can be confirmed using its stored guard', async t => {
  const fixtureData = await fixture(t), result = proposal(await runPlanningAgent(input, fixtureData.config)), staged = await fixtureData.create(result);
  fixtureData.store.close(); const restarted = fixtureData.startHost(); await restarted.call('state:load');
  await restarted.call('personal:proposal:apply', staged.id, [0]);
  assert.equal(fixtureData.stores.at(-1).readState().events.length, 1);
});
test('guard persistence failure rolls back pending draft creation and leaves preference data unchanged', async t => {
  const { config, create, store, call } = await fixture(t), result = proposal(await runPlanningAgent(input, config)), before = (await call('memory:snapshot')).snapshot;
  const prepare = store.db.prepare;
  store.db.prepare = function (sql) { const statement = prepare.call(this, sql); if (!sql.startsWith('INSERT INTO metadata')) return statement;
    return { run: (...args) => { if (args[0].startsWith(runtime.MEMORY_PROPOSAL_GUARD_PREFIX)) throw new Error('injected guard save failure'); return statement.run(...args); } }; };
  try { await assert.rejects(create(result), /guard save failure/); }
  finally { store.db.prepare = prepare; }
  assert.equal(store.listProposals().length, 0); assert.equal(store.readState().events.length, 0);
  assert.deepEqual((await call('memory:snapshot')).snapshot, before);
});
test('missing or corrupt stored guards fail safely without resetting the document', async t => {
  const { call, config, create, store } = await fixture(t), result = proposal(await runPlanningAgent(input, config)), staged = await create(result);
  const key = runtime.proposalMemoryGuardKey(staged.id);
  store.db.prepare('DELETE FROM metadata WHERE key=?').run(key);
  await assert.rejects(call('personal:proposal:apply', staged.id, [0]), /依据缺失/);
  store.db.prepare('INSERT INTO metadata(key,value) VALUES (?,?)').run(key, '{broken');
  await assert.rejects(call('personal:proposal:apply', staged.id, [0]), /校验记录无效/);
  assert.equal(store.db.prepare('SELECT value FROM metadata WHERE key=?').get(key).value, '{broken');
  assert.equal(store.readState().events.length, 0);
});
test('Task changes after Memory planning are checked even if the caller omits session-local Task evidence', async t => {
  const { call, config, create, store } = await fixture(t);
  await call('state:save', { tasks: [task()] });
  const result = proposal(await runPlanningAgent('安排明天复习', { ...config, selectedTaskIds: ['t1'] })), staged = await create(result);
  const calendarRevision = store.getRevision(); await call('state:save', { tasks: [task({ status: 'blocked' })] });
  assert.equal(store.getRevision(), calendarRevision);
  await assert.rejects(call('personal:proposal:apply', staged.id, [0]), /任务已变化/);
  assert.equal(store.readState().events.length, 0);
});
test('explicit plans remain executable when Memory is turned off, even with older unrelated guard entries', async t => {
  const { call, config, create, store } = await fixture(t), remembered = proposal(await runPlanningAgent(input, config)), old = await create(remembered);
  await call('personal:proposal:reject', old.id);
  const result = proposal(await runPlanningAgent('安排明天复习30分钟，09:00-12:00', config));
  assert.equal('memory' in result.basis, false); const staged = await create(result);
  const data = (await call('memory:snapshot')).snapshot; await call('memory:enabled', false, consent(data));
  await call('personal:proposal:apply', staged.id, [0], result.basis);
  assert.equal(store.readState().events[0].startTime, '09:00');
});

test('a corrupt guard only blocks its own draft, never an unrelated explicit plan', async t => {
  const { call, config, create, store } = await fixture(t), remembered = proposal(await runPlanningAgent(input, config)), old = await create(remembered);
  store.db.prepare('UPDATE metadata SET value=? WHERE key=?').run('{broken', runtime.proposalMemoryGuardKey(old.id));
  await assert.rejects(call('personal:proposal:apply', old.id, [0]), /校验记录无效/);
  await call('personal:proposal:reject', old.id);
  const result = proposal(await runPlanningAgent('安排明天复习30分钟，09:00-12:00', config)), staged = await create(result);
  await call('personal:proposal:apply', staged.id, [0], result.basis);
  assert.equal(store.readState().events[0].startTime, '09:00');
});

test('split routine selects Saturday after a busy Friday, without overriding explicit hours', async () => {
  const value = { ...schedule.value, weekend: { startTime: '09:00', endTime: '11:00' } };
  const record = { ...schedule, value, id: 'split', enabled: true, createdAt: clock, updatedAt: clock };
  const config = options({ dialogue: null, readMemoryContext: async () => memory({ memories: [record] }),
    readContext: async () => snapshots({ calendar: { events: [
      { id: 'busy', title: '报告', date: '2030-01-04', startTime: '19:00', endTime: '21:00' },
    ] } }) });
  const result = proposal(await runPlanningAgent('帮我安排2030-01-04至2030-01-06复习60分钟', config));
  assert.equal(result.input.actions[0].date, '2030-01-05');
  assert.equal(result.input.actions[0].startTime, '09:00');
  const explicit = proposal(await runPlanningAgent('帮我安排2030-01-05复习60分钟，14:00-16:00', config));
  assert.equal(explicit.input.actions[0].startTime, '14:00');
  assert.ok(!explicit.basis.memory);
  assert.throws(() => memory({ memories: [{ ...record, value: { ...value, weekend: { startTime: '09:00', endTime: '08:00' } } }] }));
  assert.equal(memory({ memories: [{ ...record, enabled: false }] }).preferences.length, 0);
  assert.ok(!('weekend' in memory().preferences[0].value));
});

test('a weekend edit invalidates the pending plan and removal restores the original v1 shape', async t => {
  const { call, config, create, store, data } = await fixture(t);
  const result = proposal(await runPlanningAgent(input, config));
  const staged = await create(result);
  const readStored = () => JSON.parse(store.db.prepare('SELECT value FROM documents WHERE key=?')
    .get(runtime.MEMORY_DOCUMENT_KEY).value);
  const original = readStored();
  assert.deepEqual(original, data);
  assert.equal(original.schemaVersion, 1);
  assert.deepEqual(original.memories[0].value, schedule.value);
  const id = data.memories[0].id;
  const update = async (snapshot, patch) => (await call('memory:update', id,
    { source: 'user_confirmed', ...patch }, consent(snapshot))).snapshot;
  const weekend = { startTime: '09:00', endTime: '11:00' };
  const split = await update(data, { value: { ...schedule.value, weekend } });
  assert.deepEqual(readStored().memories[0].value.weekend, weekend);
  assert.equal(split.generation, data.generation);
  assert.equal(split.revision, data.revision + 1);
  await assert.rejects(call('personal:proposal:apply', staged.id, [0], result.basis), /重新规划/);
  assert.equal(store.readState().events.length, 0);
  const disabled = await update(split, { enabled: false });
  assert.deepEqual(readStored().memories[0].value.weekend, weekend, 'disabling is insufficient for downgrade');
  const restored = await update(disabled, { value: schedule.value });
  assert.equal(restored.memories[0].enabled, false);
  assert.deepEqual(restored.memories[0].value, original.memories[0].value);
  assert.deepEqual(restored.memories[1], original.memories[1]);
  assert.deepEqual(readStored(), restored);
  assert.equal(Object.hasOwn(readStored().memories[0].value, 'weekend'), false);
  assert.equal(restored.memories[0].id, id);
  assert.equal(restored.revision, data.revision + 3);
});

async function focusFixture(t, window = '，09:00-11:00') {
  const f = await fixture(t);
  const id = f.data.memories.find(item => item.key === focused.key).id;
  const updated = await f.call('memory:update', id, { source: 'user_confirmed', value: 45 }, consent(f.data));
  assert.equal(updated.ok, true);
  const data = updated.snapshot;
  const readFocusPreference = async () => {
    const snapshot = (await f.call('memory:snapshot')).snapshot;
    const item = snapshot.memories.find(record => record.enabled && record.key === focused.key);
    return snapshot.enabled && item ? { minutes: item.value, basis: { preferenceId: item.id,
      generation: snapshot.generation, revision: snapshot.revision } } : null;
  };
  const opts = { ...f.config, dialogue: null, askForMissingDuration: true, readFocusPreference };
  const first = await runPlanningAgent('帮我安排2030-01-05复习' + window, opts);
  assert.equal(first.status, 'clarification', first.reply);
  const choose = (extra = {}) => runPlanningAgent('采用专注时长', { ...opts, dialogue: first.dialogue, ...extra });
  return { ...f, choose, data, id, opts };
}

for (const operation of ['disabled', 'changed', 'unchanged', 'disabled-record', 'window-changed']) {
  void test('restart rechecks the opted-in focus guard: ' + operation, async t => {
    const f = await focusFixture(t, operation === 'window-changed' ? '' : '，09:00-11:00');
    const result = proposal(await f.choose());
    assert.deepEqual(result.basis.memory, { generation: f.data.generation, revision: f.data.revision, preferenceId: f.id });
    assert.match(result.input.actions[0].note, /^Memory 偏好参考：.*专注时长/);
    const staged = await f.create(result);
    if (operation === 'disabled') assert.equal((await f.call('memory:enabled', false, consent(f.data))).ok, true);
    if (operation === 'changed') assert.equal((await f.call('memory:update', f.id, { source: 'user_confirmed', value: 20 }, consent(f.data))).ok, true);
    if (operation === 'disabled-record') assert.equal((await f.call('memory:update', f.id, { source: 'user_confirmed', enabled: false }, consent(f.data))).ok, true);
    if (operation === 'window-changed') {
      assert.match(result.input.actions[0].note, /常用规划时段/);
      const id = f.data.memories.find(item => item.key === schedule.key).id;
      assert.equal((await f.call('memory:update', id, { source: 'user_confirmed', value: { ...schedule.value, startTime: '18:00' } }, consent(f.data))).ok, true);
    }
    f.store.close();
    const restarted = f.startHost();
    await restarted.call('state:load');
    const [restored] = await restarted.call('personal:proposal:list');
    assert.equal(restored.id, staged.id);
    assert.equal(!!restored.memoryReplanRequired, operation !== 'unchanged');
    const apply = () => restarted.call('personal:proposal:apply', staged.id, [0]);
    const store = f.stores.at(-1);
    if (operation === 'unchanged') {
      await apply();
      const [event] = store.readState().events;
      assert.equal(event.startTime, '09:00');
      assert.equal(event.endTime, '09:45');
    } else {
      await assert.rejects(apply(), /重新规划/);
      assert.equal(store.readState().events.length, 0);
      assert.equal(store.getProposal(staged.id).status, 'pending');
    }
  });
}
void test('focus generation and staging reject stale versions without blocking a manual duration', async t => {
  const f = await focusFixture(t);
  let reads = 0;
  const changed = await f.choose({ readFocusPreference: async () => {
    const item = await f.opts.readFocusPreference();
    if (++reads > 1) item.basis.revision++;
    return item;
  } });
  assert.equal(changed.status, 'replan_required');
  const picked = proposal(await f.choose());
  const manual = proposal(await runPlanningAgent('帮我安排2030-01-05复习20分钟，09:00-11:00', f.opts));
  assert.equal(manual.basis.memory, undefined);
  assert.equal((await f.call('memory:enabled', false, consent(f.data))).ok, true);
  await assert.rejects(f.create(picked), /重新规划/);
  assert.equal(f.store.listProposals().length, 0);
  const saved = await f.create(manual);
  await f.call('personal:proposal:apply', saved.id, [0]);
  assert.equal(f.store.readState().events[0].endTime, '09:20');
});

test('weekend and chosen focus share a guard even with concise replies', async t => {
  const f = await focusFixture(t);
  const scheduleId = f.data.memories.find(item => item.key === schedule.key).id;
  const setWeekend = async (data, startTime) => {
    const result = await f.call('memory:update', scheduleId, { source: 'user_confirmed',
      value: { ...schedule.value, weekend: { startTime, endTime: '12:00' } } }, consent(data));
    assert.equal(result.ok, true);
    return result.snapshot;
  };
  const preferences = await setWeekend(f.data, '10:00');
  const opts = { ...f.opts, responseDetail: 'concise' };
  const question = await runPlanningAgent('帮我安排2030-01-05复习', opts);
  assert.equal(question.status, 'clarification');
  const selected = proposal(await runPlanningAgent('采用专注时长', { ...opts, dialogue: question.dialogue }));
  assert.equal(selected.input.actions[0].startTime, '10:00');
  assert.equal(selected.input.actions[0].endTime, '10:45');
  assert.match(selected.reply, /周末.*选择的专注时长/);
  assert.equal(selected.basis.memory.revision, preferences.revision);
  assert.equal(selected.basis.memory.preferenceId, f.id);
  const staged = await f.create(selected);
  await setWeekend(preferences, '11:00');
  f.store.close();
  const { call } = f.startHost();
  await call('state:load');
  const [restored] = await call('personal:proposal:list');
  assert.equal(restored.id, staged.id);
  assert.equal(restored.memoryReplanRequired, true);
  await assert.rejects(call('personal:proposal:apply', staged.id, [0]), /重新规划/);
  assert.equal(f.stores.at(-1).readState().events.length, 0);
});

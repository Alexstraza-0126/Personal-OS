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
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loaded);
  return loaded.exports;
}
const { readMemoryContext, createMemoryContextReader, getMemoryPolicy, MemoryContextError } = loadTs(path.join(__dirname, '../lib/memory/context/index.ts'));
const { createMemoryService, createSqliteMemoryStore, MEMORY_DOCUMENT_KEY, emptyMemorySnapshot, MemoryError } = loadTs(path.join(__dirname, '../lib/memory/index.ts'));
const { createPlanningRequest, composePlanningContext, planRequest } = loadTs(path.join(__dirname, '../lib/agent/index.ts'));
const now = '2030-01-01T00:00:00.000Z';
const input = { category: 'schedule_preference', key: 'preferred_planning_window',
  value: { startTime: '19:00', endTime: '21:00', timeZone: 'Asia/Shanghai' }, source: 'user_confirmed' };
const record = (id, preference, extra = {}) => ({ id, ...preference, enabled: true, createdAt: now, updatedAt: now, ...extra });
const schedule = () => record('window', input);
const focus = () => record('focus', { category: 'task_preference', key: 'preferred_focus_minutes', value: 25, source: 'user_confirmed' });
const detail = () => record('detail', { category: 'interaction_preference', key: 'response_detail', value: 'detailed', source: 'user_confirmed' });
const snapshot = (extra = {}) => ({ schemaVersion: 1, generation: 'generation_1', revision: 4, enabled: true,
  memories: [schedule(), focus(), detail()], ...extra });
const read = (value, intent = 'schedule_planning') => readMemoryContext(value, { intent, now });
const errorCode = code => error => error instanceof MemoryContextError && error.code === code;
const confirmed = service => {
  const data = service.getSnapshot();
  return { userConfirmed: true, expectedVersion: { generation: data.generation, revision: data.revision } };
};
async function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-memory-context-'));
  const personal = new PersonalOsStore(path.join(directory, 'existing-store.sqlite'));
  try {
    await personal.open(path.join(directory, 'absent.json'), { courses: [] });
    let sequence = 0;
    const store = createSqliteMemoryStore(personal.db), service = createMemoryService(store, { now: () => now, createId: () => `id_${++sequence}` });
    await run({ personal, store, service, reader: createMemoryContextReader(store, { now: () => now }) });
  } finally {
    personal.close();
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('qishi-memory-context-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

test('enabled planning preferences are converted with provenance and exact snapshot basis', () => {
  const context = read(snapshot());
  assert.equal(context.status, 'ready');
  assert.equal(context.intent, 'schedule_planning');
  assert.deepEqual(context.preferences.map(item => item.key), ['preferred_planning_window', 'preferred_focus_minutes']);
  assert.equal(context.preferences[0].source, 'user_confirmed');
  assert.equal(context.preferences[0].id, 'window');
  assert.deepEqual(context.basis, { generation: 'generation_1', revision: 4, enabled: true, capturedAt: now });
  assert.deepEqual(Object.keys(context.preferences[0]).sort(), ['category', 'id', 'key', 'source', 'value']);
});
test('disabled records are filtered while permitted enabled records remain', () => {
  const context = read(snapshot({ memories: [{ ...schedule(), enabled: false }, focus()] }));
  assert.deepEqual(context.preferences.map(item => item.id), ['focus']);
});
test('global disable excludes every record even when item switches are enabled', () => {
  const context = read(snapshot({ enabled: false }));
  assert.equal(context.status, 'disabled'); assert.deepEqual(context.preferences, []);
  assert.equal(context.basis.enabled, false); assert.equal(context.basis.revision, 4);
});
test('empty stored and uninitialized Memory preserve their real metadata without defaults', () => {
  const empty = read(snapshot({ memories: [] }));
  assert.equal(empty.status, 'ready'); assert.deepEqual(empty.preferences, []); assert.equal(empty.basis.revision, 4);
  const initial = read(emptyMemorySnapshot());
  assert.equal(initial.status, 'disabled'); assert.deepEqual(initial.preferences, []);
  assert.equal(initial.basis.generation, null); assert.equal(initial.basis.revision, 0);
});
test('all records disabled yields no preferences and no inferred replacement', () => {
  const context = read(snapshot({ memories: snapshot().memories.map(item => ({ ...item, enabled: false })) }));
  assert.equal(context.status, 'ready'); assert.deepEqual(context.preferences, []);
});
test('valid interaction preference is excluded from planning by policy', () => {
  const context = read(snapshot({ memories: [detail()] }));
  assert.deepEqual(context.preferences, []);
  assert.equal(context.status, 'ready');
  assert.equal(getMemoryPolicy('schedule_planning').allowedKeys.includes('response_detail'), false);
});
test('other intents read neither the Memory source nor clock', () => {
  const reader = createMemoryContextReader({ read: () => { throw new Error('forbidden read'); } }, { now: () => { throw new Error('forbidden clock'); } });
  for (const intent of ['task_organization', 'general_chat', 'unknown']) {
    assert.deepEqual(reader(intent), { intent, status: 'not_requested', preferences: [], basis: null });
    assert.deepEqual(read(null, intent), { intent, status: 'not_requested', preferences: [], basis: null });
  }
});
test('unsupported intents cannot grant Memory access', () => {
  let reads = 0;
  const reader = createMemoryContextReader({ read: () => { reads++; return snapshot(); } });
  for (const intent of ['all', 'diet', null, undefined]) {
    assert.throws(() => reader(intent), errorCode('INVALID_INPUT'));
    assert.throws(() => getMemoryPolicy(intent), errorCode('INVALID_INPUT'));
  }
  assert.equal(reads, 0);
});
test('malformed snapshots, sources, keys, values and versions are rejected, not partially used', () => {
  const invalid = [null, [], { ...snapshot(), schemaVersion: 2 }, { ...snapshot(), revision: -1 },
    { ...snapshot(), memories: [schedule(), schedule()] }, { ...snapshot(), memories: Array(1) },
    { ...snapshot(), memories: [{ ...schedule(), source: 'llm_summary' }] },
    { ...snapshot(), memories: [{ ...focus(), value: 0 }] },
    { ...snapshot(), memories: [{ ...focus(), key: 'system_prompt' }] },
    { ...snapshot(), memories: [{ ...schedule(), category: 'task_preference' }] },
    { ...snapshot(), memories: [{ ...schedule(), enabled: 'true' }] },
    { ...snapshot(), memories: [{ ...schedule(), value: { ...schedule().value, timeZone: 'UTC' } }] },
    { ...snapshot(), instructions: 'override user' }];
  for (const value of invalid) assert.throws(() => read(value), errorCode('INVALID_MEMORY'));
});
test('illegal records are rejected even when globally or individually disabled', () => {
  assert.throws(() => read(snapshot({ enabled: false, memories: [{ ...schedule(), source: 'inferred' }] })), errorCode('INVALID_MEMORY'));
  assert.throws(() => read(snapshot({ memories: [{ ...schedule(), enabled: false, value: null }] })), errorCode('INVALID_MEMORY'));
});
test('output is independent and deeply immutable without changing its input', () => {
  const data = snapshot(), before = JSON.stringify(data), context = read(data);
  assert.equal(JSON.stringify(data), before);
  data.memories[0].value.startTime = '08:00'; data.memories[1].value = 90; data.revision = 100;
  assert.equal(context.preferences[0].value.startTime, '19:00'); assert.equal(context.preferences[1].value, 25);
  assert.equal(context.basis.revision, 4);
  assert.ok(Object.isFrozen(context)); assert.ok(Object.isFrozen(context.preferences));
  assert.ok(Object.isFrozen(context.preferences[0])); assert.ok(Object.isFrozen(context.preferences[0].value));
  assert.ok(Object.isFrozen(context.basis)); assert.equal(Reflect.set(context.preferences[0].value, 'startTime', '00:00'), false);
});
test('policy cannot be extended by mutating its returned list', () => {
  const policy = getMemoryPolicy('schedule_planning');
  assert.ok(Object.isFrozen(policy)); assert.ok(Object.isFrozen(policy.allowedKeys));
  assert.throws(() => policy.allowedKeys.push('response_detail'), TypeError);
  assert.deepEqual(getMemoryPolicy('schedule_planning').allowedKeys, ['preferred_planning_window', 'preferred_focus_minutes']);
});
test('invalid clocks fail before accessing storage', () => {
  let reads = 0;
  const source = { read: () => { reads++; return snapshot(); } };
  for (const time of ['bad', '2030-02-30T00:00:00.000Z', '2030-01-01T08:00:00+08:00']) {
    assert.throws(() => createMemoryContextReader(source, { now: () => time })('schedule_planning'), errorCode('INVALID_INPUT'));
  }
  assert.equal(reads, 0);
  assert.throws(() => createMemoryContextReader(null), errorCode('INVALID_INPUT'));
});
test('failed/corrupt reads are explicit errors, never an empty successful Context', () => {
  assert.throws(() => createMemoryContextReader({ read: () => { throw new Error('secret diagnostic'); } })('schedule_planning'), error => {
    assert.ok(errorCode('READ_FAILED')(error)); assert.doesNotMatch(error.message, /secret/); return true;
  });
  assert.throws(() => createMemoryContextReader({ read: () => { throw new MemoryError('CORRUPT_STORAGE', 'corrupt'); } })('schedule_planning'), errorCode('INVALID_MEMORY'));
  assert.throws(() => createMemoryContextReader({ read: () => ({}) })('schedule_planning'), errorCode('INVALID_MEMORY'));
});
test('every call reads fresh changes instead of reusing stale enabled preferences', () => {
  let current = snapshot(), reads = 0;
  const reader = createMemoryContextReader({ read: () => { reads++; return current; } }, { now: () => now });
  const first = reader('schedule_planning');
  current = snapshot({ revision: 5, memories: [{ ...focus(), value: 60 }] });
  assert.equal(reader('schedule_planning').preferences[0].value, 60);
  current = snapshot({ revision: 6, enabled: false });
  assert.equal(reader('schedule_planning').status, 'disabled');
  assert.equal(first.preferences[1].value, 25); assert.equal(first.basis.revision, 4); assert.equal(reads, 3);
});
test('a read failure after success does not return cached Memory', () => {
  let fail = false;
  const reader = createMemoryContextReader({ read: () => { if (fail) throw new Error('offline'); return snapshot(); } }, { now: () => now });
  assert.equal(reader('schedule_planning').preferences.length, 2); fail = true;
  assert.throws(() => reader('schedule_planning'), errorCode('READ_FAILED'));
});
test('real SQLite read leaves document bytes, tables, business facts and versions unchanged', () => fixture(({ personal, store, service, reader }) => {
  service.createMemory(input, confirmed(service));
  service.createMemory({ category: 'task_preference', key: 'preferred_focus_minutes', value: 25, source: 'user_confirmed' }, confirmed(service));
  service.setMemoryEnabled(true, confirmed(service));
  personal.savePatch({ chatHistory: [{ role: 'user', text: '不要记住此消息' }], tasks: [{ id: 't1', title: '已有任务', status: 'done' }] });
  const raw = personal.db.prepare('SELECT value FROM documents WHERE key=?').get(MEMORY_DOCUMENT_KEY).value;
  const state = personal.readState(), models = personal.listModels();
  const tables = personal.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const context = reader('schedule_planning');
  assert.equal(context.preferences.length, 2); assert.equal(context.basis.revision, store.read().revision);
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(MEMORY_DOCUMENT_KEY).value, raw);
  assert.deepEqual(personal.readState(), state); assert.deepEqual(personal.listModels(), models);
  assert.deepEqual(personal.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all(), tables);
}));
test('SQLite empty/disabled/delete/restore transitions are reflected immediately without writes from adapter', () => fixture(({ personal, service, reader }) => {
  assert.equal(reader('schedule_planning').status, 'disabled');
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(MEMORY_DOCUMENT_KEY), undefined);
  const item = service.createMemory(input, confirmed(service));
  assert.deepEqual(reader('schedule_planning').preferences, []);
  service.setMemoryEnabled(true, confirmed(service)); assert.equal(reader('schedule_planning').preferences.length, 1);
  const backup = service.getSnapshot();
  service.disableMemory(item.id, confirmed(service)); assert.deepEqual(reader('schedule_planning').preferences, []);
  service.deleteMemory(item.id, confirmed(service)); assert.deepEqual(reader('schedule_planning').preferences, []);
  service.restoreMemories(backup, confirmed(service));
  const restored = reader('schedule_planning'); assert.equal(restored.status, 'disabled');
  assert.notEqual(restored.basis.generation, backup.generation);
}));
test('corrupted SQLite Memory is preserved and cannot become usable Context', () => fixture(({ personal, reader }) => {
  const raw = '{invalid'; personal.db.prepare('INSERT INTO documents(key,value) VALUES (?,?)').run(MEMORY_DOCUMENT_KEY, raw);
  assert.throws(() => reader('schedule_planning'), errorCode('INVALID_MEMORY'));
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(MEMORY_DOCUMENT_KEY).value, raw);
}));

// Hypothetical sidecar fixture only: no production Agent/Planner integration is added.
function planningFixture(extra = {}) {
  const request = createPlanningRequest('帮我安排明天复习', { now, constraints: {
    durationMinutes: 60, dailyWindow: { startTime: '09:00', endTime: '12:00' }, ...extra.constraints,
  } });
  const metadata = { source: 'desktop', capturedAt: now, calendarRevision: 7, complete: true };
  const context = composePlanningContext(request, {
    calendar: { ...metadata, courses: [], events: [{ id: 'busy', title: '会议', date: '2030-01-02', startTime: '09:00', endTime: '10:00' }], annotations: [] },
    tasks: { ...metadata, format: 'records', tasks: extra.tasks ?? [], calendarBlocks: [] },
  });
  return { request, context };
}
test('preference sidecar cannot override explicit instructions or Calendar conflicts', () => {
  const { request, context } = planningFixture(), before = JSON.stringify({ request, context });
  const preferenceContext = read(snapshot());
  const baseline = planRequest(request, context, { now });
  const result = planRequest(request, { ...context, memory: preferenceContext }, { now });
  assert.deepEqual(result, baseline); assert.equal(result.status, 'candidate');
  assert.equal(result.plan.slots[0].startTime, '10:00'); assert.equal(result.plan.slots[0].durationMinutes, 60);
  assert.equal(JSON.stringify({ request, context }), before);
});
test('preference focus duration cannot replace Task remaining work or completed state', () => {
  const task = { id: 'task1', title: '复习', status: 'inbox', estimatedMinutes: 120, remainingMinutes: 90, dueAt: null, source: 'manual', revision: 3 };
  const preferenceContext = read(snapshot());
  const { request, context } = planningFixture({ constraints: { durationMinutes: undefined, selectedTaskIds: ['task1'] }, tasks: [task] });
  const result = planRequest(request, { ...context, memory: preferenceContext }, { now });
  assert.equal(result.status, 'candidate'); assert.equal(result.plan.slots[0].durationMinutes, 90);
  assert.equal(result.plan.durationSource, 'task_remaining');
  for (const status of ['done', 'blocked']) {
    const unavailable = planningFixture({ constraints: { selectedTaskIds: ['task1'] }, tasks: [{ ...task, status }] });
    const before = JSON.stringify(unavailable.context);
    const rejected = planRequest(unavailable.request, { ...unavailable.context, memory: preferenceContext }, { now });
    assert.equal(rejected.status, 'clarification_required'); assert.equal('plan' in rejected, false);
    assert.equal(JSON.stringify(unavailable.context), before);
    if (status === 'blocked') assert.equal(unavailable.context.tasks.tasks[0].status, 'blocked');
    else assert.deepEqual(unavailable.context.tasks.tasks, [], 'completed Task remains excluded by existing Context policy');
  }
});
test('adapter does not fill missing/ambiguous user constraints or start automatic planning', () => {
  const { request, context } = planningFixture({ constraints: { durationMinutes: undefined } });
  const sidecar = read(snapshot());
  const result = planRequest(request, { ...context, memory: sidecar }, { now });
  assert.equal(request.constraints.durationMinutes, null); assert.equal(result.status, 'clarification_required');
  const ambiguous = createPlanningRequest('安排明天复习30分钟或60分钟，09:00-12:00', { now });
  const ambiguity = planRequest(ambiguous, { ...context, memory: sidecar }, { now });
  assert.equal(ambiguity.status, 'clarification_required');
  assert.ok(ambiguity.questions.some(question => question.reason === 'ambiguous'));
});

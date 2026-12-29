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
const core = loadTs(path.join(__dirname, '../lib/agent/proactive/index.ts'));
const { detectDailyPlanning, generateDailyPlanningSuggestion } = loadTs(path.join(__dirname, '../lib/agent/proactive/daily-planning/index.ts'));
const { generateTaskRiskSuggestions } = loadTs(path.join(__dirname, '../lib/agent/proactive/task-risk/index.ts'));
const { readTaskContext } = loadTs(path.join(__dirname, '../lib/agent/task-read-adapter.ts'));
const { readCalendarContext } = loadTs(path.join(__dirname, '../lib/agent/calendar-read-adapter.ts'));
const now = '2030-01-01T00:00:00.000Z';
const localDate = clock => new Date(Date.parse(clock) + 8 * 3600000).toISOString().slice(0, 10);
const policy = { enabled: true, scenarios: { task_risk: false, daily_planning: true, goal_review: false }, cooldownMinutes: 1440 };
const snapshot = (clock = now, extra = {}) => ({ ...core.emptySuggestionSnapshot(), generation: 'pure_fixture', revision: 1,
  lastMutationAt: new Date(clock).toISOString(), policy, ...extra });
const task = extra => ({ id: 't1', title: 'PRIVATE_TASK_TITLE', status: 'inbox', estimatedMinutes: null, remainingMinutes: null,
  dueAt: null, source: 'manual', revision: 1, calendarBlockIds: [], legacyScheduledEventId: null, ...extra });
const taskContext = (tasks = [], clock = now, extra = {}) => ({ source: 'desktop', format: 'records', capturedAt: new Date(clock).toISOString(), calendarRevision: 1,
  complete: true, timeZone: 'Asia/Shanghai', tasks, totalMatching: tasks.length, truncated: false, ...extra });
const event = (clock = now, extra = {}) => ({ id: 'e1', title: 'PRIVATE_EVENT_TITLE', kind: 'event', courseId: null, taskId: null, revision: 1,
  fixed: false, completed: false, blocksTime: true, date: localDate(clock), endDate: localDate(clock), startTime: '09:00', endTime: '10:00',
  startAt: `${localDate(clock)}T01:00:00.000Z`, endAt: `${localDate(clock)}T02:00:00.000Z`, ...extra });
const calendarContext = (events = [], clock = now, extra = {}) => ({ source: 'desktop', capturedAt: new Date(clock).toISOString(), calendarRevision: 1,
  complete: true, timeZone: 'Asia/Shanghai', range: { startDate: localDate(clock), endDate: localDate(clock) }, events, ...extra });
const context = (tasks = [], events = [], clock = now) => ({ tasks: taskContext(tasks, clock), calendar: calendarContext(events, clock) });
const detect = (value, clock = now, state = snapshot(clock)) => detectDailyPlanning(value, { snapshot: state, now: clock });
const candidate = (value, clock = now) => { const result = detect(value, clock); assert.equal(result.status, 'ready'); return result.candidate; };
const confirmed = service => { const state = service.getSnapshot(); return { userConfirmed: true,
  expectedVersion: { generation: state.generation, revision: state.revision } }; };
const enabled = service => service.updatePolicy({ enabled: true, scenarios: { daily_planning: true } }, confirmed(service));
const errorCode = code => error => error.code === code;
async function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-daily-planning-'));
  const filename = path.join(directory, 'existing-personal-os.sqlite'), personal = new PersonalOsStore(filename);
  let clock = now, sequence = 0;
  const options = { now: () => clock, createId: () => `daily_${++sequence}` };
  try {
    await personal.open(path.join(directory, 'absent-legacy.json'), { courses: [] });
    const store = core.createSqliteSuggestionStore(personal.db), service = core.createSuggestionService(store, options);
    await run({ personal, store, service, options, filename, directory, setClock: value => { clock = value; } });
  } finally {
    personal.close(); const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith('qishi-daily-planning-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

test('unfinished Task creates a factual invitation with required fields and day-end expiry', () => {
  const value = candidate(context([task()]));
  assert.equal(value.type, 'daily_planning'); assert.equal(value.localDate, '2030-01-01');
  assert.equal(value.dedupeKey, 'daily-planning:2030-01-01'); assert.equal(value.topicKey, 'daily-planning'); assert.equal(value.episodeKey, '2030-01-01');
  assert.equal(value.priority, 'information'); assert.equal(value.expiresAt, '2030-01-01T16:00:00.000Z');
  assert.match(value.title, /规划邀请/); assert.match(value.description, /未完成待办/);
  assert.equal(value.dailyPlanningBasis.unfinishedTaskCount, 1); assert.equal(value.dailyPlanningBasis.todayEventCount, 0);
});
test('Calendar-only evidence creates without inventing any Task facts', () => {
  const value = candidate({ tasks: null, calendar: calendarContext([event()]) });
  assert.match(value.description, /今天有日程安排/); assert.doesNotMatch(value.description, /未完成待办/);
  assert.equal(value.dailyPlanningBasis.unfinishedTaskCount, null); assert.equal(value.dailyPlanningBasis.nearDeadlineTaskCount, null);
  assert.equal(value.dailyPlanningBasis.todayEventCount, 1);
});
test('Task-only authorized Context works without reading Calendar', () => {
  const value = candidate({ tasks: taskContext([task()]), calendar: null });
  assert.equal(value.dailyPlanningBasis.todayEventCount, null);
});
test('near-deadline unfinished Tasks provide a reason but terminal deadlines never qualify', () => {
  const result = detect(context([task({ dueAt: '2030-01-03T00:00:00.000Z' })]));
  assert.deepEqual(result.reasons, ['unfinished_tasks', 'near_deadline_tasks']);
  for (const status of ['done', 'completed', 'cancelled']) assert.equal(detect(context([task({ status, dueAt: '2030-01-02T10:00:00.000Z' })])).status, 'no_value');
});
test('unfinished Tasks count regardless of association, blocked state or missing duration', () => {
  for (const status of ['inbox', 'ready', 'in_progress', 'blocked']) {
    candidate(context([task({ status, calendarBlockIds: null, estimatedMinutes: 'unused', remainingMinutes: { unused: true } })]));
  }
});
test('empty read date does not create; absent authorization is not a successful empty read', () => {
  assert.equal(detect(context()).status, 'no_value');
  assert.equal(detect({ tasks: null, calendar: null }).status, 'insufficient_context');
});
test('today Events include courses, travel and completed Events as requested presence facts', () => {
  for (const kind of ['course', 'event', 'travel']) candidate(context([], [event(now, { kind, completed: true, blocksTime: false })]));
});
test('today uses Beijing interval overlap including cross-midnight Events', () => {
  candidate(context([], [event(now, { startAt: '2029-12-31T15:30:00.000Z', endAt: '2029-12-31T16:30:00.000Z' })]));
  for (const entry of [
    event(now, { startAt: '2029-12-31T15:00:00.000Z', endAt: '2029-12-31T16:00:00.000Z' }),
    event(now, { startAt: '2030-01-01T16:00:00.000Z', endAt: '2030-01-01T17:00:00.000Z' }),
  ]) assert.equal(detect(context([], [entry])).status, 'no_value');
});
test('Beijing date changes at UTC 16:00 and ignores the host timezone', () => {
  const clocks = ['2029-12-31T15:59:59.999Z', '2029-12-31T16:00:00.000Z', '2030-01-01T00:00:00+08:00'];
  const values = clocks.map(clock => candidate(context([task()], [], clock), clock));
  assert.equal(values[0].dedupeKey, 'daily-planning:2029-12-31');
  assert.equal(values[1].dedupeKey, 'daily-planning:2030-01-01'); assert.equal(values[1].dedupeKey, values[2].dedupeKey);
});
test('month, year and leap-day transitions produce correct day keys and expiry', () => {
  for (const clock of ['2028-02-28T16:00:00.000Z', '2028-02-29T16:00:00.000Z', '2029-12-31T16:00:00.000Z']) {
    const value = candidate(context([task()], [], clock), clock);
    assert.equal(value.localDate, localDate(clock)); assert.equal(value.expiresAt, new Date(Date.parse(`${value.localDate}T00:00:00+08:00`) + 86400000).toISOString());
  }
});
test('disabled global or daily policy returns before Context and clock access', () => {
  let called = false; const poison = {}; Object.defineProperty(poison, 'tasks', { get() { called = true; throw new Error('read'); } });
  for (const patch of [{ ...policy, enabled: false }, { ...policy, scenarios: { ...policy.scenarios, daily_planning: false } }]) {
    const result = detectDailyPlanning(poison, { snapshot: snapshot(now, { policy: patch }), now: 'invalid-clock' });
    assert.equal(result.status, 'disabled'); assert.equal(result.candidate, null);
  }
  assert.equal(called, false);
});
test('partial, unversioned, legacy, preview and oversized Context cannot claim a blank day', () => {
  for (const patch of [{ complete: false }, { truncated: true }, { calendarRevision: null }, { format: 'legacy' }, { source: 'local-preview' }, { totalMatching: 2 }]) {
    assert.equal(detect({ tasks: taskContext([task()], now, patch), calendar: null }).status, 'insufficient_context');
  }
  assert.equal(detect(context(Array.from({ length: 101 }, (_, id) => task({ id: `t${id}` })))).status, 'insufficient_context');
  assert.equal(detect(context([], Array.from({ length: 1001 }, (_, id) => event(now, { id: `e${id}` })))).status, 'insufficient_context');
});
test('mismatched versions, capture times or Calendar range are refused', () => {
  for (const patch of [{ calendarRevision: 2 }, { capturedAt: '2029-12-31T23:59:59.999Z' }, { range: { startDate: '2030-01-02', endDate: '2030-01-02' } }]) {
    assert.equal(detect({ tasks: taskContext([task()]), calendar: calendarContext([], now, patch) }).status, 'insufficient_context');
  }
});
test('stale and future snapshots are refused with the exact 15-minute boundary allowed', () => {
  const value = context([task()]);
  assert.equal(detect(value, '2030-01-01T00:15:00.000Z').status, 'ready');
  assert.equal(detect(value, '2030-01-01T00:15:00.001Z').status, 'insufficient_context');
  assert.equal(detect({ tasks: taskContext([task()], '2030-01-01T00:00:00.001Z'), calendar: null }).status, 'insufficient_context');
});
test('bad deadlines, intervals, sparse records and getters fail closed without invocation', () => {
  for (const value of [context([task({ dueAt: 'tomorrow' })]), context([task({ status: 'unknown' })]), context([task(), task()]), context([null]),
    context([], [event(now, { endAt: '2029-12-31T00:00:00.000Z' })]), context([], [event(), event()])]) {
    assert.equal(detect(value).status, 'invalid_input');
  }
  let called = false; const value = context([task()]); Object.defineProperty(value, 'tasks', { get() { called = true; throw new Error('read'); } });
  assert.equal(detect(value).status, 'invalid_input'); assert.equal(called, false);
});
test('pure output is immutable, omits personal titles and does not claim free time or a plan', () => {
  const value = context([task()], [event()]), before = structuredClone(value), output = candidate(value);
  assert.deepEqual(value, before); assert.equal(Object.isFrozen(value), false);
  assert.ok(Object.isFrozen(output)); assert.ok(Object.isFrozen(output.dailyPlanningBasis));
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE_|taskId|actions|Memory/);
  assert.doesNotMatch(output.description, /已安排|空闲|可用\d|自动|已生成方案/);
});
test('real Context Adapters → Daily Detector → Service → SQLite save the required fields', () => fixture(({ personal, service }) => {
  personal.savePatch({ tasks: [{ id: 't1', title: 'PRIVATE_TASK', status: 'inbox' }], events: [{ id: 'e1', title: 'PRIVATE_EVENT', kind: 'event',
    date: '2030-01-01', startTime: '09:00', endTime: '10:00' }] });
  const models = personal.listModels(), state = personal.readState(), meta = { source: 'desktop', capturedAt: now, calendarRevision: models.revision, complete: true };
  const read = { tasks: readTaskContext({ ...meta, format: 'records', tasks: models.tasks, calendarBlocks: models.calendarBlocks }),
    calendar: readCalendarContext({ ...meta, courses: [], events: state.events, annotations: [] }, { startDate: '2030-01-01', endDate: '2030-01-01' }) };
  const before = personal.listModels(); enabled(service); const result = generateDailyPlanningSuggestion(read, service, now);
  assert.equal(result.status, 'created'); assert.equal(result.created.dedupeKey, 'daily-planning:2030-01-01');
  assert.equal(result.created.priority, 'information'); assert.equal(result.created.dailyPlanningBasis.todayEventCount, 1);
  assert.deepEqual(personal.listModels(), before); assert.equal(personal.db.prepare('SELECT COUNT(*) AS count FROM plan_proposals').get().count, 0);
}));
test('same-day repeat checks are suppressed before reading Context and never write again', () => fixture(({ service }) => {
  enabled(service); assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'created');
  const before = service.getSnapshot(); let called = false; const poison = {}; Object.defineProperty(poison, 'tasks', { get() { called = true; throw new Error('read'); } });
  const result = generateDailyPlanningSuggestion(poison, service, now);
  assert.equal(result.status, 'suppressed'); assert.equal(result.detection.reason, 'duplicate'); assert.equal(result.created, null);
  assert.equal(called, false); assert.deepEqual(service.getSnapshot(), before);
}));
test('empty checks consume neither today dedupe nor a storage revision', () => fixture(({ service }) => {
  enabled(service); const before = service.getSnapshot(); assert.equal(generateDailyPlanningSuggestion(context(), service, now).status, 'no_value');
  assert.deepEqual(service.getSnapshot(), before); assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'created');
}));
test('disabled policy writes no suggestion and daily/task-risk switches stay independent', () => fixture(({ personal, service }) => {
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'disabled');
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(core.SUGGESTION_DOCUMENT_KEY), undefined);
  service.updatePolicy({ enabled: true, scenarios: { task_risk: true } }, confirmed(service));
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'disabled');
  service.updatePolicy({ scenarios: { daily_planning: true } }, confirmed(service));
  generateTaskRiskSuggestions(taskContext([task({ dueAt: '2030-01-02T10:00:00.000Z' })]), service, now);
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'created');
  assert.equal(service.listSuggestions().length, 2);
}));
test('next Beijing date is eligible when the configured rolling cooldown has ended', () => fixture(({ service, setClock }) => {
  enabled(service); const first = generateDailyPlanningSuggestion(context([task()]), service, now).created;
  const next = '2030-01-02T00:00:00.000Z'; setClock(next);
  const result = generateDailyPlanningSuggestion(context([task()], [], next), service, next);
  assert.equal(result.status, 'created'); assert.equal(result.created.dedupeKey, 'daily-planning:2030-01-02'); assert.notEqual(result.created.id, first.id);
  assert.deepEqual(service.listAvailableSuggestions().map(item => item.id), [result.created.id]);
}));
test('cross-midnight within cooldown stays suppressed, with no automatic retry or wakeup', () => fixture(({ service, setClock }) => {
  const beforeMidnight = '2030-01-01T15:59:00.000Z'; setClock(beforeMidnight); enabled(service);
  generateDailyPlanningSuggestion(context([task()], [], beforeMidnight), service, beforeMidnight);
  const next = '2030-01-01T16:01:00.000Z'; setClock(next); const before = service.getSnapshot();
  const result = generateDailyPlanningSuggestion(context([task()], [], next), service, next);
  assert.equal(result.status, 'suppressed'); assert.equal(result.detection.localDate, '2030-01-02'); assert.equal(result.detection.reason, 'cooldown');
  assert.equal(result.detection.retryAt, '2030-01-02T15:59:00.000Z'); assert.deepEqual(service.getSnapshot(), before);
}));
test('zero cooldown still permits only one invitation per Beijing date', () => fixture(({ service, setClock }) => {
  enabled(service); service.updatePolicy({ cooldownMinutes: 0 }, confirmed(service));
  generateDailyPlanningSuggestion(context([task()]), service, now);
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'suppressed');
  const next = '2030-01-01T16:00:00.000Z'; setClock(next);
  assert.equal(generateDailyPlanningSuggestion(context([task()], [], next), service, next).status, 'created');
}));
test('dismissed, snoozed, accepted, expired and deleted invitations stay deduped', () => fixture(({ service }) => {
  enabled(service); const record = generateDailyPlanningSuggestion(context([task()]), service, now).created;
  const before = service.getSnapshot();
  assert.throws(() => service.updateSuggestionStatus(record.id, {
    status: 'snoozed', snoozedUntil: '2030-01-01T12:00:00.000Z',
  }, confirmed(service)), errorCode('COOLDOWN_ACTIVE'));
  assert.deepEqual(service.getSnapshot(), before);
  // Use a feasible policy to exercise the successful transition and all dedupe states.
  service.updatePolicy({ cooldownMinutes: 30 }, confirmed(service));
  service.updateSuggestionStatus(record.id, { status: 'snoozed', snoozedUntil: '2030-01-01T12:00:00.000Z' }, confirmed(service));
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'suppressed');
  service.updateSuggestionStatus(record.id, { status: 'dismissed' }, confirmed(service));
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'suppressed');
  service.updateSuggestionStatus(record.id, { status: 'expired' }, confirmed(service)); service.deleteSuggestion(record.id, confirmed(service));
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'suppressed');
}));
test('an accepted invitation and reopening cannot produce a second same-day invitation', () => fixture(async ({ personal, service, options, directory }) => {
  enabled(service); const record = generateDailyPlanningSuggestion(context([task()]), service, now).created;
  service.updateSuggestionStatus(record.id, { status: 'accepted' }, confirmed(service)); const before = service.getSnapshot();
  personal.close(); await personal.open(path.join(directory, 'absent-legacy.json'), {});
  const reopened = core.createSuggestionService(core.createSqliteSuggestionStore(personal.db), options);
  assert.deepEqual(reopened.getSnapshot(), before); assert.equal(generateDailyPlanningSuggestion(context([task()]), reopened, now).status, 'suppressed');
}));
test('deleting content and toggling policy never clear today Ledger', () => fixture(({ service }) => {
  enabled(service); const record = generateDailyPlanningSuggestion(context([task()]), service, now).created;
  service.deleteSuggestion(record.id, confirmed(service)); service.updatePolicy({ enabled: false }, confirmed(service)); service.updatePolicy({ enabled: true }, confirmed(service));
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).detection.reason, 'duplicate');
}));
test('a policy change between detecting and creating is rejected by expected revision', () => fixture(({ service }) => {
  enabled(service); const wrapper = { ...service, createSuggestion(input, options) {
    service.updatePolicy({ scenarios: { daily_planning: false } }, confirmed(service)); return service.createSuggestion(input, options);
  } };
  const result = generateDailyPlanningSuggestion(context([task()]), wrapper, now);
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'VERSION_CONFLICT'); assert.equal(service.listSuggestions().length, 0);
}));
test('independent connections cannot both create today invitation from stale snapshots', () => fixture(({ service, filename, options }) => {
  enabled(service); const { DatabaseSync } = require('node:sqlite'), connection = new DatabaseSync(filename);
  try {
    const second = core.createSuggestionService(core.createSqliteSuggestionStore(connection), options), old = confirmed(second);
    const value = detect(context([task()]), now, second.getSnapshot()).candidate;
    generateDailyPlanningSuggestion(context([task()]), service, now);
    assert.throws(() => second.createSuggestion(value, old), errorCode('VERSION_CONFLICT'));
    assert.equal(generateDailyPlanningSuggestion(context([task()]), second, now).status, 'suppressed'); assert.equal(service.listSuggestions().length, 1);
  } finally { connection.close(); }
}));
test('cross-date clock mismatches cannot save a stale-day invitation', () => fixture(({ service, setClock }) => {
  enabled(service); setClock('2030-01-01T16:00:00.000Z');
  const result = generateDailyPlanningSuggestion(context([task()]), service, now);
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'INVALID_INPUT'); assert.equal(service.listSuggestions().length, 0);
}));
test('clock rollback cannot bypass dated dedupe or rolling cooldown', () => fixture(({ service, setClock }) => {
  enabled(service); generateDailyPlanningSuggestion(context([task()]), service, now);
  const earlier = '2029-12-31T23:00:00.000Z'; setClock(earlier);
  const result = generateDailyPlanningSuggestion(context([task()], [], earlier), service, earlier);
  assert.equal(result.status, 'suppressed'); assert.equal(result.detection.reason, 'clock_rollback'); assert.equal(service.listSuggestions().length, 1);
}));
test('SQL failures roll back and a later explicit retry may create today once', () => fixture(({ personal, service, options }) => {
  enabled(service); const before = service.getSnapshot(), db = personal.db;
  const adapter = { exec: sql => db.exec(sql), prepare(sql) { const statement = db.prepare(sql); return {
    get: (...params) => statement.get(...params), run: () => { throw new Error('injected disk failure'); },
  }; } };
  const failed = core.createSuggestionService(core.createSqliteSuggestionStore(adapter), options);
  const result = generateDailyPlanningSuggestion(context([task()]), failed, now);
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'STORAGE_ERROR'); assert.equal(result.created, null); assert.deepEqual(service.getSnapshot(), before);
  assert.equal(generateDailyPlanningSuggestion(context([task()]), service, now).status, 'created');
}));
test('corrupted storage is not reset or treated as an unused date', () => fixture(({ personal, service }) => {
  const raw = '{broken'; personal.db.prepare('INSERT INTO documents(key,value) VALUES (?,?)').run(core.SUGGESTION_DOCUMENT_KEY, raw);
  const result = generateDailyPlanningSuggestion(context([task()]), service, now);
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'CORRUPT_STORAGE');
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(core.SUGGESTION_DOCUMENT_KEY).value, raw);
}));
test('Core rejects mismatched dates, keys, priority, expiry and mixed scene metadata', () => fixture(({ service }) => {
  enabled(service); const value = candidate(context([task()])), before = service.getSnapshot();
  for (const patch of [{ localDate: '2030-01-02' }, { dedupeKey: 'wrong' }, { topicKey: 'different' }, { priority: 'attention' },
    { expiresAt: '2030-01-01T17:00:00.000Z' }, { taskId: 't1' }, { dailyPlanningBasis: { ...value.dailyPlanningBasis, unfinishedTaskCount: 0 } }]) {
    assert.throws(() => service.createSuggestion({ ...value, ...patch }, confirmed(service)), errorCode('INVALID_INPUT'));
  }
  assert.deepEqual(service.getSnapshot(), before);
}));
test('Daily detection and persistence change no business, Chat, Memory or Proposal rows', () => fixture(({ personal, service }) => {
  personal.savePatch({ tasks: [{ id: 't1', title: '私人待办', status: 'inbox' }], chatHistory: [{ role: 'user', text: '原聊天' }] });
  personal.db.prepare('INSERT INTO documents(key,value) VALUES (?,?)').run('preferenceMemory', '{"enabled":false}');
  const tables = () => personal.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const rows = () => tables().map(({ name }) => ({ name, rows: name === 'documents'
    ? personal.db.prepare('SELECT * FROM documents WHERE key<>? ORDER BY key').all(core.SUGGESTION_DOCUMENT_KEY)
    : personal.db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all() }));
  const schema = tables(), before = rows(); enabled(service); generateDailyPlanningSuggestion(context([task()]), service, now);
  assert.deepEqual(tables(), schema); assert.deepEqual(rows(), before);
}));
test('Daily modules are independent of Task Risk, UI, timers, planner and execution', () => {
  const directory = path.join(__dirname, '../lib/agent/proactive/daily-planning');
  for (const filename of fs.readdirSync(directory).filter(name => name.endsWith('.ts'))) {
    const source = fs.readFileSync(path.join(directory, filename), 'utf8');
    assert.doesNotMatch(source, /setInterval\(|setTimeout\(|fetch\(|dispatch\(|\.exec\(|\.prepare\(|\.updateSuggestionStatus\(/);
    assert.doesNotMatch(source, /(?:from\s+|import\s*\(|require\s*\()\s*['"][^'"]*(?:task-risk|planner|proposal|memory|character|\/app\/)/);
  }
  const detector = fs.readFileSync(path.join(directory, 'daily-planning-detector.ts'), 'utf8');
  assert.doesNotMatch(detector, /\.getSnapshot\(|\.createSuggestion\(/);
});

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
const { detectTaskRisks, generateTaskRiskSuggestions } = loadTs(path.join(__dirname, '../lib/agent/proactive/task-risk/index.ts'));
const { readTaskContext } = loadTs(path.join(__dirname, '../lib/agent/task-read-adapter.ts'));
const now = '2030-01-01T00:00:00.000Z', deadline = '2030-01-02T10:00:00.000Z';
const policy = { enabled: true, scenarios: { task_risk: true, daily_planning: false, goal_review: false }, cooldownMinutes: 1440 };
const task = extra => ({ id: '123', title: '复习半导体物理', status: 'inbox', estimatedMinutes: null, remainingMinutes: null,
  dueAt: deadline, source: 'manual', revision: 1, calendarBlockIds: [], legacyScheduledEventId: null, ...extra });
const context = (tasks = [task()], extra = {}) => ({ source: 'desktop', format: 'records', capturedAt: now, calendarRevision: 1,
  complete: true, timeZone: 'Asia/Shanghai', tasks, totalMatching: tasks.length, truncated: false, ...extra });
const detect = (value = context(), options = {}) => detectTaskRisks(value, { policy, now, ...options });
const confirmed = service => { const snapshot = service.getSnapshot(); return { userConfirmed: true,
  expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } }; };
const enabled = service => service.updatePolicy({ enabled: true, scenarios: { task_risk: true } }, confirmed(service));
const errorCode = code => error => error.code === code;
const candidate = value => { const result = detect(value); assert.equal(result.status, 'ready'); assert.equal(result.suggestions.length, 1); return result.suggestions[0]; };
async function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-task-risk-'));
  const filename = path.join(directory, 'existing-personal-os.sqlite'), personal = new PersonalOsStore(filename);
  let clock = now, sequence = 0;
  const options = { now: () => clock, createId: () => `risk_${++sequence}` };
  try {
    await personal.open(path.join(directory, 'absent-legacy.json'), { courses: [] });
    const store = core.createSqliteSuggestionStore(personal.db), service = core.createSuggestionService(store, options);
    await run({ personal, store, service, options, filename, directory, setClock: value => { clock = value; } });
  } finally {
    personal.close();
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir())); assert.ok(path.basename(resolved).startsWith('qishi-task-risk-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

test('normal task risk carries required fields, factual basis and exact dedupe key', () => {
  const value = candidate(context());
  assert.equal(value.type, 'task_risk'); assert.equal(value.taskId, '123');
  assert.match(value.title, /复习半导体物理/); assert.match(value.description, /未发现关联日程/);
  assert.match(value.description, /2030-01-02 18:00（北京时间）/);
  assert.equal(value.priority, 'attention'); assert.equal(value.dedupeKey, `task-risk:123:${deadline}`);
  assert.equal(value.expiresAt, deadline); assert.equal(value.topicKey, 'task-risk:123'); assert.equal(value.episodeKey, deadline);
  assert.deepEqual(value.taskRiskBasis, { source: 'desktop', timeZone: 'Asia/Shanghai', capturedAt: now, calendarRevision: 1, taskRevision: 1 });
  assert.equal('actions' in value, false); assert.equal('probability' in value, false);
});
for (const status of ['done', 'completed', 'cancelled']) {
  test(`${status} task never produces a risk`, () => {
    const result = detect(context([task({ status })]));
    assert.equal(result.status, 'ready'); assert.deepEqual(result.suggestions, []);
    assert.equal(result.excluded[0].reason, status === 'cancelled' ? 'cancelled' : 'completed');
  });
}
test('nonterminal statuses including blocked follow the requested factual rule', () => {
  for (const status of ['inbox', 'ready', 'in_progress', 'blocked']) candidate(context([task({ status })]));
});
test('no deadline, empty context and linked tasks do not produce suggestions', () => {
  for (const tasks of [[], [task({ dueAt: null })], [task({ calendarBlockIds: ['block_1'] })]]) {
    const result = detect(context(tasks)); assert.equal(result.status, 'ready'); assert.deepEqual(result.suggestions, []);
  }
  assert.equal(detect(context([task({ calendarBlockIds: null })])).status, 'insufficient_context');
});
test('48-hour boundaries include exact horizon but exclude elapsed and more distant deadlines', () => {
  for (const dueAt of [now, '2029-12-31T23:59:59.999Z', '2030-01-03T00:00:00.001Z']) {
    assert.deepEqual(detect(context([task({ dueAt })])).suggestions, []);
  }
  candidate(context([task({ dueAt: '2030-01-03T00:00:00.000Z' })]));
  candidate(context([task({ dueAt: '2030-01-01T00:00:00.001Z' })]));
});
test('equivalent timezone forms normalize the same deadline and dedupe key', () => {
  const first = candidate(context([task({ dueAt: '2030-01-02T18:00:00+08:00' })]));
  const second = candidate(context([task({ dueAt: '2030-01-02T10:00:00Z' })]));
  assert.equal(first.deadline, second.deadline); assert.equal(first.dedupeKey, second.dedupeKey);
});
test('unknown, date-only and impossible deadlines are rejected without inference', () => {
  for (const dueAt of [undefined, '2030-01-02', '2030-02-30T10:00:00Z', '2030-01-02T25:00:00Z', '明天下午']) {
    const result = detect(context([task({ dueAt })])); assert.equal(result.status, 'invalid_input'); assert.deepEqual(result.suggestions, []);
  }
});
test('partial, legacy, preview and unversioned Context never become a successful no-risk check', () => {
  for (const patch of [{ complete: false }, { truncated: true }, { format: 'legacy' }, { source: 'local-preview' },
    { calendarRevision: null }, { totalMatching: 2 }]) {
    const result = detect(context([task()], patch)); assert.equal(result.status, 'insufficient_context'); assert.deepEqual(result.suggestions, []);
  }
  assert.equal(detect(context([task({ revision: null })])).status, 'insufficient_context');
});
test('stale and future capturedAt are refused while the exact freshness boundary works', () => {
  const clock = '2030-01-01T00:15:00.000Z'; candidate(context());
  assert.equal(detect(context(), { now: clock }).status, 'ready');
  assert.equal(detect(context(), { now: '2030-01-01T00:15:00.001Z' }).status, 'insufficient_context');
  assert.equal(detect(context([task()], { capturedAt: '2030-01-01T00:00:00.001Z' })).status, 'insufficient_context');
});
test('invalid tasks, duplicate references, oversized Context and getters fail closed', () => {
  for (const tasks of [[null], [task(), task()], [task({ status: 'unknown' })], [task({ calendarBlockIds: ['b', 'b'] })]]) {
    assert.equal(detect(context(tasks)).status, 'invalid_input');
  }
  assert.equal(detect(context(Array.from({ length: 101 }, (_, id) => task({ id: `task_${id}` })))).status, 'insufficient_context');
  let called = false; const value = context(); Object.defineProperty(value, 'tasks', { get() { called = true; throw new Error('get'); } });
  assert.equal(detect(value).status, 'invalid_input'); assert.equal(called, false);
});
test('disabled policy short-circuits before Task Context or clock validation', () => {
  let called = false; const poison = {}; Object.defineProperty(poison, 'tasks', { get() { called = true; throw new Error('read'); } });
  for (const disabled of [{ ...policy, enabled: false }, { ...policy, scenarios: { ...policy.scenarios, task_risk: false } }]) {
    const result = detect(poison, { policy: disabled, now: 'invalid' }); assert.equal(result.status, 'disabled'); assert.deepEqual(result.suggestions, []);
  }
  assert.equal(called, false);
});
test('pure detection does not estimate workloads, freeze inputs or depend on real wall time', () => {
  const value = context([task({ estimatedMinutes: 'not-used', remainingMinutes: { secret: true } })]), before = structuredClone(value);
  const one = candidate(value), two = candidate(value);
  assert.deepEqual(value, before); assert.deepEqual(one, two); assert.equal(Object.isFrozen(value), false);
  assert.ok(Object.isFrozen(one)); assert.ok(Object.isFrozen(one.taskRiskBasis));
  assert.equal(Reflect.set(one.taskRiskBasis, 'taskRevision', 999), false);
  assert.doesNotMatch(one.description, /分钟|概率|完成率|自动/);
});
test('display text is bounded without losing identity; keys safely support encoded IDs', () => {
  const value = candidate(context([task({ id: '任务:123', title: '🐳'.repeat(1000) })]));
  assert.ok(value.title.length <= 120); assert.equal(value.taskId, '任务:123');
  assert.equal(value.dedupeKey, `task-risk:任务:123:${deadline}`); assert.match(value.topicKey, /%/);
});
test('priority remains a fixed factual label and ordering is deterministic', () => {
  const value = context([task({ id: 'b' }), task({ id: 'a' }), task({ id: 'c', dueAt: '2030-01-02T01:00:00.000Z' })]);
  const result = detect(value); assert.deepEqual(result.suggestions.map(item => item.taskId), ['c', 'a', 'b']);
  assert.ok(result.suggestions.every(item => item.priority === 'attention'));
});
test('real Task Adapter → detector → existing service → SQLite persists complete metadata', () => fixture(({ personal, service }) => {
  personal.savePatch({ tasks: [{ id: '123', title: '复习', status: 'inbox', dueAt: deadline }], chatHistory: [{ role: 'user', text: '不会推断成偏好' }] });
  const models = personal.listModels(), meta = { source: 'desktop', capturedAt: now, calendarRevision: models.revision, complete: true };
  const read = readTaskContext({ ...meta, format: 'records', tasks: models.tasks, calendarBlocks: models.calendarBlocks }, { includeCompleted: true });
  const before = personal.listModels(); enabled(service);
  const result = generateTaskRiskSuggestions(read, service, now);
  assert.equal(result.status, 'completed'); assert.equal(result.created.length, 1);
  const record = service.listSuggestions()[0]; assert.equal(record.taskId, '123'); assert.equal(record.priority, 'attention');
  assert.equal(record.dedupeKey, `task-risk:123:${deadline}`); assert.equal(record.taskRiskBasis.taskRevision, models.tasks[0].revision);
  assert.deepEqual(personal.listModels(), before);
  assert.equal(personal.db.prepare('SELECT COUNT(*) AS count FROM plan_proposals').get().count, 0);
}));
test('repeated detection, title edits and equivalent deadline formats obey durable dedupe', () => fixture(({ service }) => {
  enabled(service); const first = generateTaskRiskSuggestions(context(), service, now); assert.equal(first.created.length, 1);
  const before = service.getSnapshot();
  const second = generateTaskRiskSuggestions(context([task({ title: '新名称', revision: 2, dueAt: '2030-01-02T18:00:00+08:00' })]), service, now);
  assert.equal(second.created.length, 0); assert.equal(second.suppressed[0].reason, 'duplicate'); assert.deepEqual(service.getSnapshot(), before);
}));
test('dismissed, snoozed, accepted and deleted suggestions are never recreated', () => fixture(({ service }) => {
  enabled(service);
  for (const [index, status] of ['dismissed', 'snoozed', 'accepted', 'deleted'].entries()) {
    const value = context([task({ id: `task_${index}` })]);
    const record = generateTaskRiskSuggestions(value, service, now).created[0];
    if (status === 'deleted') service.deleteSuggestion(record.id, confirmed(service));
    else service.updateSuggestionStatus(record.id, status === 'snoozed' ? { status, snoozedUntil: '2030-01-02T00:00:00.000Z' } : { status }, confirmed(service));
    const result = generateTaskRiskSuggestions(value, service, now); assert.equal(result.created.length, 0); assert.equal(result.suppressed[0].reason, 'duplicate');
  }
}));
test('disabled global or task-risk scenario produces no saved suggestion or document', () => fixture(({ personal, service }) => {
  assert.equal(generateTaskRiskSuggestions(context(), service, now).status, 'disabled');
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(core.SUGGESTION_DOCUMENT_KEY), undefined);
  service.updatePolicy({ enabled: true }, confirmed(service)); const before = service.getSnapshot();
  assert.equal(generateTaskRiskSuggestions(context(), service, now).status, 'disabled'); assert.deepEqual(service.getSnapshot(), before);
}));
test('deadline changes invalidate the old episode but retain cooldown and suppression', () => fixture(({ service }) => {
  enabled(service); const old = generateTaskRiskSuggestions(context(), service, now).created[0];
  const result = generateTaskRiskSuggestions(context([task({ revision: 2, dueAt: '2030-01-02T09:00:00.000Z' })]), service, now);
  assert.deepEqual(result.invalidatedIds, [old.id]); assert.equal(service.getSuggestion(old.id).status, 'expired');
  assert.equal(result.created.length, 0); assert.equal(result.suppressed[0].reason, 'cooldown');
}));
test('a new deadline after cooldown creates a new record without reviving the old one', () => fixture(({ service, setClock }) => {
  enabled(service); const old = generateTaskRiskSuggestions(context(), service, now).created[0];
  const next = '2030-01-02T00:00:00.000Z'; setClock(next);
  const result = generateTaskRiskSuggestions(context([task({ revision: 2, dueAt: '2030-01-03T10:00:00.000Z' })], { capturedAt: next }), service, next);
  assert.equal(result.created.length, 1); assert.notEqual(result.created[0].id, old.id); assert.equal(service.getSuggestion(old.id).status, 'expired');
}));
test('explicitly rechecked completed or scheduled tasks invalidate active suggestions only', () => fixture(({ service }) => {
  enabled(service);
  for (const [index, patch] of [{ status: 'done', revision: 2 }, { calendarBlockIds: ['b1'] }].entries()) {
    const value = context([task({ id: `task_${index}` })]); const old = generateTaskRiskSuggestions(value, service, now).created[0];
    const result = generateTaskRiskSuggestions(context([task({ id: `task_${index}`, ...patch })], { calendarRevision: 2 }), service, now);
    assert.equal(result.created.length, 0); assert.deepEqual(result.invalidatedIds, [old.id]);
  }
}));
test('absence in a scoped Task Context never invalidates unrelated records', () => fixture(({ service }) => {
  enabled(service); const old = generateTaskRiskSuggestions(context(), service, now).created[0];
  const before = service.getSnapshot(), result = generateTaskRiskSuggestions(context([]), service, now);
  assert.deepEqual(result.invalidatedIds, []); assert.equal(service.getSuggestion(old.id).status, 'new'); assert.deepEqual(service.getSnapshot(), before);
}));
test('stale Task or Calendar versions cannot overwrite fresher risk evidence', () => fixture(({ service }) => {
  enabled(service); generateTaskRiskSuggestions(context(), service, now); const before = service.getSnapshot();
  for (const value of [context([task({ revision: 0 })]), context([task()], { calendarRevision: 0 })]) {
    const result = generateTaskRiskSuggestions(value, service, now); assert.equal(result.status, 'error'); assert.equal(result.error.code, 'STALE_CONTEXT');
    assert.deepEqual(service.getSnapshot(), before);
  }
}));
test('policy changes between detection and save cannot bypass expected revision', () => fixture(({ service }) => {
  enabled(service); const wrapper = { ...service, createSuggestion(input, options) {
    service.updatePolicy({ enabled: false }, confirmed(service)); return service.createSuggestion(input, options);
  } };
  const result = generateTaskRiskSuggestions(context(), wrapper, now);
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'VERSION_CONFLICT'); assert.deepEqual(service.listSuggestions(), []);
}));
test('SQL save failure reports failure and leaves no suggestion or claimed success', () => fixture(({ personal, service, options }) => {
  enabled(service); const before = service.getSnapshot(), db = personal.db;
  const adapter = { exec: sql => db.exec(sql), prepare(sql) { const statement = db.prepare(sql); return {
    get: (...params) => statement.get(...params), run: () => { throw new Error('injected failure'); },
  }; } };
  const failed = core.createSuggestionService(core.createSqliteSuggestionStore(adapter), options);
  const result = generateTaskRiskSuggestions(context(), failed, now);
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'STORAGE_ERROR'); assert.deepEqual(result.created, []);
  assert.deepEqual(service.getSnapshot(), before);
}));
test('a later save failure reports earlier committed records without retrying or claiming an atomic batch', () => fixture(({ personal, service, options }) => {
  enabled(service); const db = personal.db; let writes = 0;
  const adapter = { exec: sql => db.exec(sql), prepare(sql) { const statement = db.prepare(sql); return {
    get: (...params) => statement.get(...params), run: (...params) => { if (++writes === 2) throw new Error('second write'); return statement.run(...params); },
  }; } };
  const failed = core.createSuggestionService(core.createSqliteSuggestionStore(adapter), options);
  const result = generateTaskRiskSuggestions(context([task({ id: 'a' }), task({ id: 'b' })]), failed, now);
  assert.equal(result.status, 'error'); assert.equal(result.created.length, 1); assert.equal(service.listSuggestions().length, 1); assert.equal(writes, 2);
}));
test('metadata round-trips across reopening and cannot be forged by mismatched identity', () => fixture(async ({ personal, service, options, directory }) => {
  enabled(service); generateTaskRiskSuggestions(context(), service, now); const before = service.getSnapshot();
  for (const patch of [{ taskId: 'different' }, { dedupeKey: 'wrong' }, { priority: 'certain_failure' }, { taskRiskBasis: { source: 'inferred' } }]) {
    assert.throws(() => service.createSuggestion({ ...candidate(context()), ...patch }, confirmed(service)), errorCode('INVALID_INPUT'));
  }
  personal.close(); await personal.open(path.join(directory, 'absent-legacy.json'), {});
  const reopened = core.createSuggestionService(core.createSqliteSuggestionStore(personal.db), options);
  assert.deepEqual(reopened.getSnapshot(), before); assert.equal(generateTaskRiskSuggestions(context(), reopened, now).suppressed[0].reason, 'duplicate');
}));
test('corrupt Core storage is never treated as empty or overwritten by detection', () => fixture(({ personal, service }) => {
  const raw = '{broken'; personal.db.prepare('INSERT INTO documents(key,value) VALUES (?,?)').run(core.SUGGESTION_DOCUMENT_KEY, raw);
  const result = generateTaskRiskSuggestions(context(), service, now);
  assert.equal(result.status, 'error'); assert.equal(result.error.code, 'CORRUPT_STORAGE'); assert.deepEqual(result.created, []);
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(core.SUGGESTION_DOCUMENT_KEY).value, raw);
}));
test('detection and persistence add no tables and mutate no business, Memory, Chat or Proposal facts', () => fixture(({ personal, service }) => {
  personal.savePatch({ tasks: [{ id: '123', title: '复习', status: 'inbox', dueAt: deadline }], chatHistory: [{ role: 'user', text: '原聊天' }] });
  personal.db.prepare('INSERT INTO documents(key,value) VALUES (?,?)').run('preferenceMemory', '{"enabled":false}');
  const allTables = () => personal.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const rows = () => allTables().map(({ name }) => ({ name, rows: name === 'documents'
    ? personal.db.prepare('SELECT * FROM documents WHERE key<>? ORDER BY key').all(core.SUGGESTION_DOCUMENT_KEY)
    : personal.db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all() }));
  const schema = allTables(), before = rows(); enabled(service); generateTaskRiskSuggestions(context(), service, now);
  assert.deepEqual(rows(), before); assert.deepEqual(allTables(), schema);
}));
test('detector modules have no UI, timer, notification, planner or business write integration', () => {
  const directory = path.join(__dirname, '../lib/agent/proactive/task-risk');
  for (const filename of fs.readdirSync(directory).filter(name => name.endsWith('.ts'))) {
    const source = fs.readFileSync(path.join(directory, filename), 'utf8');
    assert.doesNotMatch(source, /setInterval\(|setTimeout\(|fetch\(|dispatch\(|\.exec\(|\.prepare\(/);
    assert.doesNotMatch(source, /(?:from\s+|import\s*\(|require\s*\()\s*['"][^'"]*(?:planner|proposal|memory|character|\/app\/)/);
  }
  const detector = fs.readFileSync(path.join(directory, 'task-risk-detector.ts'), 'utf8');
  assert.doesNotMatch(detector, /\.getSnapshot\(|\.createSuggestion\(|\.updateSuggestionStatus\(/);
});

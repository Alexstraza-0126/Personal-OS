/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { test } = require('node:test'), ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} }; modules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name); const file = path.resolve(path.dirname(filename), name);
    return path.extname(file) ? require(file) : loadTs(`${file}.ts`);
  }, loaded); return loaded.exports;
}
const runtime = loadTs(path.join(__dirname, 'proactive-runtime.ts'));
const { selectSuggestions, displaySuggestionStatus } = loadTs(path.join(__dirname, '../lib/agent/proactive/experience/experience-presentation.ts'));
const { generateTaskRiskSuggestions } = loadTs(path.join(__dirname, '../lib/agent/proactive/task-risk/index.ts'));
const { generateDailyPlanningSuggestion } = loadTs(path.join(__dirname, '../lib/agent/proactive/daily-planning/index.ts'));
const checked = service => { const snapshot = service.getSnapshot(); return { userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } }; };
const task = deadline => ({ id: 't1', title: '复习半导体物理', status: 'inbox', dueAt: deadline, source: 'manual', estimatedMinutes: 30, remainingMinutes: 30, note: 'PRIVATE_NOTE' });
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-proactive-experience-'));
  const store = new PersonalOsStore(path.join(root, 'test.sqlite')); await store.open(path.join(root, 'absent.json'), { courses: [] });
  let clock = new Date().toISOString(), reads = 0, pending = false;
  const service = runtime.createSuggestionService(runtime.createSqliteSuggestionStore(store.db), { now: () => clock });
  const read = runtime.createProactiveFactReader(store.db);
  const experience = runtime.createProactiveExperience(service, (item, now) => { reads++; return read(item, now); }, () => pending, () => clock);
  t.after(() => { store.close(); assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith('qishi-proactive-experience-')); fs.rmSync(root, { recursive: true, force: true }); });
  const enable = () => service.updatePolicy({ enabled: true, scenarios: { task_risk: true, daily_planning: true } }, checked(service));
  const seed = () => {
    const deadline = new Date(Date.parse(clock) + 12 * 3600000).toISOString(); store.savePatch({ tasks: [task(deadline)] }); enable();
    const identity = { type: 'task_risk', taskId: 't1' }, context = read(identity, clock).tasks;
    const generated = generateTaskRiskSuggestions(context, service, clock); assert.equal(generated.created.length, 1);
    return generated.created[0];
  };
  return { store, service, experience, read, enable, seed, clock: () => clock, setClock: value => { clock = value; }, reads: () => reads, pending: value => { pending = value; } };
}
test('empty management remains disabled and does not initialize storage or read business data', async t => {
  const f = await fixture(t); const snapshot = f.experience.getSnapshot(); assert.equal(snapshot.policy.enabled, false); assert.deepEqual(snapshot.suggestions, []); assert.equal(f.reads(), 0);
  assert.equal(f.store.db.prepare('SELECT value FROM documents WHERE key=?').get(runtime.SUGGESTION_DOCUMENT_KEY), undefined);
});
test('created suggestion is visible with type, description, time and mapped status', async t => {
  const f = await fixture(t), item = f.seed(); assert.deepEqual(selectSuggestions(f.service.getSnapshot(), false, f.clock()), [item]);
  assert.equal(displaySuggestionStatus(item, f.clock()), 'new'); assert.equal(item.type, 'task_risk'); assert.ok(item.title && item.description && item.createdAt);
});
test('ignore hides active item, keeps history and durable dedupe', async t => {
  const f = await fixture(t), item = f.seed(); f.experience.ignore(item.id, checked(f.service));
  assert.equal(selectSuggestions(f.service.getSnapshot(), false, f.clock()).length, 0); assert.equal(selectSuggestions(f.service.getSnapshot(), true, f.clock())[0].status, 'dismissed');
  const output = generateTaskRiskSuggestions(f.read(item, f.clock()).tasks, f.service, f.clock()); assert.equal(output.created.length, 0);
});
test('daily invitations cannot offer a time beyond expiry, and shorter policy restores same ID', async t => {
  const f = await fixture(t);
  f.setClock('2030-01-01T02:00:00.000Z');
  f.enable();
  f.store.savePatch({ tasks: [task('2030-01-02T02:00:00.000Z')] });
  const item = generateDailyPlanningSuggestion(f.read({ type: 'daily_planning' }, f.clock()), f.service, f.clock()).created;
  const until = '2030-01-01T03:00:00.000Z';
  assert.throws(() => f.experience.snooze(item.id, until, checked(f.service)), /没有可用的恢复时间/);
  assert.equal(f.service.getSuggestion(item.id).status, 'new');
  f.service.updatePolicy({ cooldownMinutes: 30 }, checked(f.service));
  f.experience.snooze(item.id, until, checked(f.service));
  f.setClock(until);
  const refreshed = f.experience.refresh(checked(f.service));
  assert.equal(refreshed.suggestions[0].id, item.id);
  assert.equal(refreshed.suggestions[0].status, 'new');
  assert.equal(refreshed.ledger.length, 1);
});

test('snooze persists intent, waits for existing cooldown, refresh restores same ID only', async t => {
  const f = await fixture(t), item = f.seed(); f.service.updatePolicy({ cooldownMinutes: 60 }, checked(f.service));
  f.experience.snooze(item.id, new Date(Date.parse(f.clock()) + 30 * 60000).toISOString(), checked(f.service));
  assert.equal(f.service.getSuggestion(item.id).status, 'snoozed'); assert.equal(selectSuggestions(f.service.getSnapshot(), false, f.clock()).length, 0);
  f.setClock(new Date(Date.parse(f.clock()) + 31 * 60000).toISOString()); f.experience.refresh(checked(f.service)); assert.equal(f.service.getSuggestion(item.id).status, 'snoozed');
  f.setClock(new Date(Date.parse(f.clock()) + 30 * 60000).toISOString()); f.experience.refresh(checked(f.service)); assert.equal(f.service.getSuggestion(item.id).status, 'new'); assert.equal(f.service.listSuggestions().length, 1);
});
test('global and scenario disable hide suggestions and deny facts/handoff', async t => {
  for (const patch of [{ enabled: false }, { scenarios: { task_risk: false } }]) {
    const f = await fixture(t), item = f.seed(); f.experience.updatePolicy(patch, checked(f.service)); const reads = f.reads();
    assert.equal(selectSuggestions(f.service.getSnapshot(), false, f.clock()).length, 0);
    assert.throws(() => f.experience.preparePlanning(item.id, checked(f.service)), error => error.code === 'POLICY_DISABLED'); assert.equal(f.reads(), reads);
  }
});
test('a deferred suggestion whose Task is completed expires during explicit refresh', async t => {
  const f = await fixture(t), item = f.seed(); f.service.updatePolicy({ cooldownMinutes: 0 }, checked(f.service));
  f.experience.snooze(item.id, new Date(Date.parse(f.clock()) + 60000).toISOString(), checked(f.service));
  f.store.savePatch({ tasks: [{ ...task(item.deadline), status: 'done' }] }); f.setClock(new Date(Date.parse(f.clock()) + 120000).toISOString());
  f.experience.refresh(checked(f.service)); assert.equal(f.service.getSuggestion(item.id).status, 'expired'); assert.equal(f.service.listSuggestions().length, 1);
});
test('Policy changing during the fresh read cannot accept or hand off the old suggestion', async t => {
  const f = await fixture(t), item = f.seed();
  const raced = runtime.createProactiveExperience(f.service, (record, clock) => {
    const facts = f.read(record, clock); f.service.updatePolicy({ enabled: false }, checked(f.service)); return facts;
  }, () => false, f.clock);
  assert.throws(() => raced.preparePlanning(item.id, checked(f.service)), error => error.code === 'VERSION_CONFLICT');
  assert.equal(f.service.getSuggestion(item.id).status, 'new'); assert.equal(f.service.getPolicy().enabled, false);
});
test('start re-reads narrow facts and prepares current title with reliable ID, without a plan', async t => {
  const f = await fixture(t), item = f.seed(); f.store.savePatch({ tasks: [{ ...task(item.deadline), title: '更新后的目标' }] });
  const result = f.experience.preparePlanning(item.id, checked(f.service)); assert.equal(f.reads(), 1); assert.equal(result.draft.taskId, 't1'); assert.match(result.draft.prompt, /更新后的目标/);
  assert.equal(result.snapshot.suggestions[0].status, 'accepted'); assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM plan_proposals').get().n, 0);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM calendar_blocks').get().n, 0);
});
test('deleted, completed, linked and changed-deadline tasks cannot enter planning', async t => {
  for (const change of ['deleted', 'completed', 'linked', 'deadline']) {
    const f = await fixture(t), item = f.seed();
    if (change === 'deleted') f.store.savePatch({ tasks: [] });
    if (change === 'completed') f.store.savePatch({ tasks: [{ ...task(item.deadline), status: 'done' }] });
    if (change === 'deadline') f.store.savePatch({ tasks: [task(new Date(Date.parse(item.deadline) + 60000).toISOString())] });
    if (change === 'linked') f.store.savePatch({ events: [{ id: 'e1', taskId: 't1', title: '安排', date: '2030-01-01', startTime: '10:00', endTime: '10:30' }] });
    assert.throws(() => f.experience.preparePlanning(item.id, checked(f.service)), error => error.code === 'INVALID_TRANSITION'); assert.equal(f.service.getSuggestion(item.id).status, 'expired');
  }
});
test('pending proposal and stale confirmations stop before a business read', async t => {
  const f = await fixture(t), item = f.seed(), prior = checked(f.service); f.pending(true);
  assert.throws(() => f.experience.preparePlanning(item.id, prior), error => error.code === 'INVALID_TRANSITION'); assert.equal(f.reads(), 0);
  f.pending(false); f.experience.updatePolicy({ scenarios: { daily_planning: false } }, checked(f.service));
  assert.throws(() => f.experience.preparePlanning(item.id, prior), error => error.code === 'VERSION_CONFLICT'); assert.equal(f.reads(), 0);
});
test('UI policy cannot expand Goal Review or override cooldown; unconfirmed writes fail', async t => {
  const f = await fixture(t); for (const patch of [{ scenarios: { goal_review: true } }, { cooldownMinutes: 0 }]) assert.throws(() => f.experience.updatePolicy(patch, checked(f.service)), error => error.code === 'INVALID_INPUT');
  assert.throws(() => f.experience.updatePolicy({ enabled: true }, { ...checked(f.service), userConfirmed: false }), error => error.code === 'CONFIRMATION_REQUIRED'); assert.equal(f.reads(), 0);
});
test('Daily handoff rechecks current-day facts, passes no invented Task identity', async t => {
  const f = await fixture(t); f.enable(); f.store.savePatch({ tasks: [task(null)] });
  const context = f.read({ type: 'daily_planning' }, f.clock()); const { created } = generateDailyPlanningSuggestion(context, f.service, f.clock()); assert.ok(created);
  const result = f.experience.preparePlanning(created.id, checked(f.service)); assert.equal(result.draft.taskId, null); assert.match(result.draft.prompt, /今天/); assert.equal(f.reads(), 1);
});
test('Calendar-only invitation includes course and travel facts without reading private fields', async t => {
  const f = await fixture(t); f.enable(); const date = new Date(Date.parse(f.clock()) + 8 * 3600000).toISOString().slice(0, 10);
  f.store.savePatch({ events: [{ id: 'travel', title: 'PRIVATE_EVENT', note: 'PRIVATE_NOTE', kind: 'travel', date, startTime: '09:00', endTime: '10:00' }] });
  const facts = f.read({ type: 'daily_planning' }, f.clock()); assert.equal(facts.calendar.events[0].title, ''); assert.doesNotMatch(JSON.stringify(facts), /PRIVATE/);
  assert.ok(generateDailyPlanningSuggestion(facts, f.service, f.clock()).created);
});
test('time expiry is visible immediately and explicit refresh persists expired without reviving', async t => {
  const f = await fixture(t), item = f.seed(); f.setClock(item.expiresAt); assert.equal(displaySuggestionStatus(item, f.clock()), 'expired');
  f.experience.refresh(checked(f.service)); assert.equal(f.service.getSuggestion(item.id).status, 'expired'); assert.equal(f.reads(), 0);
});
test('resume an accepted request without rewriting the ledger or reviving completed work', async t => {
  const f = await fixture(t), item = f.seed();
  const accepted = f.experience.preparePlanning(item.id, checked(f.service));
  const again = f.experience.resumePlanning(item.id, checked(f.service));
  assert.deepEqual(again, accepted);
  assert.deepEqual(f.service.getSnapshot(), accepted.snapshot);
  f.pending(true);
  assert.throws(() => f.experience.resumePlanning(item.id, checked(f.service)), /方案/);
  f.pending(false);
  f.store.savePatch({ tasks: [{ ...task(item.deadline), status: 'done' }] });
  assert.throws(() => f.experience.resumePlanning(item.id, checked(f.service)), /已完成/);
  assert.deepEqual(f.service.getSnapshot(), accepted.snapshot);
  f.setClock(item.expiresAt);
  assert.throws(() => f.experience.resumePlanning(item.id, checked(f.service)), /不可开始处理/);
});

test('read failure or accepted-write failure cannot claim handoff success', async t => {
  const f = await fixture(t), item = f.seed(); const failing = runtime.createProactiveExperience(f.service, () => { throw new Error('READ_FAILED'); }, () => false, f.clock);
  assert.throws(() => failing.preparePlanning(item.id, checked(f.service)), /READ_FAILED/); assert.equal(f.service.getSuggestion(item.id).status, 'new');
  f.store.db.exec("CREATE TRIGGER reject_suggestion BEFORE UPDATE ON documents WHEN NEW.key='proactiveSuggestions' BEGIN SELECT RAISE(FAIL,'test'); END;");
  assert.throws(() => f.experience.preparePlanning(item.id, checked(f.service))); assert.equal(f.service.getSuggestion(item.id).status, 'new');
});
test('experience manages only its document; no Chat, Memory, business revisions or schema changes', async t => {
  const f = await fixture(t), item = f.seed(); const readRows = () => f.store.db.prepare('SELECT name,sql FROM sqlite_master WHERE type=\'table\' ORDER BY name').all().map(({ name, sql }) => ({ name, sql, rows: name === 'documents' ? f.store.db.prepare('SELECT * FROM documents WHERE key<>?').all(runtime.SUGGESTION_DOCUMENT_KEY) : f.store.db.prepare(`SELECT * FROM "${name}"`).all() }));
  const before = readRows(); f.experience.preparePlanning(item.id, checked(f.service)); assert.deepEqual(readRows(), before);
});
test('production experience contains no detector generation, timers, Planner or UI imports', () => {
  const file = fs.readFileSync(path.join(__dirname, '../modules/suggestions/experience/experience-service.ts'), 'utf8');
  assert.doesNotMatch(file, /generateTaskRiskSuggestions|generateDailyPlanningSuggestion|runPlanningAgent|setTimeout\(|setInterval\(|from ['"][^'"]*(?:planner|memory|character|components)/);
});

test('crossing the daily cooldown boundary in the write transaction leaves the snapshot unchanged', async t => {
  const f = await fixture(t);
  f.setClock('2030-01-01T02:00:00.000Z');
  f.enable();
  f.store.savePatch({ tasks: [task('2030-01-02T02:00:00.000Z')] });
  const item = generateDailyPlanningSuggestion(f.read({ type: 'daily_planning' }, f.clock()), f.service, f.clock()).created;
  f.service.updatePolicy({ cooldownMinutes: 30 }, checked(f.service));
  const before = f.service.getSnapshot();
  const experience = runtime.createProactiveExperience(f.service, f.read, () => false, () => '2030-01-01T15:29:59.999Z');
  f.setClock('2030-01-01T15:30:00.000Z');
  assert.throws(() => experience.snooze(item.id, '2030-01-01T15:31:00.000Z', checked(f.service)), /没有可用的恢复时间/);
  assert.deepEqual(f.service.getSnapshot(), before);
});

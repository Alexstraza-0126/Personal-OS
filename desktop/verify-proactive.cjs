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
    return loadTs(path.resolve(path.dirname(filename), `${name}.ts`));
  }, loaded);
  return loaded.exports;
}
const { createSuggestionService, createSqliteSuggestionStore, SUGGESTION_DOCUMENT_KEY,
  emptySuggestionSnapshot, validateSuggestionSnapshot, evaluateSuggestionPolicy } = loadTs(path.join(__dirname, '../lib/agent/proactive/index.ts'));
const first = '2030-01-01T00:00:00.000Z';
const input = extra => ({ type: 'task_risk', topicKey: 'task:t1', episodeKey: 'due:2030-01-04', title: '任务即将截止',
  description: '用户授权的数据中发现的建议记录', expiresAt: '2030-01-04T00:00:00.000Z', ...extra });
const key = value => ({ type: value.type, topicKey: value.topicKey, episodeKey: value.episodeKey });
const version = service => { const snapshot = service.getSnapshot(); return { expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } }; };
const confirmed = service => ({ ...version(service), userConfirmed: true });
const errorCode = code => error => error.code === code;
const enable = service => service.updatePolicy({ enabled: true, scenarios: { task_risk: true, daily_planning: true, goal_review: true } }, confirmed(service));
async function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-proactive-core-'));
  const filename = path.join(directory, 'existing-personal-os.sqlite'), personal = new PersonalOsStore(filename);
  let clock = first, sequence = 0;
  const options = { now: () => clock, createId: () => `suggestion_${++sequence}` };
  try {
    await personal.open(path.join(directory, 'absent-legacy.json'), { courses: [] });
    const store = createSqliteSuggestionStore(personal.db), service = createSuggestionService(store, options);
    await run({ personal, store, service, options, filename, directory, setClock: value => { clock = value; } });
  } finally {
    personal.close();
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('qishi-proactive-core-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

test('empty reads are immutable and disabled, without saving a document', () => fixture(({ personal, service }) => {
  assert.deepEqual(service.getSnapshot(), emptySuggestionSnapshot());
  assert.deepEqual(service.listSuggestions(), []); assert.deepEqual(service.listAvailableSuggestions(), []);
  assert.equal(service.getSuggestion('absent'), null);
  assert.equal(service.getPolicy().cooldownMinutes, 1440);
  assert.deepEqual(service.checkSuggestion(key(input())), { allowed: false, reason: 'global_disabled' });
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(SUGGESTION_DOCUMENT_KEY), undefined);
}));
test('global and scenario switches independently block creation inside the transaction', () => fixture(({ service }) => {
  assert.throws(() => service.createSuggestion(input(), version(service)), errorCode('POLICY_DISABLED'));
  service.updatePolicy({ enabled: true }, confirmed(service));
  assert.deepEqual(service.checkSuggestion(key(input())), { allowed: false, reason: 'scenario_disabled' });
  assert.throws(() => service.createSuggestion(input(), version(service)), errorCode('POLICY_DISABLED'));
  service.updatePolicy({ scenarios: { task_risk: true } }, confirmed(service));
  const record = service.createSuggestion(input(), version(service));
  assert.equal(record.status, 'new'); assert.equal(service.listAvailableSuggestions().length, 1);
  service.updatePolicy({ enabled: false }, confirmed(service));
  assert.deepEqual(service.listAvailableSuggestions(), []); assert.equal(service.listSuggestions().length, 1);
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'accepted' }, confirmed(service)), errorCode('POLICY_DISABLED'));
}));
test('confirmed archive frees both limits without reviving suppressed cycles', () => fixture(({ service, store, setClock }) => {
  enable(service);
  const deadline = '2030-01-04T00:00:00.000Z';
  const ledger = Array.from({ length: 1000 }, (_, i) => ({
    type: 'task_risk', topicKey: 'task-risk:' + i, episodeKey: deadline, suggestionId: 'r' + i,
    status: 'dismissed', lastActivityAt: first, snoozedUntil: null, deletedAt: i < 200 ? null : first,
  }));
  ledger[999].episodeKey = 'unknown';
  const suggestions = ledger.slice(0, 200).map(item => ({ ...input(key(item)), id: item.suggestionId,
    createdAt: first, updatedAt: first, status: item.status, snoozedUntil: null }));
  store.transact(version(service).expectedVersion, current => ({ ...current, revision: current.revision + 1, suggestions, ledger }));
  const stale = confirmed(service);
  setClock(deadline);
  assert.throws(() => service.archive(deadline, version(service)), errorCode('CONFIRMATION_REQUIRED'));
  assert.throws(() => service.archive('2030-02-01T00:00:00.000Z', stale), errorCode('CLOCK_ROLLBACK'));
  const after = service.archive(deadline, stale);
  assert.equal(after.suggestions.length, 0);
  assert.equal(after.ledger.length, 1000);
  assert.equal(after.ledger[0].lastActivityAt, first);
  assert.throws(() => service.archive(deadline, stale), errorCode('VERSION_CONFLICT'));
  const next = input({ expiresAt: '2030-03-01T00:00:00.000Z' });
  assert.throws(() => service.createSuggestion(next, version(service)), errorCode('CAPACITY_REACHED'));
  const later = '2030-02-01T00:00:00.000Z';
  setClock(later);
  const compact = service.archive(later, confirmed(service));
  assert.deepEqual(compact.ledger, [ledger[999]]);
  assert.equal(service.checkSuggestion(key(ledger[0])).reason, 'duplicate');
  assert.equal(service.archive(later, confirmed(service)).revision, compact.revision);
  assert.equal(service.createSuggestion(next, version(service)).status, 'new');
}));

test('policy and user commands require explicit confirmation without mutating data', () => fixture(({ service }) => {
  assert.throws(() => service.updatePolicy({ enabled: true }, version(service)), errorCode('CONFIRMATION_REQUIRED'));
  enable(service); const record = service.createSuggestion(input(), version(service)), before = service.getSnapshot();
  for (const action of [
    () => service.updateSuggestion(record.id, { title: '修改' }, version(service)),
    () => service.updateSuggestionStatus(record.id, { status: 'dismissed' }, version(service)),
    () => service.updateSuggestionStatus(record.id, { status: 'accepted' }, version(service)),
    () => service.deleteSuggestion(record.id, version(service)),
  ]) { assert.throws(action, errorCode('CONFIRMATION_REQUIRED')); assert.deepEqual(service.getSnapshot(), before); }
}));
test('CRUD keeps identity and expiry; deletion removes content but preserves deduplication', () => fixture(({ service, setClock }) => {
  enable(service); const record = service.createSuggestion(input(), version(service));
  setClock('2030-01-01T01:00:00.000Z');
  const updated = service.updateSuggestion(record.id, { title: '核对任务', description: '新的说明' }, confirmed(service));
  assert.equal(updated.id, record.id); assert.equal(updated.createdAt, first); assert.equal(updated.expiresAt, record.expiresAt);
  assert.equal(updated.updatedAt, '2030-01-01T01:00:00.000Z');
  assert.equal(service.getSnapshot().ledger[0].lastActivityAt, first);
  assert.deepEqual(service.getSuggestion(record.id), updated);
  service.deleteSuggestion(record.id, confirmed(service));
  assert.equal(service.getSuggestion(record.id), null); assert.deepEqual(service.listSuggestions(), []);
  assert.equal(service.getSnapshot().ledger[0].deletedAt, '2030-01-01T01:00:00.000Z');
  assert.equal(service.checkSuggestion(key(input())).reason, 'duplicate');
  assert.throws(() => service.createSuggestion(input(), version(service)), errorCode('DUPLICATE_SUGGESTION'));
}));
test('all types and query filters work without connecting a detector', () => fixture(({ service }) => {
  enable(service);
  for (const type of ['task_risk', 'daily_planning', 'goal_review']) service.createSuggestion(input({ type }), version(service));
  assert.equal(service.listSuggestions().length, 3);
  assert.equal(service.listSuggestions({ type: 'daily_planning', status: 'new' }).length, 1);
  assert.equal(service.listSuggestions({ status: 'accepted' }).length, 0);
  assert.throws(() => service.listSuggestions({ status: 'pending' }), errorCode('INVALID_INPUT'));
  assert.throws(() => service.listSuggestions({ includeChat: true }), errorCode('INVALID_INPUT'));
}));
test('duplicate key is independent of title, description, ID and cooldown', () => fixture(({ service }) => {
  enable(service); service.createSuggestion(input(), version(service));
  service.updatePolicy({ cooldownMinutes: 0 }, confirmed(service));
  assert.throws(() => service.createSuggestion(input({ title: '不同标题' }), version(service)), errorCode('DUPLICATE_SUGGESTION'));
  service.createSuggestion(input({ episodeKey: 'next-cycle' }), version(service));
  assert.equal(service.listSuggestions().length, 2);
}));
test('key tuples cannot collide through separator concatenation', () => fixture(({ service }) => {
  enable(service);
  service.createSuggestion(input({ topicKey: 'a:b', episodeKey: 'c' }), version(service));
  service.createSuggestion(input({ topicKey: 'a', episodeKey: 'b:c' }), version(service));
  assert.equal(service.listSuggestions().length, 2);
}));
test('same topic new episode observes cooldown, other topics remain eligible', () => fixture(({ service, setClock }) => {
  enable(service); service.createSuggestion(input(), version(service));
  const next = input({ episodeKey: 'next-cycle' });
  assert.deepEqual(service.checkSuggestion(key(next)), { allowed: false, reason: 'cooldown', retryAt: '2030-01-02T00:00:00.000Z' });
  assert.throws(() => service.createSuggestion(next, version(service)), errorCode('COOLDOWN_ACTIVE'));
  service.createSuggestion(input({ topicKey: 'task:t2' }), version(service));
  setClock('2030-01-01T23:59:59.999Z'); assert.equal(service.checkSuggestion(key(next)).reason, 'cooldown');
  setClock('2030-01-02T00:00:00.000Z'); assert.deepEqual(service.checkSuggestion(key(next)), { allowed: true });
  service.createSuggestion(next, version(service));
}));
test('configured cooldown persists and changes eligibility only through confirmed policy update', () => fixture(({ service, setClock }) => {
  enable(service); service.updatePolicy({ cooldownMinutes: 60 }, confirmed(service));
  service.createSuggestion(input(), version(service));
  setClock('2030-01-01T00:59:59.999Z'); assert.equal(service.checkSuggestion(key(input({ episodeKey: 'next' }))).reason, 'cooldown');
  service.updatePolicy({ cooldownMinutes: 0 }, confirmed(service));
  assert.deepEqual(service.checkSuggestion(key(input({ episodeKey: 'next' }))), { allowed: true });
  assert.equal(service.checkSuggestion(key(input())).reason, 'duplicate');
}));
test('dismissed is terminal until expiry and remains suppressed across reopen', () => fixture(async ({ personal, service, directory, options }) => {
  enable(service); const record = service.createSuggestion(input(), version(service));
  service.updateSuggestionStatus(record.id, { status: 'dismissed' }, confirmed(service));
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'new' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'accepted' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  const before = service.getSnapshot(); personal.close(); await personal.open(path.join(directory, 'absent-legacy.json'), {});
  const reopened = createSuggestionService(createSqliteSuggestionStore(personal.db), options);
  assert.deepEqual(reopened.getSnapshot(), before); assert.equal(reopened.checkSuggestion(key(input())).reason, 'duplicate');
}));
test('snooze resumes the same record only after its previously confirmed deadline', () => fixture(({ service, setClock }) => {
  enable(service); const record = service.createSuggestion(input(), version(service));
  const until = '2030-01-02T00:00:00.000Z';
  service.updateSuggestionStatus(record.id, { status: 'snoozed', snoozedUntil: until }, confirmed(service));
  assert.deepEqual(service.listAvailableSuggestions(), []);
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'new' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'accepted' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  setClock(until); assert.deepEqual(service.listAvailableSuggestions(), []);
  const resumed = service.updateSuggestionStatus(record.id, { status: 'new' }, version(service));
  assert.equal(resumed.id, record.id); assert.equal(resumed.snoozedUntil, null); assert.equal(service.listSuggestions().length, 1);
}));
test('resuming a snoozed record cannot bypass cooldown or a disabled policy', () => fixture(({ service, setClock }) => {
  enable(service); service.updatePolicy({ cooldownMinutes: 60 }, confirmed(service));
  const record = service.createSuggestion(input(), version(service));
  service.updateSuggestionStatus(record.id, { status: 'snoozed', snoozedUntil: '2030-01-01T00:30:00.000Z' }, confirmed(service));
  setClock('2030-01-01T00:30:00.000Z');
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'new' }, version(service)), errorCode('COOLDOWN_ACTIVE'));
  service.updatePolicy({ enabled: false }, confirmed(service)); setClock('2030-01-01T01:00:00.000Z');
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'new' }, version(service)), errorCode('POLICY_DISABLED'));
  service.updatePolicy({ enabled: true }, confirmed(service));
  assert.equal(service.updateSuggestionStatus(record.id, { status: 'new' }, version(service)).status, 'new');
}));
test('invalid snooze, expired edits and unrelated identity patches fail without changes', () => fixture(({ service }) => {
  enable(service); const record = service.createSuggestion(input(), version(service)), before = service.getSnapshot();
  for (const until of [first, record.expiresAt, '2030-02-30T00:00:00.000Z']) {
    assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'snoozed', snoozedUntil: until }, confirmed(service)), errorCode('INVALID_INPUT'));
  }
  for (const patch of [{ type: 'daily_planning' }, { topicKey: 'other' }, { expiresAt: '2031-01-01T00:00:00.000Z' }, {}]) {
    assert.throws(() => service.updateSuggestion(record.id, patch, confirmed(service)), errorCode('INVALID_INPUT'));
  }
  assert.deepEqual(service.getSnapshot(), before);
}));
test('accepted records only intent and cannot be revived; no Proposal is created', () => fixture(({ personal, service }) => {
  enable(service); const record = service.createSuggestion(input(), version(service));
  assert.equal(service.updateSuggestionStatus(record.id, { status: 'accepted' }, confirmed(service)).status, 'accepted');
  assert.deepEqual(service.listAvailableSuggestions(), []);
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'new' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  assert.equal(personal.db.prepare('SELECT COUNT(*) AS count FROM plan_proposals').get().count, 0);
}));
test('expiry preserves confirmed actions and cannot invent missing ones', () => fixture(({ service, setClock }) => {
  enable(service);
  for (const [index, status] of [null, 'accepted', 'dismissed', 'snoozed'].entries()) {
    const item = service.createSuggestion(input({ topicKey: 'case:' + index }), version(service));
    if (status) service.updateSuggestionStatus(item.id, status === 'snoozed'
      ? { status, snoozedUntil: '2030-01-02T00:00:00.000Z' } : { status }, confirmed(service));
  }
  setClock(input().expiresAt);
  assert.equal(service.expireSuggestions(version(service)), 4);
  assert.deepEqual(service.listSuggestions().map(record => record.lastAction), [undefined, 'accepted', 'dismissed', 'snoozed']);
  assert.ok(service.listSuggestions().every(record => record.status === 'expired'));
  assert.equal(service.getSnapshot().ledger.length, 4);
}));

test('expiry is explicit and atomic; read-only availability never exposes elapsed records', () => fixture(({ service, setClock }) => {
  enable(service); const one = service.createSuggestion(input(), version(service));
  const two = service.createSuggestion(input({ topicKey: 'task:t2' }), version(service));
  service.updateSuggestionStatus(two.id, { status: 'snoozed', snoozedUntil: '2030-01-02T00:00:00.000Z' }, confirmed(service));
  setClock(one.expiresAt); const before = service.getSnapshot();
  assert.deepEqual(service.listAvailableSuggestions(), []); assert.deepEqual(service.getSnapshot(), before);
  assert.throws(() => service.updateSuggestionStatus(one.id, { status: 'accepted' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  assert.throws(() => service.updateSuggestion(one.id, { title: '延长' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  assert.equal(service.expireSuggestions(version(service)), 2);
  assert.ok(service.listSuggestions().every(record => record.status === 'expired' && record.snoozedUntil === null));
  const revision = service.getSnapshot().revision; assert.equal(service.expireSuggestions(version(service)), 0);
  assert.equal(service.getSnapshot().revision, revision);
}));
test('explicit expiry can invalidate a record before TTL without any execution', () => fixture(({ service }) => {
  enable(service); const record = service.createSuggestion(input(), version(service));
  assert.equal(service.updateSuggestionStatus(record.id, { status: 'expired' }, version(service)).status, 'expired');
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'new' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  assert.equal(service.checkSuggestion(key(input())).reason, 'duplicate');
}));
test('automatic expiry does not restart cooldown for a different episode', () => fixture(({ service, setClock }) => {
  enable(service); const record = service.createSuggestion(input(), version(service));
  setClock(record.expiresAt); service.expireSuggestions(version(service));
  assert.equal(service.getSnapshot().ledger[0].lastActivityAt, first);
  assert.deepEqual(service.checkSuggestion(key(input({ episodeKey: 'new-deadline' }))), { allowed: true });
}));
test('disabled policy hides availability but still permits management and expiry', () => fixture(({ service }) => {
  enable(service); const record = service.createSuggestion(input(), version(service));
  service.updatePolicy({ scenarios: { task_risk: false } }, confirmed(service));
  assert.deepEqual(service.listAvailableSuggestions(), []); assert.equal(service.getSuggestion(record.id).status, 'new');
  service.updateSuggestionStatus(record.id, { status: 'dismissed' }, confirmed(service));
  service.deleteSuggestion(record.id, confirmed(service)); assert.equal(service.getSuggestion(record.id), null);
}));
test('no-op writes do not initialize storage or advance revision', () => fixture(({ personal, service }) => {
  service.updatePolicy({ enabled: false }, confirmed(service)); assert.equal(service.expireSuggestions(version(service)), 0);
  assert.equal(service.getSnapshot().revision, 0);
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(SUGGESTION_DOCUMENT_KEY), undefined);
  enable(service); const record = service.createSuggestion(input(), version(service)), before = service.getSnapshot();
  service.updateSuggestion(record.id, { title: record.title }, confirmed(service)); assert.deepEqual(service.getSnapshot(), before);
}));
test('malformed inputs and unknown fields cannot write executable or inferred data', () => fixture(({ service }) => {
  enable(service); const before = service.getSnapshot();
  for (const patch of [{ type: 'unknown' }, { title: '' }, { title: 'a\u0000b' }, { title: 'x'.repeat(121) }, { description: 'x'.repeat(1201) },
    { topicKey: '../ with spaces' }, { expiresAt: first }, { expiresAt: '2030-02-30T00:00:00.000Z' },
    { status: 'accepted' }, { actions: [{ type: 'upsert' }] }, { memory: 'inferred' }]) {
    assert.throws(() => service.createSuggestion(input(patch), version(service)), errorCode('INVALID_INPUT'));
  }
  for (const patch of [{ cooldownMinutes: -1 }, { cooldownMinutes: 0.5 }, { cooldownMinutes: 43201 }, { enabled: 'yes' },
    { scenarios: { unknown: true } }, { scopes: ['chat'] }, {}]) {
    assert.throws(() => service.updatePolicy(patch, confirmed(service)), errorCode('INVALID_INPUT'));
  }
  assert.deepEqual(service.getSnapshot(), before);
}));
test('getters and non-plain input objects are rejected without invoking them', () => fixture(({ service }) => {
  enable(service); let invoked = false;
  const value = { ...input() }; Object.defineProperty(value, 'title', { get() { invoked = true; return '标题'; }, enumerable: true });
  assert.throws(() => service.createSuggestion(value, version(service)), errorCode('INVALID_INPUT')); assert.equal(invoked, false);
  assert.throws(() => service.createSuggestion(Object.create(input()), version(service)), errorCode('INVALID_INPUT'));
}));
test('missing records, duplicate generated IDs and invalid status patches fail safely', () => fixture(({ service, store, options }) => {
  enable(service); const record = service.createSuggestion(input(), version(service));
  assert.throws(() => service.deleteSuggestion('missing', confirmed(service)), errorCode('NOT_FOUND'));
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'new' }, confirmed(service)), errorCode('INVALID_TRANSITION'));
  assert.throws(() => service.updateSuggestionStatus(record.id, { status: 'dismissed', snoozedUntil: first }, confirmed(service)), errorCode('INVALID_INPUT'));
  const duplicateId = createSuggestionService(store, { ...options, createId: () => record.id });
  assert.throws(() => duplicateId.createSuggestion(input({ topicKey: 'task:t2' }), version(duplicateId)), errorCode('DUPLICATE_SUGGESTION'));
  assert.equal(service.listSuggestions().length, 1);
}));
test('clock rollback cannot bypass cooldown, expose records or mutate saved data', () => fixture(({ service, setClock }) => {
  enable(service); service.createSuggestion(input(), version(service)); const before = service.getSnapshot();
  setClock('2029-12-31T23:59:59.999Z');
  assert.equal(service.checkSuggestion(key(input({ episodeKey: 'next' }))).reason, 'clock_rollback');
  assert.deepEqual(service.listAvailableSuggestions(), []);
  assert.throws(() => service.createSuggestion(input({ topicKey: 'task:t2' }), version(service)), errorCode('CLOCK_ROLLBACK'));
  assert.deepEqual(service.getSnapshot(), before);
}));
test('clock rollback never prevents explicitly disabling global or scenario policy', () => fixture(({ service, setClock }) => {
  enable(service); service.createSuggestion(input(), version(service));
  setClock('2029-12-31T00:00:00.000Z');
  service.updatePolicy({ scenarios: { task_risk: false } }, confirmed(service));
  assert.equal(service.getPolicy().scenarios.task_risk, false);
  service.updatePolicy({ enabled: false }, confirmed(service));
  assert.equal(service.getPolicy().enabled, false); assert.equal(service.getSnapshot().lastMutationAt, first);
  assert.deepEqual(service.listAvailableSuggestions(), []);
  assert.throws(() => service.updatePolicy({ enabled: true }, confirmed(service)), errorCode('CLOCK_ROLLBACK'));
}));
test('immutable return values cannot alter policy, records or suppression', () => fixture(({ service }) => {
  enable(service); const source = input(), record = service.createSuggestion(source, version(service)); source.title = '外部修改';
  const snapshot = service.getSnapshot();
  for (const value of [record, snapshot, snapshot.policy, snapshot.policy.scenarios, snapshot.suggestions, snapshot.ledger, snapshot.ledger[0]]) assert.ok(Object.isFrozen(value));
  assert.equal(Reflect.set(snapshot.policy.scenarios, 'task_risk', false), false);
  assert.equal(Reflect.set(record, 'title', '修改'), false); assert.equal(service.getSuggestion(record.id).title, '任务即将截止');
}));
test('stale versions cannot overwrite records or policy across independent connections', () => fixture(({ personal, service, filename, options }) => {
  const { DatabaseSync } = require('node:sqlite'), connection = new DatabaseSync(filename);
  try {
    const second = createSuggestionService(createSqliteSuggestionStore(connection), options), stale = confirmed(second);
    enable(service); assert.throws(() => second.updatePolicy({ enabled: false }, stale), errorCode('VERSION_CONFLICT'));
    const old = version(second); service.createSuggestion(input(), version(service));
    assert.throws(() => second.createSuggestion(input(), old), errorCode('VERSION_CONFLICT'));
    assert.throws(() => second.createSuggestion(input(), version(second)), errorCode('DUPLICATE_SUGGESTION'));
    assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(SUGGESTION_DOCUMENT_KEY) !== undefined, true);
  } finally { connection.close(); }
}));
test('reopening keeps policy, cooldown, snooze and deleted deduplication records', () => fixture(async ({ personal, service, directory, options }) => {
  enable(service); const one = service.createSuggestion(input(), version(service));
  const two = service.createSuggestion(input({ topicKey: 'task:t2' }), version(service));
  service.updateSuggestionStatus(one.id, { status: 'snoozed', snoozedUntil: '2030-01-02T00:00:00.000Z' }, confirmed(service));
  service.deleteSuggestion(two.id, confirmed(service)); const before = service.getSnapshot();
  personal.close(); await personal.open(path.join(directory, 'absent-legacy.json'), {});
  const reopened = createSuggestionService(createSqliteSuggestionStore(personal.db), options);
  assert.deepEqual(reopened.getSnapshot(), before);
  assert.equal(reopened.checkSuggestion(key(input({ topicKey: 'task:t2' }))).reason, 'duplicate');
  assert.equal(reopened.checkSuggestion(key(input({ episodeKey: 'next' }))).reason, 'cooldown');
}));
test('corrupt storage does not become empty data and is never overwritten', () => fixture(({ personal, service }) => {
  for (const raw of ['{broken', 'null', JSON.stringify({ ...emptySuggestionSnapshot(), schemaVersion: 2 })]) {
    personal.db.prepare('INSERT INTO documents(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(SUGGESTION_DOCUMENT_KEY, raw);
    assert.throws(() => service.getSnapshot(), errorCode('CORRUPT_STORAGE'));
    assert.throws(() => service.updatePolicy({ enabled: true }, { expectedVersion: { generation: null, revision: 0 }, userConfirmed: true }), errorCode('CORRUPT_STORAGE'));
    assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(SUGGESTION_DOCUMENT_KEY).value, raw);
  }
}));
test('inconsistent snapshot references and duplicate ledgers are rejected', () => fixture(({ service }) => {
  enable(service); service.createSuggestion(input(), version(service)); const before = service.getSnapshot();
  for (const patch of [{ ledger: [] }, { suggestions: [] }, { ledger: [...before.ledger, ...before.ledger] },
    { ledger: [{ ...before.ledger[0], status: 'dismissed' }] }, { generation: null, revision: 0 },
    { suggestions: Array(1) }, { lastMutationAt: '2029-01-01T00:00:00.000Z' }]) {
    assert.throws(() => validateSuggestionSnapshot({ ...before, ...patch }), errorCode('INVALID_INPUT'));
  }
}));
test('SQL read, write, begin and commit failures are reported and rolled back', () => fixture(({ personal, service, options }) => {
  enable(service); const before = service.getSnapshot();
  for (const failure of ['read', 'write', 'begin', 'commit']) {
    const db = personal.db, adapter = {
      exec(sql) { if ((failure === 'begin' && sql === 'BEGIN IMMEDIATE') || (failure === 'commit' && sql === 'COMMIT')) throw new Error('injected failure'); db.exec(sql); },
      prepare(sql) { const statement = db.prepare(sql); return {
        get: (...params) => { if (failure === 'read') throw new Error('injected read failure'); return statement.get(...params); },
        run: (...params) => { if (failure === 'write') throw new Error('injected write failure'); return statement.run(...params); },
      }; },
    };
    const failed = createSuggestionService(createSqliteSuggestionStore(adapter), options);
    assert.throws(() => failed.createSuggestion(input(), version(service)), errorCode('STORAGE_ERROR'));
    assert.deepEqual(service.getSnapshot(), before);
  }
}));
test('bounded ledger never silently discards ignored or deleted episodes', () => fixture(({ service, store }) => {
  enable(service); const one = service.createSuggestion(input(), version(service)); service.deleteSuggestion(one.id, confirmed(service));
  const snapshot = service.getSnapshot(), template = snapshot.ledger[0];
  const full = validateSuggestionSnapshot({ ...snapshot, ledger: Array.from({ length: 1000 }, (_, index) =>
    ({ ...template, suggestionId: `deleted_${index}`, topicKey: `task:${index}` })) });
  store.transact(version(service).expectedVersion, current => ({ ...full, revision: current.revision + 1 }));
  assert.throws(() => service.createSuggestion(input({ topicKey: 'task:next' }), version(service)), errorCode('CAPACITY_REACHED'));
  assert.equal(service.getSnapshot().ledger.length, 1000);
}));
test('pure policy takes only supplied data and reports disabled state before consulting time', () => {
  assert.deepEqual(evaluateSuggestionPolicy(emptySuggestionSnapshot(), key(input()), 'invalid-clock'), { allowed: false, reason: 'global_disabled' });
});
test('Core only changes its independent document, adding no schema or business mutations', () => fixture(({ personal, service, setClock }) => {
  personal.savePatch({ chatHistory: [{ role: 'user', text: '不会进入主动辅助' }], tasks: [{ id: 't1', title: '复习', status: 'inbox' }] });
  personal.db.prepare('INSERT INTO documents(key,value) VALUES (?,?)').run('preferenceMemory', '{"enabled":false}');
  const snapshotTables = () => {
    const tables = personal.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
    return { tables, rows: tables.map(({ name }) => ({ name, rows: name === 'documents'
      ? personal.db.prepare('SELECT * FROM documents WHERE key<>? ORDER BY key').all(SUGGESTION_DOCUMENT_KEY)
      : personal.db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all() })) };
  };
  const before = snapshotTables(); enable(service); const record = service.createSuggestion(input(), version(service));
  service.updateSuggestionStatus(record.id, { status: 'dismissed' }, confirmed(service));
  service.updatePolicy({ enabled: false }, confirmed(service)); setClock(record.expiresAt); service.expireSuggestions(version(service));
  service.deleteSuggestion(record.id, confirmed(service)); assert.deepEqual(snapshotTables(), before);
  const coreBefore = service.getSnapshot(); personal.savePatch({ proactiveSuggestions: { malicious: true }, chatHistory: [] });
  assert.deepEqual(service.getSnapshot(), coreBefore);
}));
test('production Core stays independent while the authorized UI uses only the experience boundary', () => {
  const directory = path.join(__dirname, '../modules/suggestions');
  for (const name of ['types.ts', 'suggestion-store.ts', 'suggestion-service.ts', 'suggestion-policy.ts', 'suggestion-validation.ts', 'core.ts']) {
    const source = fs.readFileSync(path.join(directory, name), 'utf8');
    for (const match of source.matchAll(/(?:from\s+|import\s*\()\s*['"]([^'"]+)['"]/g)) assert.match(match[1], /^\.\/[^/]+$/, name);
    assert.doesNotMatch(source, /setInterval\(|setTimeout\(|fetch\(|dispatch\(/, name);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../lib/agent/index.ts'), 'utf8'), /(?:from\s+|import\s*\(|require\s*\()\s*['"][^'"]*proactive/);
  const page = fs.readFileSync(path.join(__dirname, '../app/page.tsx'), 'utf8');
  assert.match(page, /modules\/suggestions\/renderer/);
  assert.doesNotMatch(page, /(?:from\s+|import\s*\()\s*['"][^'"]*proactive\/(?:index|suggestion-|task-risk|daily-planning|experience\/experience-(?:reader|service))/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8'), /(?:createSuggestion|generateTaskRisk|generateDailyPlanning|createProactiveFactReader)\s*:/);
});

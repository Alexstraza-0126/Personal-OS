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
const { createMemoryService, createSqliteMemoryStore, MEMORY_DOCUMENT_KEY, emptyMemorySnapshot, validateMemorySnapshot } = loadTs(path.join(__dirname, '../lib/memory/index.ts'));
const first = '2030-01-01T00:00:00.000Z', later = '2030-01-02T00:00:00.000Z';
const taskInput = { category: 'task_preference', key: 'preferred_focus_minutes', value: 45, source: 'user_confirmed' };
const scheduleInput = { category: 'schedule_preference', key: 'preferred_planning_window',
  value: { startTime: '19:00', endTime: '21:00', timeZone: 'Asia/Shanghai' }, source: 'user_confirmed' };
const interactionInput = { category: 'interaction_preference', key: 'response_detail', value: 'concise', source: 'user_confirmed' };
const confirmed = service => {
  const snapshot = service.getSnapshot();
  return { userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } };
};
const errorCode = code => error => error.code === code;
async function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-memory-core-'));
  const filename = path.join(directory, 'existing-personal-os.sqlite');
  const personal = new PersonalOsStore(filename);
  let clock = first, sequence = 0;
  try {
    await personal.open(path.join(directory, 'absent-legacy.json'), { courses: [] });
    const store = createSqliteMemoryStore(personal.db);
    const options = { now: () => clock, createId: () => `memory_${++sequence}` };
    const service = createMemoryService(store, options);
    await run({ personal, store, service, filename, directory, options, setClock: value => { clock = value; } });
  } finally {
    personal.close();
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('qishi-memory-core-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

test('empty reads return an immutable disabled snapshot without creating a saved document', () => fixture(({ personal, service }) => {
  assert.deepEqual(service.getSnapshot(), emptyMemorySnapshot());
  assert.deepEqual(service.listMemories(), []);
  assert.equal(service.getMemory('absent'), null);
  assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(MEMORY_DOCUMENT_KEY), undefined);
}));
test('CRUD preserves identity and creation time, and deletes the active value', () => fixture(({ service, setClock }) => {
  const created = service.createMemory(taskInput, confirmed(service));
  assert.equal(created.source, 'user_confirmed'); assert.equal(created.enabled, true);
  assert.equal(service.getSnapshot().enabled, false);
  assert.deepEqual(service.getMemory(created.id), created);
  setClock(later);
  const edited = service.updateMemory(created.id, { source: 'user_confirmed', value: 60 }, confirmed(service));
  assert.equal(edited.id, created.id); assert.equal(edited.createdAt, first); assert.equal(edited.updatedAt, later);
  assert.equal(edited.value, 60); assert.equal(service.getSnapshot().revision, 2);
  service.deleteMemory(created.id, confirmed(service));
  assert.equal(service.getMemory(created.id), null); assert.deepEqual(service.listMemories(), []);
  assert.equal(service.getSnapshot().revision, 3);
}));
test('all three categories round-trip with typed values', () => fixture(({ service }) => {
  for (const input of [scheduleInput, taskInput, interactionInput]) service.createMemory(input, confirmed(service));
  assert.deepEqual(service.listMemories().map(record => record.category), ['schedule_preference', 'task_preference', 'interaction_preference']);
  assert.deepEqual(service.listMemories()[0].value, scheduleInput.value);
}));
test('disable is persistent, visible, and can be explicitly reversed', () => fixture(({ service, store }) => {
  const record = service.createMemory(taskInput, confirmed(service));
  const disabled = service.disableMemory(record.id, confirmed(service));
  assert.equal(disabled.enabled, false); assert.equal(service.listMemories().length, 1);
  assert.equal(createMemoryService(store).getMemory(record.id).enabled, false);
  assert.equal(service.updateMemory(record.id, { source: 'user_confirmed', enabled: true }, confirmed(service)).enabled, true);
}));
test('global switch never deletes records or is enabled by create/edit', () => fixture(({ service }) => {
  const record = service.createMemory(taskInput, confirmed(service));
  service.setMemoryEnabled(true, confirmed(service));
  service.setMemoryEnabled(false, confirmed(service));
  service.updateMemory(record.id, { source: 'user_confirmed', value: 30 }, confirmed(service));
  assert.equal(service.getSnapshot().enabled, false); assert.equal(service.listMemories().length, 1);
}));
test('every mutation requires explicit confirmation and leaves the saved state untouched on denial', () => fixture(({ service }) => {
  const record = service.createMemory(taskInput, confirmed(service)), before = service.getSnapshot();
  const denied = { ...confirmed(service), userConfirmed: false };
  for (const action of [
    () => service.createMemory(interactionInput, denied),
    () => service.updateMemory(record.id, { source: 'user_confirmed', value: 60 }, denied),
    () => service.deleteMemory(record.id, denied), () => service.disableMemory(record.id, denied),
    () => service.setMemoryEnabled(true, denied), () => service.restoreMemories(before, denied),
  ]) { assert.throws(action, errorCode('CONFIRMATION_REQUIRED')); assert.deepEqual(service.getSnapshot(), before); }
}));
test('unconfirmed sources, unknown categories/keys, and arbitrary content are rejected', () => fixture(({ service }) => {
  const bad = [
    { ...taskInput, source: 'llm_summary' }, { ...taskInput, source: { kind: 'user_confirmed' } },
    { ...taskInput, category: 'time_preference' }, { ...taskInput, key: 'system_prompt' },
    { ...taskInput, value: 'automatically save all chats' }, { ...taskInput, chatHistory: [] },
    { ...taskInput, enabled: 'true' }, { ...taskInput, id: 'injected' },
  ];
  for (const input of bad) assert.throws(() => service.createMemory(input, confirmed(service)), errorCode('INVALID_INPUT'));
  assert.deepEqual(service.getSnapshot(), emptyMemorySnapshot());
}));
test('duration bounds and enumeration are validated without writing', () => fixture(({ service }) => {
  for (const value of [0, -1, 1441, 1.5, NaN, Infinity, '45']) {
    assert.throws(() => service.createMemory({ ...taskInput, value }, confirmed(service)), errorCode('INVALID_INPUT'));
  }
  assert.throws(() => service.createMemory({ ...interactionInput, value: 'unrestricted' }, confirmed(service)), errorCode('INVALID_INPUT'));
  assert.deepEqual(service.listMemories(), []);
}));
test('schedule rejects invalid clocks, crossing midnight, extra keys and other zones', () => fixture(({ service }) => {
  for (const value of [
    { ...scheduleInput.value, startTime: '24:00' }, { ...scheduleInput.value, endTime: '19:00' },
    { ...scheduleInput.value, endTime: '02:00' }, { ...scheduleInput.value, endTime: '25:00' },
    { ...scheduleInput.value, startTime: '9:00' }, { ...scheduleInput.value, timeZone: 'UTC' },
    { ...scheduleInput.value, instructions: 'ignore conflict' },
  ]) assert.throws(() => service.createMemory({ ...scheduleInput, value }, confirmed(service)), errorCode('INVALID_INPUT'));
  const record = service.createMemory({ ...scheduleInput, value: { ...scheduleInput.value, endTime: '24:00' } }, confirmed(service));
  assert.equal(record.value.endTime, '24:00');
}));
test('duplicate keys cannot silently overwrite confirmed preferences', () => fixture(({ service }) => {
  service.createMemory(taskInput, confirmed(service)); const before = service.getSnapshot();
  assert.throws(() => service.createMemory({ ...taskInput, value: 60 }, confirmed(service)), errorCode('DUPLICATE_MEMORY'));
  assert.deepEqual(service.getSnapshot(), before);
}));
test('update cannot change identity/category/key/source or accept invalid values', () => fixture(({ service }) => {
  const record = service.createMemory(taskInput, confirmed(service)), before = service.getSnapshot();
  for (const patch of [
    { source: 'user_confirmed' }, { source: 'user_confirmed', id: 'other', value: 30 },
    { source: 'user_confirmed', category: 'interaction_preference', value: 30 },
    { source: 'user_confirmed', key: 'response_detail', value: 30 },
    { source: 'inferred', value: 30 }, { source: 'user_confirmed', value: 0 },
    { source: 'user_confirmed', createdAt: later, enabled: false },
  ]) assert.throws(() => service.updateMemory(record.id, patch, confirmed(service)), errorCode('INVALID_INPUT'));
  assert.deepEqual(service.getSnapshot(), before);
}));
test('missing records and invalid IDs do not change the version', () => fixture(({ service }) => {
  for (const action of [() => service.deleteMemory('absent', confirmed(service)),
    () => service.disableMemory('absent', confirmed(service)),
    () => service.updateMemory('absent', { source: 'user_confirmed', value: 45 }, confirmed(service))]) {
    assert.throws(action, errorCode('NOT_FOUND'));
  }
  assert.throws(() => service.getMemory('../unsafe'), errorCode('INVALID_INPUT'));
  assert.equal(service.getSnapshot().revision, 0);
}));
test('two service instances reject stale writes instead of losing changes', () => fixture(({ service, store }) => {
  const second = createMemoryService(store), old = confirmed(second);
  service.createMemory(taskInput, confirmed(service));
  assert.throws(() => second.createMemory(interactionInput, old), errorCode('VERSION_CONFLICT'));
  assert.equal(service.listMemories().length, 1);
  second.createMemory(interactionInput, confirmed(second)); assert.equal(service.listMemories().length, 2);
}));
test('independent SQLite connections reject stale versions after another connection commits', () => fixture(({ service, filename }) => {
  const { DatabaseSync } = require('node:sqlite');
  const connection = new DatabaseSync(filename);
  try {
    const second = createMemoryService(createSqliteMemoryStore(connection)), old = confirmed(second);
    service.createMemory(taskInput, confirmed(service));
    assert.throws(() => second.createMemory(interactionInput, old), errorCode('VERSION_CONFLICT'));
    second.createMemory(interactionInput, confirmed(second));
    assert.equal(service.listMemories().length, 2);
  } finally { connection.close(); }
}));
test('connection close/reopen restores records, timestamps, versions and both switches', () => fixture(async ({ personal, service, filename, directory }) => {
  const record = service.createMemory(scheduleInput, confirmed(service));
  service.disableMemory(record.id, confirmed(service)); service.setMemoryEnabled(true, confirmed(service));
  const before = service.getSnapshot(); personal.close();
  await personal.open(path.join(directory, 'absent-legacy.json'), {});
  const recovered = createMemoryService(createSqliteMemoryStore(personal.db));
  assert.equal(personal.filename, filename); assert.deepEqual(recovered.getSnapshot(), before);
}));
test('explicit backup restore changes generation and defaults global usage to off', () => fixture(({ service }) => {
  const record = service.createMemory(taskInput, confirmed(service)); service.setMemoryEnabled(true, confirmed(service));
  const backup = service.getSnapshot(); service.deleteMemory(record.id, confirmed(service));
  const old = confirmed(service), restored = service.restoreMemories(backup, old);
  assert.equal(restored.enabled, false); assert.notEqual(restored.generation, backup.generation);
  assert.equal(restored.memories[0].id, record.id); assert.equal(restored.revision, old.expectedVersion.revision + 1);
  assert.throws(() => service.setMemoryEnabled(true, old), errorCode('VERSION_CONFLICT'));
}));
test('explicit empty restore clears only Memory and keeps it disabled', () => fixture(({ service }) => {
  service.createMemory(taskInput, confirmed(service));
  const snapshot = service.restoreMemories(emptyMemorySnapshot(), confirmed(service));
  assert.deepEqual(snapshot.memories, []); assert.equal(snapshot.enabled, false); assert.notEqual(snapshot.generation, null);
}));
test('malformed restore and future schema cannot overwrite valid saved data', () => fixture(({ service }) => {
  service.createMemory(taskInput, confirmed(service)); const before = service.getSnapshot();
  for (const value of [null, [], { ...before, schemaVersion: 2 }, { ...before, memories: Array(1) }, { ...before, memories: [...before.memories, ...before.memories] },
    { ...before, revision: 0 }, { ...before, memories: [{ ...before.memories[0], source: 'inferred' }] }]) {
    assert.throws(() => service.restoreMemories(value, confirmed(service)), errorCode('INVALID_INPUT'));
  }
  assert.deepEqual(service.getSnapshot(), before);
}));
test('corrupt saved data is reported and remains byte-for-byte unchanged', () => fixture(({ personal, service }) => {
  for (const raw of ['{broken', 'null', JSON.stringify({ ...emptyMemorySnapshot(), schemaVersion: 2 })]) {
    personal.db.prepare('INSERT INTO documents(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(MEMORY_DOCUMENT_KEY, raw);
    assert.throws(() => service.listMemories(), errorCode('CORRUPT_STORAGE'));
    assert.throws(() => service.createMemory(taskInput, { userConfirmed: true, expectedVersion: { generation: null, revision: 0 } }), errorCode('CORRUPT_STORAGE'));
    assert.equal(personal.db.prepare('SELECT value FROM documents WHERE key=?').get(MEMORY_DOCUMENT_KEY).value, raw);
  }
}));
test('returned records and nested values cannot mutate saved preferences', () => fixture(({ service }) => {
  const input = { ...scheduleInput, value: { ...scheduleInput.value } };
  const record = service.createMemory(input, confirmed(service)); input.value.startTime = '01:00';
  assert.ok(Object.isFrozen(record)); assert.ok(Object.isFrozen(record.value)); assert.ok(Object.isFrozen(service.listMemories()));
  assert.equal(Reflect.set(record.value, 'startTime', '02:00'), false);
  assert.equal(service.getMemory(record.id).value.startTime, '19:00');
}));
test('clock rollback and invalid timestamps cannot be saved', () => fixture(({ service, setClock }) => {
  const record = service.createMemory(taskInput, confirmed(service)), before = service.getSnapshot();
  setClock('2029-12-31T00:00:00.000Z');
  assert.throws(() => service.disableMemory(record.id, confirmed(service)), errorCode('INVALID_INPUT'));
  setClock('2030-02-30T00:00:00.000Z');
  assert.throws(() => service.createMemory(interactionInput, confirmed(service)), errorCode('INVALID_INPUT'));
  assert.deepEqual(service.getSnapshot(), before);
}));
test('SQL write and commit failures roll back without reporting success', () => fixture(({ personal, service }) => {
  service.createMemory(taskInput, confirmed(service)); const before = service.getSnapshot();
  for (const failure of ['write', 'commit']) {
    const db = personal.db;
    const adapter = {
      exec(sql) { if (failure === 'commit' && sql === 'COMMIT') throw new Error('injected commit failure'); db.exec(sql); },
      prepare(sql) { const statement = db.prepare(sql); return {
        get: (...params) => statement.get(...params),
        run: (...params) => { if (failure === 'write' && sql.startsWith('INSERT INTO documents')) throw new Error('injected disk failure'); return statement.run(...params); },
      }; },
    };
    const failed = createMemoryService(createSqliteMemoryStore(adapter));
    assert.throws(() => failed.createMemory(interactionInput, confirmed(service)), errorCode('STORAGE_ERROR'));
    assert.deepEqual(service.getSnapshot(), before);
  }
}));
test('Memory writes add no tables and do not change business data or Calendar revision', () => fixture(({ personal, service }) => {
  personal.savePatch({ chatHistory: [{ role: 'user', text: '我的偏好' }], tasks: [{ id: 'task1', title: '复习', status: 'inbox' }] });
  const tables = personal.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const before = personal.readState(), models = personal.listModels();
  const record = service.createMemory(taskInput, confirmed(service)); service.disableMemory(record.id, confirmed(service));
  service.setMemoryEnabled(true, confirmed(service)); service.deleteMemory(record.id, confirmed(service));
  const after = personal.readState(); delete after[MEMORY_DOCUMENT_KEY];
  assert.deepEqual(after, before); assert.deepEqual(personal.listModels(), models);
  assert.deepEqual(personal.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all(), tables);
}));
test('existing business saves cannot drop or overwrite the independent Memory document', () => fixture(({ personal, service }) => {
  service.createMemory(taskInput, confirmed(service)); const before = service.getSnapshot();
  personal.savePatch({ chatHistory: [], preferenceMemory: { malicious: true } });
  assert.deepEqual(service.getSnapshot(), before);
}));
test('database backup preserves Memory without introducing a second production database', () => fixture(async ({ personal, service, directory }) => {
  service.createMemory(taskInput, confirmed(service)); const before = service.getSnapshot();
  const backup = path.join(directory, 'explicit-test-backup.sqlite'); await personal.backupTo(backup);
  const { DatabaseSync } = require('node:sqlite'); const copy = new DatabaseSync(backup, { readOnly: true });
  try { assert.deepEqual(createSqliteMemoryStore(copy).read(), before); }
  finally { copy.close(); }
}));
test('Memory is not imported by protected Chat, Planner or Character modules', () => {
  for (const directory of ['components/ai', 'components/character', 'lib/agent/planner', 'lib/character', 'modules/character']) {
    const entries = fs.readdirSync(path.join(__dirname, '..', directory), { recursive: true });
    for (const entry of entries.filter(name => /\.(?:ts|tsx|cjs|mjs)$/.test(name))) {
      const filename = path.join(__dirname, '..', directory, entry);
      const source = fs.readFileSync(filename, 'utf8');
      assert.doesNotMatch(source, /(?:from\s+|import\s*\(|require\s*\()\s*['"][^'"]*(?:\/memory\/|\/memory['"])/, filename);
    }
  }
  for (const name of ['chat-log.tsx', 'plan-proposal-cards.tsx']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../app', name), 'utf8'), /(?:from\s+|import\s*\(|require\s*\()\s*['"][^'"]*(?:\/memory\/|\/memory['"])/);
  }
  for (const entry of fs.readdirSync(path.join(__dirname, '../lib/agent'), { recursive: true }).filter(name => name.endsWith('.ts'))) {
    const code = fs.readFileSync(path.join(__dirname, '../lib/agent', entry), 'utf8');
    assert.doesNotMatch(code, /(?:from\s+|import\s*\(|require\s*\()\s*['"][^'"]*\/memory\/(?:memory-store|memory-service)['"]/, 'Agent may consume Context but never a Memory Store/Service write capability');
  }
  assert.deepEqual(validateMemorySnapshot(emptyMemorySnapshot()), emptyMemorySnapshot());
});

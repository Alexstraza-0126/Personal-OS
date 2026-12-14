const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { createPersonalToolsAuthority } = require('./personal-tools-bridge.cjs');

const modules = new Map();
function load(name) {
  if (modules.has(name)) return modules.get(name);
  const file = path.join(__dirname, '../modules/personal-tools', name + '.ts');
  const source = fs.readFileSync(file, 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInThisContext(`(function(exports,require){${code}\n})`, { filename: file })(exports, spec => load(spec.replace('./', '')));
  modules.set(name, exports);
  return exports;
}

async function verify() {
  const core = load('service');
  const { createLocalToolsPort } = load('local-port');
  const draft = { date: '2024-02-29', title: ' 新名称 ', note: '', annual: true };
  const first = core.readToolsValues({ picker: ['甲', '乙'] });
  assert.equal(first.picker[0].id, 'lunch');
  assert.deepEqual(first.picker[0].options, ['甲', '乙']);
  assert.equal(core.pickRandomItem(['甲', '乙'], () => .9), '乙');
  assert.throws(() => core.applyToolsCommand(first, { type: 'saveMilestone', draft: { ...draft, date: '2026-02-29' } }, String), /有效日期/);
  assert.throws(() => core.applyToolsCommand(first, { type: 'saveMilestone', draft: { ...draft, title: '   ' } }, String), /名称/);
  assert.throws(() => core.checkedDrawOptions(['甲', '']), /有效选项/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-synthetic-m3-'));
  const store = await new PersonalOsStore(path.join(dir, 'test.sqlite')).open(path.join(dir, 'empty.json'), { courses: [] });
  const changes = [];
  const adapter = createPersonalToolsAuthority(['milestones', 'picker'], () => core);
  const opts = { committed: () => {}, publish: change => changes.push(change) };
  const read = () => adapter.snapshot(store);
  const request = (snapshot, command, commandId) => ({ generation: snapshot.generation, revisions: snapshot.revisions, command, commandId });
  try {
    const firstSnapshot = read();
    const create = request(firstSnapshot, { type: 'saveMilestone', draft }, 'c1');
    const created = adapter.execute(store, create, opts);
    assert.ok(created.ok);
    assert.equal(created.snapshot.values.milestones[0].title, '新名称');
    const id = created.snapshot.values.milestones[0].id;
    assert.deepEqual(adapter.execute(store, create, opts), created);
    assert.equal(changes.length, 1);
    const mismatch = { ...create, command: { type: 'deleteMilestone', id } };
    assert.equal(adapter.execute(store, mismatch, opts).error.code, 'COMMAND_ID_REUSED');
    assert.equal(adapter.execute(store, { ...mismatch, commandId: 'old' }, opts).error.code, 'VERSION_CONFLICT');
    assert.throws(() => adapter.assertLegacy({ milestones: [], tasks: [] }), /整个请求未保存/);
    assert.throws(() => adapter.assertLegacy({ picker: [], meals: [] }), /整个请求未保存/);
    assert.throws(() => adapter.assertLegacy({ profileGeneration: 'previous', tasks: [] }), /档案代次/);
    const rejectedImport = request(read(), { type: 'importTools', values: { milestones: [], picker: [{ id: 'bad', title: 0, options: [] }] } }, 'imp');
    assert.equal(adapter.execute(store, rejectedImport, { ...opts, extraPatch: { tasks: [{ id: 'must-not-save' }] } }).error.code, 'INVALID_INPUT');
    assert.equal(store.readState().tasks.length, 0);
    assert.equal(read().values.milestones[0].id, id);
    const imported = adapter.execute(store, request(read(), {
      type: 'importTools', values: { milestones: [{ ...draft, id }], picker: [{ id: 'imported', title: '抽取', options: ['A', 'B'] }] },
    }, 'good-import'), { ...opts, extraPatch: { tasks: [{ id: 'separate', title: 'Task', status: 'ready' }] } });
    assert.ok(imported.ok);
    assert.deepEqual(changes.at(-1).keys, ['milestones', 'picker']);
    assert.equal(store.readState().tasks[0].id, 'separate');
    const rename = adapter.execute(store, request(read(), { type: 'renamePicker', id: 'imported', title: '新抽取' }, 'p1'), opts);
    assert.equal(rename.snapshot.values.picker[0].title, '新抽取');
    assert.equal(rename.snapshot.revisions.milestones, imported.snapshot.revisions.milestones);
    assert.equal(adapter.execute(store, request(read(), { type: 'deleteMilestone', id }, 'm2'), opts).snapshot.values.milestones.length, 0);
    adapter.freeze();
    assert.throws(() => adapter.assertAdmission(), /正在关闭/);
    const restarted = createPersonalToolsAuthority(['milestones', 'picker'], () => core);
    assert.equal(restarted.execute(store, create, opts).error.code, 'OWNER_CHANGED');
    assert.equal(store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
  } finally { store.close(); }

  let fail = true;
  const fake = createLocalToolsPort({}, async () => { if (fail) throw new Error('Synthetic write failure'); });
  let notifications = 0;
  const unsubscribe = fake.subscribe(() => notifications++);
  const seed = await fake.read();
  const change = request(seed, { type: 'saveMilestone', draft }, 'fake');
  assert.equal((await fake.execute(change)).error.code, 'STORAGE_ERROR');
  assert.equal((await fake.read()).values.milestones.length, 0);
  fail = false;
  assert.equal((await fake.execute(change)).ok, true);
  assert.equal(notifications, 1);
  assert.equal((await fake.execute(change)).error.code, 'VERSION_CONFLICT');
  unsubscribe();
  const itemId = (await fake.read()).values.milestones[0].id;
  assert.equal((await fake.execute(request(await fake.read(), { type: 'deleteMilestone', id: itemId }, 'fake-delete'))).ok, true);
  assert.equal(notifications, 1);
  console.log('PASS: PersonalTools validation, legacy shape, both write scopes, atomic import, receipts, conflicts, fake storage failure and unsubscribe');
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });

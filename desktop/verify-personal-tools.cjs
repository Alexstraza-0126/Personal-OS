const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { assertAgendaBasis } = require('../application/workflows/main/agenda-owner.cjs');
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

async function verifyMainImportBackup(core) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-synthetic-import-backup-'));
  const handlers = new Map();
  const stores = [];
  const mainFrame = { url: 'file:///app/index.html' };
  const sender = {
    mainFrame,
    getURL: () => mainFrame.url,
    once() {},
    isDestroyed: () => false,
    send() {},
  };
  const event = { sender, senderFrame: mainFrame };
  const electron = {
    app: { getPath: () => dir, requestSingleInstanceLock: () => false, quit() {} },
    BrowserWindow: { fromWebContents: webContents => (webContents === sender ? { isDestroyed: () => false } : null) },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: {},
    net: {},
    Notification: { isSupported: () => false },
    shell: {},
  };
  class TrackedStore extends PersonalOsStore {
    constructor(...args) {
      super(...args);
      stores.push(this);
    }
  }
  const initialMeal = { id: 'seed-meal', date: '2026-09-01', meal: '午餐', foods: '鸡胸肉饭', calories: 550, protein: 35, carbs: 60, fat: 12 };
  const initialWorkout = { id: 'seed-workout', title: '深蹲训练', date: '2026-09-01', startTime: '18:00', duration: 45, exercises: '深蹲', status: 'planned', completed: false };
  const initialGoals = { calories: 2000, protein: 100, carbs: 240, fat: 65 };
  const initialProfile = { age: '22', height: '175', weight: '68', activity: '1.375', sex: 'male', goal: 'maintain', eligible: true };
  const initialHealth = { version: 1, advice: [] };
  const initialTask = { id: 'seed-task', title: '初始任务', note: '', source: 'manual', dueAt: null, status: 'ready' };
  const initialCollection = { id: 'col-1', name: '高数', tone: 'blue', note: '' };
  const initialMilestone = { id: 'ms-1', date: '2026-10-01', title: '原始重要日', note: '', annual: false };
  const initialPicker = [{ id: 'pk-1', title: '午饭', options: ['面馆', '食堂'] }];
  fs.writeFileSync(path.join(dir, 'qishi-state.json'), JSON.stringify({
    courses: [],
    events: [],
    tasks: [initialTask],
    reviews: [],
    meals: [initialMeal],
    nutritionGoals: initialGoals,
    bodyProfile: initialProfile,
    workouts: [initialWorkout],
    health: initialHealth,
    materialCollections: [initialCollection],
    milestones: [initialMilestone],
    picker: initialPicker,
  }));

  try {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
      require: name => {
        if (name === 'electron') return electron;
        if (name === './personal-os-store.cjs') return { PersonalOsStore: TrackedStore };
        if (name.endsWith('personal-tools-core.cjs')) return core;
        return require(name);
      },
      __dirname,
      process,
      Buffer,
      structuredClone,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      URL,
      AbortController,
      console,
    });

    const loadState = () => handlers.get('qishi:state:load')();
    const readTools = () => handlers.get('qishi:personal-tools:read')(event);
    const importBackup = (request, legacyPatch) => handlers.get('qishi:personal-tools:import-backup')(event, request, legacyPatch);
    const commitAgenda = request => handlers.get('qishi:agenda:commit')(event, request);

    const makeImportArgs = async (patchOverrides, commandId, extraLegacy) => {
      const state = await loadState();
      const snapshot = await readTools();
      const request = {
        generation: snapshot.generation,
        revisions: snapshot.revisions,
        commandId,
        command: {
          type: 'importTools',
          values: {
            milestones: [{ id: 'ms-imported', date: '2026-11-11', title: '导入重要日', note: '', annual: false }],
            picker: [{ id: 'pk-imported', title: '晚饭', options: ['汤锅', '盖饭'] }],
          },
        },
      };
      const legacyPatch = {
        profileGeneration: state.profileGeneration,
        expectedCalendarRevision: state.calendarRevision,
        baseTasks: state.tasks,
        baseReviews: state.reviews,
        baseWellness: state.baseWellness,
        baseMaterialCollections: state.materialCollections,
        ...patchOverrides,
        ...extraLegacy,
      };
      return { request, legacyPatch };
    };

    await loadState();
    const baseline = stores[0].readState();

    // 1. Invalid nutrition, fitness, calendar, and task payloads must be rejected with INVALID_INPUT and zero SQLite writes.
    const invalidCases = [
      { label: 'negative-goals', patchOverrides: { nutritionGoals: { calories: -500, protein: 90, carbs: 250, fat: 65 } }, pattern: /营养目标无效/ },
      { label: 'null-goals', patchOverrides: { nutritionGoals: null }, pattern: /营养目标无效/ },
      { label: 'invalid-meal', patchOverrides: { meals: [{ id: 'bad-meal', date: '2026-09-01', meal: '夜宵非法', foods: '炸鸡', calories: -100, protein: 0, carbs: 0, fat: 0 }] }, pattern: /请核对餐次、日期和营养数据/ },
      { label: 'invalid-body-profile', patchOverrides: { bodyProfile: { ...initialProfile, eligible: 'yes' } }, pattern: /身体资料格式无效/ },
      { label: 'invalid-workout', patchOverrides: { workouts: [{ id: 'bad-workout', title: '深蹲', date: '2026-09-01', startTime: '99:99', duration: -10 }] }, pattern: /训练日期、时间或时长无效/ },
      { label: 'invalid-actual-workout', patchOverrides: { workouts: [{ id: 'bad-actual', title: '跑步', date: '2026-09-01', startTime: '18:00', duration: 30, recordKind: 'actual', status: 'completed', actualDuration: 0 }] }, pattern: /请核对训练实绩/ },
      { label: 'invalid-health-advice', patchOverrides: { health: { version: 1, advice: 'not-array' } }, pattern: /训练健康文档无效/ },
      { label: 'invalid-health-version', patchOverrides: { health: { version: 2, advice: [] } }, pattern: /训练健康文档无效/ },
      { label: 'invalid-event-interval', patchOverrides: { events: [{ id: 'bad-ev', title: '倒置日程', date: '2090-12-03', startTime: '14:00', endTime: '13:00' }] }, pattern: /结束时间需要晚于开始时间/ },
      { label: 'duplicate-task-id', patchOverrides: { tasks: [initialTask, { ...initialTask, title: '重复任务' }] }, pattern: /任务 ID 无效或重复/ },
      { label: 'changed-courses', patchOverrides: { courses: [{ id: 'c1', name: '新增课程', day: 1, row: 1, span: 1, time: '08:30-10:05', activeWeeks: [1] }] }, pattern: /课程记录保持固定/ },
    ];
    for (const { label, patchOverrides, pattern } of invalidCases) {
      const { request, legacyPatch } = await makeImportArgs(patchOverrides, `bad-${label}`);
      const response = await importBackup(request, legacyPatch);
      assert.equal(response.result.ok, false, `${label} should fail`);
      assert.equal(response.result.error.code, 'INVALID_INPUT', `${label} should return INVALID_INPUT`);
      assert.equal(response.result.error.retryAction, 'edit', `${label} should ask user to edit`);
      assert.match(response.result.error.message, pattern, `${label} message mismatch`);
      assert.deepEqual(stores[0].readState(), baseline, `${label} must leave SQLite untouched`);
    }

    // 2. Concurrent task change (same calendarRevision!) must surface as VERSION_CONFLICT with retryAction='refresh'.
    const staleTaskArgs = await makeImportArgs({ tasks: [{ ...initialTask, title: '导入任务' }] }, 'conflict-task');
    const stateBeforeTaskEdit = await loadState();
    const taskCommit = await commitAgenda({
      id: '11111111-1111-4111-8111-111111111111',
      scope: 'tasks',
      generation: stateBeforeTaskEdit.profileGeneration,
      issuedAt: Date.now(),
      expectedCalendarRevision: stateBeforeTaskEdit.calendarRevision,
      baseTasks: stateBeforeTaskEdit.tasks,
      baseReviews: stateBeforeTaskEdit.reviews,
      baseWellness: stateBeforeTaskEdit.baseWellness,
      patch: { tasks: [{ ...initialTask, title: '其他窗口已改任务' }] },
    });
    assert.equal(taskCommit.ok, true);
    const afterTaskCommit = stores[0].readState();
    assert.equal(afterTaskCommit.calendarRevision, staleTaskArgs.legacyPatch.expectedCalendarRevision);
    const taskConflict = await importBackup(staleTaskArgs.request, staleTaskArgs.legacyPatch);
    assert.equal(taskConflict.result.ok, false);
    assert.equal(taskConflict.result.error.code, 'VERSION_CONFLICT');
    assert.equal(taskConflict.result.error.retryAction, 'refresh');
    assert.match(taskConflict.result.error.message, /VERSION_CONFLICT/);
    assert.deepEqual(stores[0].readState(), afterTaskCommit);

    // 3. Concurrent wellness change must surface as VERSION_CONFLICT with retryAction='refresh'.
    const staleWellnessArgs = await makeImportArgs({ nutritionGoals: { calories: 2200, protein: 110, carbs: 260, fat: 70 } }, 'conflict-wellness');
    const stateBeforeWellnessEdit = await loadState();
    const wellnessCommit = await commitAgenda({
      id: '22222222-2222-4222-8222-222222222222',
      scope: 'nutrition',
      generation: stateBeforeWellnessEdit.profileGeneration,
      issuedAt: Date.now(),
      expectedCalendarRevision: stateBeforeWellnessEdit.calendarRevision,
      baseTasks: stateBeforeWellnessEdit.tasks,
      baseReviews: stateBeforeWellnessEdit.reviews,
      baseWellness: stateBeforeWellnessEdit.baseWellness,
      patch: { nutritionGoals: { calories: 2100, protein: 105, carbs: 250, fat: 65 } },
    });
    assert.equal(wellnessCommit.ok, true);
    const afterWellnessCommit = stores[0].readState();
    const wellnessConflict = await importBackup(staleWellnessArgs.request, staleWellnessArgs.legacyPatch);
    assert.equal(wellnessConflict.result.ok, false);
    assert.equal(wellnessConflict.result.error.code, 'VERSION_CONFLICT');
    assert.equal(wellnessConflict.result.error.retryAction, 'refresh');
    assert.match(wellnessConflict.result.error.message, /VERSION_CONFLICT/);
    assert.deepEqual(stores[0].readState(), afterWellnessCommit);

    // 4. Stale materialCollections basis must surface as VERSION_CONFLICT with retryAction='refresh'.
    const staleCollectionArgs = await makeImportArgs(
      { materialCollections: [{ id: 'col-2', name: '线代', tone: 'green', note: '' }] },
      'conflict-materials',
      { baseMaterialCollections: [] },
    );
    const materialConflict = await importBackup(staleCollectionArgs.request, staleCollectionArgs.legacyPatch);
    assert.equal(materialConflict.result.ok, false);
    assert.equal(materialConflict.result.error.code, 'VERSION_CONFLICT');
    assert.equal(materialConflict.result.error.retryAction, 'refresh');
    assert.match(materialConflict.result.error.message, /资料分类已变化/);
    assert.deepEqual(stores[0].readState(), afterWellnessCommit);

    // 5. Valid backup import with nutrition + fitness + tasks + materialCollections commits atomically.
    const validArgs = await makeImportArgs({
      nutritionGoals: { calories: 2300, protein: 120, carbs: 270, fat: 70 },
      meals: [{ id: 'imported-meal', date: '2026-09-02', meal: '早餐', foods: '燕麦牛奶', calories: 420, protein: 22, carbs: 55, fat: 10 }],
      bodyProfile: { ...initialProfile, weight: '70' },
      workouts: [{ id: 'imported-workout', title: '有氧跑', date: '2026-09-02', startTime: '07:30', duration: 30, exercises: '慢跑', status: 'completed', recordKind: 'actual', actualDuration: 30 }],
      health: { version: 1, advice: [] },
      materialCollections: [initialCollection, { id: 'col-2', name: '概率论', tone: 'amber', note: '' }],
    }, 'valid-full-import');
    const imported = await importBackup(validArgs.request, validArgs.legacyPatch);
    assert.equal(imported.result.ok, true);
    const finalState = stores[0].readState();
    assert.equal(finalState.nutritionGoals.calories, 2300);
    assert.equal(finalState.meals[0].id, 'imported-meal');
    assert.equal(finalState.workouts[0].id, 'imported-workout');
    assert.equal(finalState.milestones[0].id, 'ms-imported');
    assert.equal(finalState.materialCollections.length, 2);
  } finally {
    for (const store of stores) store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

  // Regression tests for validateImport: sanitization, trimming, exact keys, duplicate trimmed IDs.
  const protoMilestone = JSON.parse('{"id":" m1 ","title":" 期末 ","date":"2026-06-15","note":" 复习 ","annual":false,"injectedPayload":"' + 'x'.repeat(256) + '","__proto__":{"polluted":true}}');
  const protoPicker = JSON.parse('{"id":" p1 ","title":" 午饭 ","options":[" 面馆 "," 食堂 "],"extraKey":"hack","__proto__":{"polluted":true}}');
  const rawImportValues = {
    milestones: [protoMilestone],
    picker: [protoPicker, { id: ' p2 ', title: '   ', options: [] }],
  };
  const sanitizedImport = core.applyToolsCommand(first, { type: 'importTools', values: rawImportValues }, String);
  assert.notEqual(sanitizedImport, rawImportValues);
  assert.deepEqual(Object.keys(sanitizedImport), ['milestones', 'picker']);
  assert.deepEqual(sanitizedImport.milestones, [{ id: 'm1', title: '期末', date: '2026-06-15', note: '复习', annual: false }]);
  assert.deepEqual(Object.keys(sanitizedImport.milestones[0]), ['id', 'title', 'date', 'note', 'annual']);
  assert.equal(Object.hasOwn(sanitizedImport.milestones[0], 'injectedPayload'), false);
  assert.equal(Object.hasOwn(sanitizedImport.milestones[0], '__proto__'), false);
  assert.deepEqual(sanitizedImport.picker, [
    { id: 'p1', title: '午饭', options: ['面馆', '食堂'] },
    { id: 'p2', title: '', options: [] },
  ]);
  assert.deepEqual(Object.keys(sanitizedImport.picker[0]), ['id', 'title', 'options']);
  assert.equal(Object.hasOwn(sanitizedImport.picker[0], 'extraKey'), false);
  assert.equal(Object.hasOwn(sanitizedImport.picker[0], '__proto__'), false);
  // Mutating caller input after import must not mutate returned sanitized values.
  rawImportValues.milestones[0].title = '被篡改';
  rawImportValues.picker[0].options.push('被篡改');
  assert.equal(sanitizedImport.milestones[0].title, '期末');
  assert.deepEqual(sanitizedImport.picker[0].options, ['面馆', '食堂']);
  // Subsequent addOption must recognize trimmed imported options as duplicates.
  const importedState = { milestones: sanitizedImport.milestones, picker: sanitizedImport.picker };
  const afterDupAdd = core.applyToolsCommand(importedState, { type: 'addOption', id: 'p1', option: '面馆' }, String);
  assert.deepEqual(afterDupAdd.picker[0].options, ['面馆', '食堂']);
  const afterSpacedDupAdd = core.applyToolsCommand(importedState, { type: 'addOption', id: 'p1', option: ' 面馆 ' }, String);
  assert.deepEqual(afterSpacedDupAdd.picker[0].options, ['面馆', '食堂']);
  // Partial imports must only emit the requested key (ignoring non-enumerable hidden keys).
  const partialInput = { milestones: [{ id: ' m-only ', title: ' 单项 ', date: '2026-07-01', note: ' 备注 ', annual: true, extra: 1 }] };
  Object.defineProperty(partialInput, 'picker', { value: [], enumerable: false });
  const partialSanitized = core.applyToolsCommand(first, { type: 'importTools', values: partialInput }, String);
  assert.deepEqual(Object.keys(partialSanitized), ['milestones']);
  assert.equal(Object.hasOwn(partialSanitized, 'picker'), false);
  assert.deepEqual(partialSanitized.milestones, [{ id: 'm-only', title: '单项', date: '2026-07-01', note: '备注', annual: true }]);
  // Duplicate trimmed IDs, blank/sparse options, and non-object entries must be rejected cleanly.
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { milestones: [{ ...draft, id: 'm1' }, { ...draft, id: ' m1 ' }] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT' && /重复/.test(error.message));
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { picker: [{ id: 'p1', title: '甲', options: ['A'] }, { id: ' p1 ', title: '乙', options: ['B'] }] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT' && /重复/.test(error.message));
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { picker: [{ id: 'p1', title: '甲', options: ['面馆', '   '] }] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT');
  const sparseOptions = ['面馆'];
  sparseOptions.length = 2;
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { picker: [{ id: 'p1', title: '甲', options: sparseOptions }] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT');
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { milestones: [null] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT');
  assert.throws(() => core.applyToolsCommand(first, {
    type: 'importTools',
    values: { picker: [[]] },
  }, String), error => error instanceof core.PersonalToolsError && error.code === 'INVALID_INPUT');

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
      type: 'importTools', values: { milestones: [{ ...draft, id, note: ' 导入备注 ' }], picker: [{ id: 'imported', title: '抽取', options: ['A', 'B'] }] },
    }, 'good-import'), { ...opts, extraPatch: { tasks: [{ id: 'separate', title: 'Task', status: 'ready' }] } });
    assert.ok(imported.ok);
    assert.deepEqual(changes.at(-1).keys, ['milestones', 'picker']);
    assert.equal(imported.snapshot.values.milestones[0].title, '新名称');
    assert.equal(imported.snapshot.values.milestones[0].note, '导入备注');
    assert.equal(store.readState().tasks[0].id, 'separate');

    // Bridge maps checkExtra conflicts to VERSION_CONFLICT (refresh), savePatch event errors to INVALID_INPUT (edit),
    // and keeps genuine SQLite failures as STORAGE_ERROR (retry).
    const beforeConflictCheck = store.readState();
    const staleBasisCheck = adapter.execute(store, request(read(), {
      type: 'importTools', values: { milestones: [{ ...draft, id }], picker: [{ id: 'imported', title: '抽取', options: ['A', 'B'] }] },
    }, 'bridge-conflict'), {
      ...opts,
      extraPatch: { tasks: [{ id: 'separate', title: 'Updated', status: 'ready' }] },
      checkExtra: () => assertAgendaBasis(store, {
        expectedCalendarRevision: beforeConflictCheck.calendarRevision,
        baseTasks: [{ id: 'separate', title: 'Stale', status: 'ready' }],
      }, ['tasks']),
    });
    assert.equal(staleBasisCheck.ok, false);
    assert.equal(staleBasisCheck.error.code, 'VERSION_CONFLICT');
    assert.equal(staleBasisCheck.error.retryAction, 'refresh');
    assert.match(staleBasisCheck.error.message, /VERSION_CONFLICT/);
    assert.deepEqual(store.readState(), beforeConflictCheck);

    const overlappingEvents = adapter.execute(store, request(read(), {
      type: 'importTools', values: { milestones: [{ ...draft, id }], picker: [{ id: 'imported', title: '抽取', options: ['A', 'B'] }] },
    }, 'bridge-event-collision'), {
      ...opts,
      extraPatch: {
        events: [
          { id: 'ev-1', title: '计划已变化', date: '2090-12-03', startTime: '09:00', endTime: '10:00' },
          { id: 'ev-2', title: '已有安排', date: '2090-12-03', startTime: '09:30', endTime: '10:30' },
        ],
      },
    });
    assert.equal(overlappingEvents.ok, false);
    assert.equal(overlappingEvents.error.code, 'INVALID_INPUT');
    assert.equal(overlappingEvents.error.retryAction, 'edit');
    assert.match(overlappingEvents.error.message, /冲突/);
    assert.deepEqual(store.readState(), beforeConflictCheck);

    store.db.exec("CREATE TRIGGER fail_tools_write BEFORE UPDATE ON documents WHEN NEW.key='milestones' BEGIN SELECT RAISE(ABORT, '已变化'); END");
    try {
      const storageFailure = adapter.execute(store, request(read(), {
        type: 'saveMilestone', draft: { ...draft, title: '触发存储错误' },
      }, 'bridge-sqlite-fail'), opts);
      assert.equal(storageFailure.ok, false);
      assert.equal(storageFailure.error.code, 'STORAGE_ERROR');
      assert.equal(storageFailure.error.retryAction, 'retry');
      assert.equal(storageFailure.error.message, '保存失败，请重读数据后重试');
      assert.deepEqual(store.readState(), beforeConflictCheck);
    } finally {
      store.db.exec('DROP TRIGGER IF EXISTS fail_tools_write');
    }

    const rename = adapter.execute(store, request(read(), { type: 'renamePicker', id: 'imported', title: '新抽取' }, 'p1'), opts);
    assert.equal(rename.snapshot.values.picker[0].title, '新抽取');
    assert.equal(rename.snapshot.revisions.milestones, imported.snapshot.revisions.milestones);
    assert.equal(adapter.execute(store, request(read(), { type: 'deleteMilestone', id }, 'm2'), opts).snapshot.values.milestones.length, 0);

    // SQLite end-to-end: importTools strips unknown fields, trims values, rejects duplicate trimmed IDs, and keeps addOption dedup working.
    const cleanImport = adapter.execute(store, request(read(), {
      type: 'importTools',
      values: {
        milestones: [{ id: ' m-clean ', title: ' 期末考试 ', date: '2026-06-20', note: ' 带准考证 ', annual: false, injectedPayload: 'x'.repeat(500) }],
        picker: [{ id: ' p-clean ', title: ' 午饭 ', options: [' 面馆 ', ' 食堂 '], extraKey: 'hack' }],
      },
    }, 'clean-import'), opts);
    assert.ok(cleanImport.ok);
    assert.deepEqual(cleanImport.snapshot.values.milestones, [{ id: 'm-clean', title: '期末考试', date: '2026-06-20', note: '带准考证', annual: false }]);
    assert.deepEqual(cleanImport.snapshot.values.picker, [{ id: 'p-clean', title: '午饭', options: ['面馆', '食堂'] }]);
    const rawDocs = store.readPersonalToolsDocuments();
    assert.equal(rawDocs.milestones.includes('injectedPayload'), false);
    assert.equal(rawDocs.picker.includes('extraKey'), false);
    const addDup = adapter.execute(store, request(read(), { type: 'addOption', id: 'p-clean', option: '面馆' }, 'add-dup'), opts);
    assert.ok(addDup.ok);
    assert.deepEqual(addDup.snapshot.values.picker[0].options, ['面馆', '食堂']);
    const addNew = adapter.execute(store, request(read(), { type: 'addOption', id: 'p-clean', option: ' 盖饭 ' }, 'add-new'), opts);
    assert.ok(addNew.ok);
    assert.deepEqual(addNew.snapshot.values.picker[0].options, ['面馆', '食堂', '盖饭']);
    const dupMilestoneImport = adapter.execute(store, request(read(), {
      type: 'importTools',
      values: { milestones: [{ ...draft, id: 'm1' }, { ...draft, id: ' m1 ' }] },
    }, 'dup-m-import'), opts);
    assert.equal(dupMilestoneImport.error.code, 'INVALID_INPUT');
    const dupPickerImport = adapter.execute(store, request(read(), {
      type: 'importTools',
      values: { picker: [{ id: 'p1', title: 'A', options: ['x'] }, { id: ' p1 ', title: 'B', options: ['y'] }] },
    }, 'dup-p-import'), opts);
    assert.equal(dupPickerImport.error.code, 'INVALID_INPUT');
    assert.equal(read().values.milestones[0].id, 'm-clean');
    assert.equal(read().values.picker[0].id, 'p-clean');

    adapter.freeze();
    assert.throws(() => adapter.assertAdmission(), /正在关闭/);
    const restarted = createPersonalToolsAuthority(['milestones', 'picker'], () => core);
    assert.equal(restarted.execute(store, create, opts).error.code, 'OWNER_CHANGED');
    assert.equal(store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
  } finally { store.close(); }

  await verifyMainImportBackup(core);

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
  const localImport = await fake.execute(request(await fake.read(), {
    type: 'importTools',
    values: {
      milestones: [{ id: ' lm1 ', title: ' 本地重要日 ', date: '2026-09-01', note: ' 备注 ', annual: false, unknownField: 123 }],
      picker: [{ id: ' lp1 ', title: ' 本地抽取 ', options: [' 面馆 '], extra: true }],
    },
  }, 'fake-import'));
  assert.equal(localImport.ok, true);
  assert.deepEqual(localImport.snapshot.values.milestones, [{ id: 'lm1', title: '本地重要日', date: '2026-09-01', note: '备注', annual: false }]);
  assert.deepEqual(localImport.snapshot.values.picker, [{ id: 'lp1', title: '本地抽取', options: ['面馆'] }]);
  assert.equal(notifications, 2);
  unsubscribe();
  const itemId = (await fake.read()).values.milestones[0].id;
  assert.equal((await fake.execute(request(await fake.read(), { type: 'deleteMilestone', id: itemId }, 'fake-delete'))).ok, true);
  assert.equal(notifications, 2);
  console.log('PASS: PersonalTools validation, legacy shape, both write scopes, atomic import, receipts, conflicts, fake storage failure and unsubscribe');

  await verifyPickerTitleLock(core);
}

function createPickerManagerHarness() {
  const service = load('service');
  const states = [];
  const refs = [];
  const effects = [];
  const eventRefs = [];
  const timers = new Map();
  const intervals = new Map();
  let nextTimerId = 1;
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let eventCursor = 0;
  let dirtyRender = false;
  let rendering = false;

  const react = {
    useState(initial) {
      const index = stateCursor++;
      if (!(index in states)) {
        states[index] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = next => {
        const prev = states[index];
        const resolved = typeof next === 'function' ? next(prev) : next;
        if (!Object.is(prev, resolved)) {
          states[index] = resolved;
          if (rendering) dirtyRender = true;
        }
      };
      return [states[index], setState];
    },
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useEffect(fn, deps) {
      const index = effectCursor++;
      const prev = effects[index];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((value, i) => !Object.is(value, prev.deps[i]));
      effects[index] = { fn, deps, cleanup: prev?.cleanup, pending: changed };
    },
    useEffectEvent(fn) {
      const index = eventCursor++;
      if (!(index in eventRefs)) {
        const ref = { current: fn };
        eventRefs[index] = { ref, wrapper: (...args) => ref.current(...args) };
      } else {
        eventRefs[index].ref.current = fn;
      }
      return eventRefs[index].wrapper;
    },
    useLayoutEffect(fn, deps) { react.useEffect(fn, deps); },
    useCallback(fn) { return fn; },
  };

  const jsx = (type, props) => ({ type, props: props ?? {} });
  const jsxRuntime = { Fragment: 'Fragment', jsx, jsxs: jsx };
  const iconProxy = new Proxy({}, { get: (_target, prop) => String(prop) });
  const localCache = new Map();

  function loadLocalTs(relPath) {
    const clean = relPath.replace(/^\.\//, '');
    if (clean === 'service') return service;
    if (localCache.has(clean)) return localCache.get(clean);
    const tsFile = path.join(__dirname, '../modules/personal-tools', clean + '.ts');
    const tsxFile = path.join(__dirname, '../modules/personal-tools', clean + '.tsx');
    const file = fs.existsSync(tsFile) ? tsFile : tsxFile;
    const source = fs.readFileSync(file, 'utf8');
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const exports = {};
    const fakeWindow = {
      setTimeout(fn) {
        const id = nextTimerId++;
        timers.set(id, fn);
        return id;
      },
      clearTimeout(id) { timers.delete(id); },
      setInterval(fn) {
        const id = nextTimerId++;
        intervals.set(id, fn);
        return id;
      },
      clearInterval(id) { intervals.delete(id); },
      addEventListener() {},
      removeEventListener() {},
    };
    const sandboxRequire = spec => {
      if (spec === 'react') return react;
      if (spec === 'react/jsx-runtime') return jsxRuntime;
      if (spec === 'lucide-react') return iconProxy;
      if (spec === '@/components/ui/button') return { Button: 'Button' };
      if (spec === '@/components/ui/dialog') {
        return {
          DialogContent: 'DialogContent',
          DialogDescription: 'DialogDescription',
          DialogFooter: 'DialogFooter',
          DialogHeader: 'DialogHeader',
          DialogTitle: 'DialogTitle',
        };
      }
      if (spec === '@/components/ui/textarea') return { Textarea: 'Textarea' };
      if (spec === '@/components/ui/input') return { Input: 'Input' };
      if (spec.startsWith('./')) return loadLocalTs(spec);
      throw new Error(`Unexpected import in PickerManager test harness: ${spec}`);
    };
    vm.runInThisContext(`(function(exports,require,window){${code}\n})`, { filename: file })(exports, sandboxRequire, fakeWindow);
    localCache.set(clean, exports);
    return exports;
  }

  const { PickerManager } = loadLocalTs('picker-manager');

  function render(props) {
    let tree = null;
    for (let pass = 0; pass < 10; pass++) {
      stateCursor = 0;
      refCursor = 0;
      effectCursor = 0;
      eventCursor = 0;
      dirtyRender = false;
      rendering = true;
      try {
        tree = PickerManager(props);
      } finally {
        rendering = false;
      }
      if (!dirtyRender) break;
    }
    for (const effect of effects) {
      if (effect && effect.pending) {
        effect.pending = false;
        effect.cleanup?.();
        effect.cleanup = effect.fn();
      }
    }
    return tree;
  }

  function flushTimers() {
    const queued = [...timers.entries()];
    timers.clear();
    for (const [, fn] of queued) fn();
  }

  async function flushMicrotasks() {
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  function unmount() {
    for (const effect of effects) effect?.cleanup?.();
    timers.clear();
  }

  return { render, flushTimers, flushMicrotasks, unmount, intervals };
}

function collectNodes(node, predicate, out = []) {
  if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && 'children' in node.props) collectNodes(node.props.children, predicate, out);
  return out;
}

function nodeText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  return node.props && 'children' in node.props ? nodeText(node.props.children) : '';
}

function findButton(tree, label) {
  return collectNodes(tree, node => (node.type === 'Button' || node.type === 'button') && nodeText(node).includes(label))[0];
}

function findTitleInput(tree) {
  return collectNodes(tree, node => node.type === 'Input' && node.props['aria-label'] === '项目名称')[0];
}

function findAlert(tree) {
  return collectNodes(tree, node => node.type === 'p' && node.props.role === 'alert')[0];
}

function makeSnapshot(seq, picker) {
  return {
    generation: 'gen-1',
    seq,
    ownedKeys: ['milestones', 'picker'],
    revisions: { milestones: '0', picker: String(seq) },
    values: { milestones: [], picker: structuredClone(picker) },
  };
}

async function verifyPickerTitleLock(core) {
  const lunch = { id: 'lunch', title: '午饭吃乜', options: ['面馆', '盖饭'] };
  const dinner = { id: 'dinner', title: '晚饭吃乜', options: ['小炒', '外卖'] };

  // A refresh can replace a list even while the tabs are locked for a draw.
  {
    const harness = createPickerManagerHarness();
    const session = { activeId: lunch.id, result: '', setResult: value => { session.result = value; } };
    let snapshot = makeSnapshot(1, [lunch, dinner]);
    const render = () => harness.render({ model: { ready: true, values: snapshot.values, snapshot }, session });
    findButton(render(), '抽取').props.onClick();
    const running = render();
    for (const label of [dinner.title, '新建项目', '删除项目', '恢复示例', '添加']) {
      assert.equal(findButton(running, label).props.disabled, true, label);
    }
    const tick = [...harness.intervals.values()][0];
    tick();
    assert.ok(lunch.options.includes(session.result));
    snapshot = makeSnapshot(2, [dinner]);
    session.activeId = dinner.id;
    render();
    assert.equal(harness.intervals.size, 0);
    tick();
    assert.equal(session.result, '');
    assert.equal(findButton(render(), dinner.title).props.disabled, false);
    harness.unmount();
  }

  // (a1) Stale pendingTitle clears automatically when target ID disappears from lists, unblocking controls and never resurrecting.
  {
    const harness = createPickerManagerHarness();
    const sent = [];
    let dirty = false;
    let snapshot = makeSnapshot(1, [lunch, dinner]);
    const session = { activeId: 'lunch', result: '', select(id) { this.activeId = id; }, setResult() {}, drawFromOptions: async () => '' };
    const model = () => ({
      values: snapshot.values,
      ready: true,
      snapshot,
      refresh: async () => snapshot,
      send: async (command, basis) => { sent.push({ command, basis }); return snapshot; },
    });
    const renderCurrent = () => harness.render({ model: model(), session, onDirty: value => { dirty = value; } });

    let tree = renderCurrent();
    findTitleInput(tree).props.onChange({ target: { value: '午饭改名' } });
    tree = renderCurrent();
    assert.equal(findTitleInput(tree).props.value, '午饭改名');
    assert.equal(findButton(tree, '晚饭吃乜').props.disabled, true, 'valid pendingTitle should guard controls while editing');
    assert.equal(dirty, true);

    // Another window deletes `lunch` before debounce fires.
    snapshot = makeSnapshot(2, [dinner]);
    session.activeId = 'dinner';
    tree = renderCurrent();
    harness.flushTimers();
    await harness.flushMicrotasks();
    tree = renderCurrent();

    assert.equal(sent.length, 0, 'deleted picker must not send a doomed renamePicker command');
    assert.equal(findTitleInput(tree).props.value, '晚饭吃乜', 'title input should display remaining active picker title');
    assert.equal(findButton(tree, '晚饭吃乜').props.disabled, false, 'tab button must be unblocked once target ID disappears');
    assert.equal(findButton(tree, '删除项目').props.disabled, false, 'delete button must be unblocked');
    assert.equal(findButton(tree, '添加').props.disabled, false, 'add option button must be unblocked');
    assert.equal(findButton(tree, '新建项目').props.disabled, false, 'create picker button must be unblocked');
    assert.equal(findButton(tree, '恢复示例').props.disabled, false, 'reset pickers button must be unblocked');
    assert.equal(findButton(tree, '抽取').props.disabled, false, 'draw button must be unblocked');
    assert.equal(dirty, false, 'onDirty must clear when stale pendingTitle is dropped');

    // Restoring `lunch` via reset must NOT resurrect the discarded stale pendingTitle.
    snapshot = makeSnapshot(3, [lunch, dinner]);
    session.activeId = 'lunch';
    tree = renderCurrent();
    harness.flushTimers();
    await harness.flushMicrotasks();
    tree = renderCurrent();
    assert.equal(sent.length, 0, 'restoring an ID must not resurrect stale pendingTitle');
    assert.equal(findTitleInput(tree).props.value, '午饭吃乜');
    assert.equal(findButton(tree, '恢复示例').props.disabled, false);
    harness.unmount();
  }

  // (a2) NOT_FOUND when the last picker is deleted while debounced rename fires must unblock create/reset controls and hide retry.
  {
    const harness = createPickerManagerHarness();
    const only = { id: 'only', title: '唯一项目', options: ['甲', '乙'] };
    let dirty = false;
    let snapshot = makeSnapshot(1, [only]);
    const session = { activeId: 'only', result: '', select(id) { this.activeId = id; }, setResult() {}, drawFromOptions: async () => '' };
    let attempts = 0;
    const model = () => ({
      values: snapshot.values,
      ready: true,
      snapshot,
      refresh: async () => snapshot,
      send: async () => {
        attempts++;
        snapshot = makeSnapshot(2, []);
        session.activeId = undefined;
        throw new core.PersonalToolsError('NOT_FOUND', '记录已被删除，请刷新后重试');
      },
    });
    const renderCurrent = () => harness.render({ model: model(), session, onDirty: value => { dirty = value; } });

    let tree = renderCurrent();
    findTitleInput(tree).props.onChange({ target: { value: '改名中的唯一项目' } });
    renderCurrent();
    harness.flushTimers();
    await harness.flushMicrotasks();
    tree = renderCurrent();

    assert.equal(attempts, 1);
    assert.match(nodeText(findAlert(tree)), /记录已被删除/);
    assert.equal(findTitleInput(tree), undefined, 'title input disappears when no pickers remain');
    assert.equal(findButton(tree, '重试保存项目名称'), undefined, 'retry button must not remain for a deleted picker');
    assert.equal(findButton(tree, '放弃名称修改'), undefined, 'discard button must not remain once pendingTitle is cleared');
    assert.equal(findButton(tree, '新建项目').props.disabled, false, 'create button must be unblocked after NOT_FOUND');
    assert.equal(findButton(tree, '恢复示例').props.disabled, false, 'reset button must be unblocked after NOT_FOUND');
    assert.equal(dirty, false);
    harness.unmount();
  }

  // (a3) NOT_FOUND clears pendingTitle immediately even if lists has not refreshed yet.
  {
    const harness = createPickerManagerHarness();
    const snapshot = makeSnapshot(1, [lunch]);
    const session = { activeId: 'lunch', result: '', select() {}, setResult() {}, drawFromOptions: async () => '' };
    const model = () => ({
      values: snapshot.values,
      ready: true,
      snapshot,
      refresh: async () => snapshot,
      send: async () => { throw new core.PersonalToolsError('NOT_FOUND', '记录已被删除，请刷新后重试'); },
    });
    const renderCurrent = () => harness.render({ model: model(), session });

    let tree = renderCurrent();
    findTitleInput(tree).props.onChange({ target: { value: '幽灵修改' } });
    renderCurrent();
    harness.flushTimers();
    await harness.flushMicrotasks();
    tree = renderCurrent();

    assert.equal(findButton(tree, '重试保存项目名称'), undefined, 'NOT_FOUND must clear pendingTitle even before lists refreshes');
    assert.equal(findButton(tree, '删除项目').props.disabled, false, 'controls must unlock immediately on NOT_FOUND');
    harness.unmount();
  }

  // (a4) VERSION_CONFLICT whose refresh removes/replaces the edited picker must also clear pendingTitle and unlock controls.
  {
    const harness = createPickerManagerHarness();
    const custom = { id: 'custom-1', title: '临时列表', options: ['A', 'B'] };
    let snapshot = makeSnapshot(1, [custom]);
    const session = { activeId: 'custom-1', result: '', select(id) { this.activeId = id; }, setResult() {}, drawFromOptions: async () => '' };
    const model = () => ({
      values: snapshot.values,
      ready: true,
      snapshot,
      refresh: async () => snapshot,
      send: async () => {
        snapshot = makeSnapshot(2, [lunch, dinner]);
        session.activeId = 'lunch';
        throw new core.PersonalToolsError('VERSION_CONFLICT', '数据已在其他操作中更新。草稿已保留，请核对后重试');
      },
    });
    const renderCurrent = () => harness.render({ model: model(), session });

    let tree = renderCurrent();
    findTitleInput(tree).props.onChange({ target: { value: '即将被替换的名称' } });
    renderCurrent();
    harness.flushTimers();
    await harness.flushMicrotasks();
    tree = renderCurrent();

    assert.equal(findTitleInput(tree).props.value, '午饭吃乜', 'active input switches to remaining persisted title');
    assert.equal(findButton(tree, '重试保存项目名称'), undefined, 'retry button must not remain when refreshed lists no longer contain target ID');
    assert.equal(findButton(tree, '放弃名称修改'), undefined);
    assert.equal(findButton(tree, '晚饭吃乜').props.disabled, false, 'tabs must unlock when refreshed lists drop target ID');
    assert.equal(findButton(tree, '恢复示例').props.disabled, false, 'reset button must unlock');
    harness.unmount();
  }

  // (b1) Transient VERSION_CONFLICT when target picker still exists preserves draft for retry, and retry succeeds with latest snapshot.
  {
    const harness = createPickerManagerHarness();
    let snapshot = makeSnapshot(1, [lunch, dinner]);
    const session = { activeId: 'lunch', result: '', select(id) { this.activeId = id; }, setResult() {}, drawFromOptions: async () => '' };
    const calls = [];
    const model = () => ({
      values: snapshot.values,
      ready: true,
      snapshot,
      refresh: async () => snapshot,
      send: async (command, basis) => {
        calls.push({ command, basis });
        if (calls.length === 1) {
          snapshot = makeSnapshot(2, [{ ...lunch, options: ['面馆', '盖饭', '轻食'] }, dinner]);
          throw new core.PersonalToolsError('VERSION_CONFLICT', '数据已在其他操作中更新。草稿已保留，请核对后重试');
        }
        snapshot = makeSnapshot(3, [{ ...snapshot.values.picker[0], title: command.title }, dinner]);
        return snapshot;
      },
    });
    const renderCurrent = () => harness.render({ model: model(), session });

    let tree = renderCurrent();
    findTitleInput(tree).props.onChange({ target: { value: '今日午餐' } });
    renderCurrent();
    harness.flushTimers();
    await harness.flushMicrotasks();
    tree = renderCurrent();

    assert.match(nodeText(findAlert(tree)), /草稿已保留/);
    assert.equal(findTitleInput(tree).props.value, '今日午餐', 'draft must be preserved after VERSION_CONFLICT');
    assert.equal(findButton(tree, '晚饭吃乜').props.disabled, true, 'controls remain guarded while valid draft awaits retry or discard');
    const retryButton = findButton(tree, '重试保存项目名称');
    const discardButton = findButton(tree, '放弃名称修改');
    assert.ok(retryButton, 'retry button must render on transient VERSION_CONFLICT');
    assert.ok(discardButton, 'discard button must render next to retry button on transient VERSION_CONFLICT');

    retryButton.props.onClick();
    await harness.flushMicrotasks();
    tree = renderCurrent();

    assert.equal(calls.length, 2);
    assert.equal(calls[1].basis.seq, 2, 'retry must use the refreshed snapshot basis');
    assert.equal(findTitleInput(tree).props.value, '今日午餐');
    assert.equal(findAlert(tree), undefined, 'error clears after retry succeeds');
    assert.equal(findButton(tree, '重试保存项目名称'), undefined);
    assert.equal(findButton(tree, '晚饭吃乜').props.disabled, false, 'controls unlock after retry succeeds');
    harness.unmount();
  }

  // (b2) Transient network error preserves draft AND explicit discard restores persisted title without mutating lists.
  {
    const harness = createPickerManagerHarness();
    const initialLists = [structuredClone(lunch), structuredClone(dinner)];
    const snapshot = makeSnapshot(1, initialLists);
    const session = { activeId: 'lunch', result: '', select(id) { this.activeId = id; }, setResult() {}, drawFromOptions: async () => '' };
    let dirty = false;
    let sendCalls = 0;
    const model = () => ({
      values: snapshot.values,
      ready: true,
      snapshot,
      refresh: async () => snapshot,
      send: async () => {
        sendCalls++;
        throw new Error('网络连接中断，请重试');
      },
    });
    const renderCurrent = () => harness.render({ model: model(), session, onDirty: value => { dirty = value; } });

    let tree = renderCurrent();
    findTitleInput(tree).props.onChange({ target: { value: '未保存草稿' } });
    renderCurrent();
    harness.flushTimers();
    await harness.flushMicrotasks();
    tree = renderCurrent();

    assert.equal(sendCalls, 1);
    assert.match(nodeText(findAlert(tree)), /网络连接中断/);
    assert.equal(findTitleInput(tree).props.value, '未保存草稿');
    assert.equal(findButton(tree, '删除项目').props.disabled, true);
    const discardButton = findButton(tree, '放弃名称修改');
    assert.ok(discardButton, 'discard button must render on transient network error');

    discardButton.props.onClick();
    tree = renderCurrent();
    harness.flushTimers();
    await harness.flushMicrotasks();
    tree = renderCurrent();

    assert.equal(sendCalls, 1, 'discarding draft must not send any write command');
    assert.deepEqual(snapshot.values.picker, initialLists, 'discarding draft must not mutate lists');
    assert.equal(findTitleInput(tree).props.value, '午饭吃乜', 'discarding draft must restore current persisted title');
    assert.equal(findAlert(tree), undefined, 'discarding draft must clear error');
    assert.equal(findButton(tree, '重试保存项目名称'), undefined);
    assert.equal(findButton(tree, '放弃名称修改'), undefined);
    assert.equal(findButton(tree, '晚饭吃乜').props.disabled, false, 'tabs must unlock after discard');
    assert.equal(findButton(tree, '删除项目').props.disabled, false, 'delete button must unlock after discard');
    assert.equal(findButton(tree, '恢复示例').props.disabled, false, 'reset button must unlock after discard');
    assert.equal(dirty, false, 'onDirty must clear after discard');
    harness.unmount();
  }

  // Direct unit tests for picker-title-draft pure helpers.
  const draftHelper = load('picker-title-draft');
  const pending = { id: 'lunch', value: '改名草稿', basis: makeSnapshot(1, [lunch, dinner]) };
  assert.equal(draftHelper.reconcilePendingTitle(null, [lunch]), null);
  assert.equal(draftHelper.reconcilePendingTitle(pending, [dinner]), null);
  assert.equal(draftHelper.reconcilePendingTitle(pending, []), null);
  assert.equal(draftHelper.reconcilePendingTitle(pending, [lunch, dinner], 'NOT_FOUND'), null);
  assert.equal(draftHelper.reconcilePendingTitle(pending, [lunch, dinner], 'VERSION_CONFLICT'), pending);
  assert.equal(draftHelper.reconcilePendingTitle(pending, [lunch, dinner], 'STORAGE_ERROR'), pending);
  assert.equal(draftHelper.reconcilePendingTitle(pending, [lunch, dinner], 'OUTCOME_UNKNOWN'), pending);
  assert.equal(draftHelper.reconcilePendingTitle(pending, [lunch, dinner]), pending);
  assert.equal(draftHelper.isPickerControlsDisabled(false, true, pending, [dinner]), false);
  assert.equal(draftHelper.isPickerControlsDisabled(false, true, pending, [lunch], 'NOT_FOUND'), false);
  assert.equal(draftHelper.isPickerControlsDisabled(false, true, pending, [lunch], 'VERSION_CONFLICT'), true);
  assert.equal(draftHelper.resolveEditingTitle(pending, lunch), '改名草稿');
  assert.equal(draftHelper.resolveEditingTitle(null, lunch), '午饭吃乜');
  assert.equal(draftHelper.resolveEditingTitle(pending, dinner), '晚饭吃乜');
  assert.equal(draftHelper.resolveEditingTitle(null, undefined), '');

  console.log('PASS: PickerManager stale title reconciliation, NOT_FOUND unblock, transient retry and discard');
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });

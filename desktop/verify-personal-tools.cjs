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

  await verifyPickerTitleLock(core);

  await verifyMilestoneManagerBasis();
  console.log('PASS: MilestoneManager edit basis reconciliation on self-delete, edited-item delete, and external concurrent conflict');
}

function createPickerManagerHarness() {
  const service = load('service');
  const states = [];
  const refs = [];
  const effects = [];
  const eventRefs = [];
  const timers = new Map();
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
      setInterval() { return nextTimerId++; },
      clearInterval() {},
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

  return { render, flushTimers, flushMicrotasks, unmount };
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


function loadMilestoneManager(reactHooks) {
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const cache = new Map();
  const externals = {
    react: reactHooks,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'lucide-react': { Cake: 'Cake', Pencil: 'Pencil', Plus: 'Plus', Trash2: 'Trash2' },
    '@/components/ui/button': { Button: 'Button' },
    '@/components/ui/dialog': {
      DialogContent: 'DialogContent', DialogDescription: 'DialogDescription',
      DialogFooter: 'DialogFooter', DialogHeader: 'DialogHeader', DialogTitle: 'DialogTitle',
    },
    '@/components/ui/input': { Input: 'Input' },
    '@/components/ui/switch': { Switch: 'Switch' },
    './important-dates': {
      calendarDays: () => 1,
      countdownLabel: () => '明天',
      occurrence: item => item.date,
    },
  };
  function requireLocal(spec) {
    if (Object.hasOwn(externals, spec)) return externals[spec];
    const name = spec.replace(/^\.\//, '');
    if (cache.has(name)) return cache.get(name);
    const tsxPath = path.join(__dirname, '../modules/personal-tools', name + '.tsx');
    const tsPath = path.join(__dirname, '../modules/personal-tools', name + '.ts');
    const file = fs.existsSync(tsxPath) ? tsxPath : tsPath;
    const source = fs.readFileSync(file, 'utf8');
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const exports = {};
    cache.set(name, exports);
    vm.runInThisContext(`(function(exports,require){${code}\n})`, { filename: file })(exports, requireLocal);
    return exports;
  }
  return {
    MilestoneManager: requireLocal('./milestone-manager').MilestoneManager,
    client: requireLocal('./client'),
  };
}

function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (predicate(node)) return node;
  return findNode(node.props?.children, predicate);
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.props?.children);
}

async function mountMilestoneManager(initialMilestones) {
  const { createLocalToolsPort } = load('local-port');
  const states = [];
  const refs = [];
  const effects = [];
  let stateIndex = 0;
  let refIndex = 0;
  let effectIndex = 0;
  let idIndex = 0;
  const reactHooks = {
    useState(initial) {
      const index = stateIndex++;
      if (index >= states.length) {
        states.push(typeof initial === 'function' ? initial() : initial);
      }
      const setState = next => {
        states[index] = typeof next === 'function' ? next(states[index]) : next;
      };
      return [states[index], setState];
    },
    useRef(initial) {
      const index = refIndex++;
      if (index >= refs.length) refs.push({ current: initial });
      return refs[index];
    },
    useId() { return `:milestone-id-${idIndex++}:`; },
    useEffect(fn, deps) {
      const index = effectIndex++;
      const prev = effects[index];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length ||
        deps.some((value, i) => !Object.is(value, prev.deps[i]));
      if (changed) {
        prev?.cleanup?.();
        const cleanup = fn();
        effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
      }
    },
    useCallback(fn) { return fn; },
  };
  const { MilestoneManager, client } = loadMilestoneManager(reactHooks);
  const port = createLocalToolsPort({ milestones: initialMilestones }, async () => {});
  let snapshot = await port.read();
  let pending = Promise.resolve();
  let dirty = false;
  const notices = [];

  function track(promise) {
    pending = pending.then(() => promise.catch(() => {}));
    return promise;
  }

  async function refresh() {
    return track((async () => {
      snapshot = await port.read();
      return snapshot;
    })());
  }

  async function send(command, basis) {
    return track((async () => {
      const current = basis ?? snapshot;
      const result = await port.execute(client.makeToolRequest(command, current));
      if (!result.ok && result.error.retryAction !== 'edit') {
        snapshot = await port.read();
      }
      const next = client.requireToolResult(result);
      snapshot = next;
      return next;
    })());
  }

  function render() {
    stateIndex = 0;
    refIndex = 0;
    effectIndex = 0;
    idIndex = 0;
    const model = {
      values: snapshot.values,
      ready: true,
      snapshot,
      send,
      refresh,
    };
    return MilestoneManager({
      model,
      today: '2026-11-28',
      onClose: () => {},
      onNotice: message => notices.push(message),
      onDirty: value => { dirty = value; },
    });
  }

  async function settle() {
    for (let step = 0; step < 20; step++) {
      const before = pending;
      await before;
      await new Promise(resolve => setImmediate(resolve));
      if (pending === before) break;
    }
    return render();
  }

  return {
    port,
    client,
    render,
    settle,
    refresh,
    getSnapshot: () => snapshot,
    getDirty: () => dirty,
    notices,
    async externalSave(id, draftPatch) {
      const current = await port.read();
      const target = current.values.milestones.find(item => item.id === id);
      assert.ok(target, `missing milestone ${id}`);
      const res = await port.execute(client.makeToolRequest({
        type: 'saveMilestone', id, draft: { title: target.title, date: target.date, note: target.note, annual: target.annual, ...draftPatch },
      }, current));
      assert.equal(res.ok, true);
      return res.snapshot;
    },
  };
}

async function verifyMilestoneManagerBasis() {
  const seed = [
    { id: 'ms_a', title: '期末考试', date: '2026-12-20', note: '主科', annual: false },
    { id: 'ms_b', title: '体测', date: '2026-12-10', note: '', annual: false },
    { id: 'ms_c', title: '答辩', date: '2026-12-28', note: '', annual: false },
  ];

  // (a) Deleting unrelated milestones B and C while editing A advances edit basis so saving A succeeds without VERSION_CONFLICT.
  {
    const ui = await mountMilestoneManager(seed);
    let tree = ui.render();
    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '编辑期末考试').props.onClick();
    tree = ui.render();
    findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.onChange({ target: { value: '期末考试（修订）' } });
    tree = ui.render();
    assert.equal(ui.getDirty(), true);

    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '删除体测').props.onClick();
    tree = await ui.settle();
    assert.equal(findNode(tree, n => n.type === 'p' && n.props.role === 'alert'), null);
    assert.equal(findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.value, '期末考试（修订）');
    assert.equal(ui.getDirty(), true);

    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '删除答辩').props.onClick();
    tree = await ui.settle();
    assert.equal(findNode(tree, n => n.type === 'p' && n.props.role === 'alert'), null);

    findNode(tree, n => n.type === 'form' && n.props.className === 'milestone-form').props.onSubmit({ preventDefault() {} });
    tree = await ui.settle();
    const alert = findNode(tree, n => n.type === 'p' && n.props.role === 'alert');
    assert.equal(alert ? textOf(alert) : '', '', 'saving edited milestone A after deleting unrelated milestones must not fail with VERSION_CONFLICT');
    const stored = (await ui.port.read()).values.milestones;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].id, 'ms_a');
    assert.equal(stored[0].title, '期末考试（修订）');
    assert.equal(ui.getDirty(), false);
  }

  // (b) Deleting the currently edited milestone A exits edit mode cleanly and clears the form.
  {
    const ui = await mountMilestoneManager(seed.slice(0, 2));
    let tree = ui.render();
    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '编辑期末考试').props.onClick();
    tree = ui.render();
    findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.onChange({ target: { value: '即将被删除的草稿' } });
    tree = ui.render();
    assert.equal(ui.getDirty(), true);

    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '删除期末考试').props.onClick();
    tree = await ui.settle();
    assert.equal(findNode(tree, n => n.type === 'p' && n.props.role === 'alert'), null);
    assert.equal(findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.value, '');
    assert.equal(findNode(tree, n => n.type === 'Button' && textOf(n) === '取消编辑'), null);
    assert.equal(textOf(findNode(tree, n => n.type === 'Button' && n.props.type === 'submit')), '添加');
    assert.equal(ui.getDirty(), false);

    // Submitting a fresh milestone afterwards creates a new record instead of updating deleted ms_a (NOT_FOUND).
    findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.onChange({ target: { value: '新重要日' } });
    findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日日期').props.onChange({ target: { value: '2026-12-31' } });
    tree = ui.render();
    findNode(tree, n => n.type === 'form' && n.props.className === 'milestone-form').props.onSubmit({ preventDefault() {} });
    tree = await ui.settle();
    assert.equal(findNode(tree, n => n.type === 'p' && n.props.role === 'alert'), null);
    const stored = (await ui.port.read()).values.milestones;
    assert.equal(stored.some(item => item.title === '新重要日'), true);
    assert.equal(stored.some(item => item.id === 'ms_a'), false);
  }

  // (c1) External concurrent modification of A (refreshed into model) followed by deleting unrelated B
  // MUST keep old basis for A so saving A still triggers VERSION_CONFLICT and protects user edits.
  {
    const ui = await mountMilestoneManager(seed.slice(0, 2));
    let tree = ui.render();
    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '编辑期末考试').props.onClick();
    tree = ui.render();
    findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.onChange({ target: { value: '本地未提交修改' } });
    tree = ui.render();

    await ui.externalSave('ms_a', { note: '另一窗口已修改' });
    await ui.refresh();
    tree = ui.render();

    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '删除体测').props.onClick();
    tree = await ui.settle();
    assert.equal(findNode(tree, n => n.type === 'p' && n.props.role === 'alert'), null);

    findNode(tree, n => n.type === 'form' && n.props.className === 'milestone-form').props.onSubmit({ preventDefault() {} });
    tree = await ui.settle();
    const alert = findNode(tree, n => n.type === 'p' && n.props.role === 'alert');
    assert.match(alert ? textOf(alert) : '', /草稿已保留/, 'external edit to A must still raise VERSION_CONFLICT after deleting B');
    assert.equal(findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.value, '本地未提交修改');
    const storedA = (await ui.port.read()).values.milestones.find(item => item.id === 'ms_a');
    assert.equal(storedA.note, '另一窗口已修改');
  }

  // (c2) External concurrent modification of A BEFORE local model refreshes, followed by deleting B
  // (which hits VERSION_CONFLICT on delete), MUST NOT overwrite A's edit basis during delete conflict handling.
  {
    const ui = await mountMilestoneManager(seed.slice(0, 2));
    let tree = ui.render();
    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '编辑期末考试').props.onClick();
    tree = ui.render();
    findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.onChange({ target: { value: '本地草稿不应覆盖远端' } });
    tree = ui.render();

    await ui.externalSave('ms_a', { note: '远端并发写入' });
    // Intentionally do NOT call ui.refresh() first so deleteMilestone hits VERSION_CONFLICT.
    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '删除体测').props.onClick();
    tree = await ui.settle();
    assert.match(textOf(findNode(tree, n => n.type === 'p' && n.props.role === 'alert')), /草稿已保留/);

    // Now clicking Save on A must STILL trigger VERSION_CONFLICT instead of silently overwriting remote edit.
    findNode(tree, n => n.type === 'form' && n.props.className === 'milestone-form').props.onSubmit({ preventDefault() {} });
    tree = await ui.settle();
    const alert = findNode(tree, n => n.type === 'p' && n.props.role === 'alert');
    assert.match(alert ? textOf(alert) : '', /草稿已保留/, 'delete conflict must not advance active edit basis for A');
    const storedA = (await ui.port.read()).values.milestones.find(item => item.id === 'ms_a');
    assert.equal(storedA.note, '远端并发写入');

    // After the explicit save conflict refreshes basis, a deliberate second Save succeeds.
    findNode(tree, n => n.type === 'form' && n.props.className === 'milestone-form').props.onSubmit({ preventDefault() {} });
    tree = await ui.settle();
    assert.equal(findNode(tree, n => n.type === 'p' && n.props.role === 'alert'), null);
    assert.equal((await ui.port.read()).values.milestones.find(item => item.id === 'ms_a').title, '本地草稿不应覆盖远端');
  }

  // (d) Deleting a milestone while composing a brand-new milestone keeps the new draft intact.
  {
    const ui = await mountMilestoneManager(seed.slice(0, 2));
    let tree = ui.render();
    findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.onChange({ target: { value: '新建草稿' } });
    findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日日期').props.onChange({ target: { value: '2026-12-25' } });
    tree = ui.render();
    findNode(tree, n => n.type === 'button' && n.props['aria-label'] === '删除体测').props.onClick();
    tree = await ui.settle();
    assert.equal(findNode(tree, n => n.type === 'Input' && n.props['aria-label'] === '重要日名称').props.value, '新建草稿');
    findNode(tree, n => n.type === 'form' && n.props.className === 'milestone-form').props.onSubmit({ preventDefault() {} });
    tree = await ui.settle();
    assert.equal(findNode(tree, n => n.type === 'p' && n.props.role === 'alert'), null);
    assert.equal((await ui.port.read()).values.milestones.some(item => item.title === '新建草稿'), true);
  }

  verifyMilestoneEditStateHelpers();
}

function verifyMilestoneEditStateHelpers() {
  const {
    blankMilestoneDraft,
    createMilestoneEditState,
    reconcileEditAfterConflict,
    reconcileEditAfterDelete,
  } = load('milestone-edit-state');
  const itemA = { id: 'a', title: 'A', date: '2026-12-01', note: 'n1', annual: false };
  const itemB = { id: 'b', title: 'B', date: '2026-12-02', note: '', annual: false };
  const snap = (seq, rev, milestones, generation = 'gen-1') => ({
    generation,
    seq,
    ownedKeys: ['milestones', 'picker'],
    revisions: { milestones: String(rev), picker: '0' },
    values: { milestones, picker: [] },
  });

  const basis3 = snap(3, 3, [itemA, itemB]);
  const editingA = {
    ...createMilestoneEditState(itemA, basis3),
    draft: { title: 'A-edited', date: '2026-12-01', note: 'n1', annual: false },
  };

  // Unrelated delete with unchanged A advances basis and preserves draft.
  const next4 = snap(4, 4, [itemA]);
  const advanced = reconcileEditAfterDelete(editingA, 'b', next4);
  assert.equal(advanced.editing, itemA);
  assert.deepEqual(advanced.draft, editingA.draft);
  assert.equal(advanced.basis, next4);

  // Deleting edited item A exits edit mode cleanly.
  const nextSelf = snap(4, 4, [itemB]);
  const cleared = reconcileEditAfterDelete(editingA, 'a', nextSelf);
  assert.equal(cleared.editing, undefined);
  assert.deepEqual(cleared.draft, blankMilestoneDraft);
  assert.equal(cleared.basis, nextSelf);

  // External changes to any persisted field of A (title, date, note, annual) block basis advancement.
  for (const patch of [{ title: 'A-ext' }, { date: '2026-12-09' }, { note: 'ext' }, { annual: true }]) {
    const mutated = snap(5, 5, [{ ...itemA, ...patch }]);
    const kept = reconcileEditAfterDelete(editingA, 'b', mutated);
    assert.equal(kept.basis, basis3);
    assert.deepEqual(kept.draft, editingA.draft);
  }

  // External deletion of A (missing from next list), generation mismatch, stale seq, or null basis all preserve old basis.
  assert.equal(reconcileEditAfterDelete(editingA, 'b', snap(5, 5, [])).basis, basis3);
  assert.equal(reconcileEditAfterDelete(editingA, 'b', snap(5, 5, [itemA], 'gen-2')).basis, basis3);
  assert.equal(reconcileEditAfterDelete(editingA, 'b', snap(2, 4, [itemA])).basis, basis3);
  assert.equal(reconcileEditAfterDelete({ ...editingA, basis: null }, 'b', next4).basis, null);

  // New-milestone draft (editing === undefined) is preserved across deletes.
  const composing = { editing: undefined, draft: { title: 'New', date: '2026-12-15', note: '', annual: true }, basis: basis3 };
  const afterDeleteWhileNew = reconcileEditAfterDelete(composing, 'b', next4);
  assert.equal(afterDeleteWhileNew.editing, undefined);
  assert.deepEqual(afterDeleteWhileNew.draft, composing.draft);
  assert.equal(afterDeleteWhileNew.basis, next4);

  // Conflict reconciliation refreshes basis on saveMilestone or idle state, but never overwrites active edit basis on deleteMilestone.
  assert.equal(reconcileEditAfterConflict(editingA, 'deleteMilestone', next4).basis, basis3);
  assert.equal(reconcileEditAfterConflict(editingA, 'saveMilestone', next4).basis, next4);
  assert.equal(reconcileEditAfterConflict(composing, 'deleteMilestone', next4).basis, next4);
}

void verify().catch(error => { console.error(error); process.exitCode = 1; });

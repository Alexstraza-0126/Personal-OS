const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { hasWorkoutChanges, saveBeforeSwitch } = load(path.resolve(__dirname, '../modules/fitness/draft-switch.ts'));
test('switch only after a confirmed save of the current draft', async () => {
  const draft = { id: 'a', rawLog: '合成未提交' };
  assert.equal(hasWorkoutChanges(draft, JSON.stringify(draft)), false);
  assert.equal(hasWorkoutChanges(draft, '{}'), true);
  assert.equal(await saveBeforeSwitch(draft, () => draft, async () => false), false);
  await assert.rejects(saveBeforeSwitch(draft, () => draft, async () => { throw new Error('离线'); }), /离线/);
  assert.equal(await saveBeforeSwitch(draft, () => ({ ...draft, rawLog: '已更改' }), () => true), false);
  assert.equal(await saveBeforeSwitch(draft, () => draft, () => true), true);
});

test('the list and dashboard may refer to the same plan with different object snapshots', () => {
  const { openingCurrentPlan } = load(path.resolve(__dirname, '../modules/fitness/draft-switch.ts'));
  const listed = { id: 'a', title: '原计划', status: 'planned' };
  const current = { ...listed, title: '新标题' };
  const dashboard = { ...listed };
  assert.equal(openingCurrentPlan(current, dashboard), true);
  assert.equal(openingCurrentPlan(current, { ...listed, id: 'b' }), false);
  assert.equal(openingCurrentPlan(null, dashboard), false);
  assert.equal(hasWorkoutChanges(current, JSON.stringify(listed)), true);
});

void test('untouched generated plans and slot-prefilled plans recover even before their first save', () => {
  const mod = name => load(path.resolve(__dirname, '../modules/fitness', name + '.ts'));
  const { readWorkoutDraft, writeWorkoutDraft } = mod('workout-draft');
  const { persistedBaseline } = mod('draft-switch');
  const { slotPrefill } = mod('slot-prefill');
  const { exercise, normalizeWorkout } = mod('health');
  const values = new Map();
  const store = { setItem: (k, v) => values.set(k, v), getItem: k => values.get(k), removeItem: k => values.delete(k) };
  const suggested = normalizeWorkout({ id: 'new', title: '上肢 · 基础', date: '2026-12-22', startTime: '10:00',
    duration: 45, status: 'planned', exerciseEntries: ['卧推','划船','推举'].map((name, i) => exercise(name, i)) });
  for (const draft of [suggested, { ...suggested, ...slotPrefill({ date: '2026-12-23', startTime: '08:05', minutes: 30 }, 45) }]) {
    assert.equal(hasWorkoutChanges(draft, JSON.stringify(draft)), false);
    writeWorkoutDraft(draft, persistedBaseline(draft, []), store);
    const restored = readWorkoutDraft(undefined, [], store);
    assert.equal(restored.draft.title, draft.title);
    assert.equal(restored.draft.startTime, draft.startTime);
    assert.equal(restored.draft.exerciseEntries.length, 3);
    writeWorkoutDraft(draft, persistedBaseline(draft, [draft]), store);
    assert.equal(values.size, 0);
  }
});

// Render the real component callbacks with an isolated in-memory draft and controllable saves.
function panelFixture(workout, ports) {
  const ts = require('typescript');
  const source = require('node:fs').readFileSync(path.resolve(__dirname, '../modules/fitness/health-panel.tsx'), 'utf8');
  const state = [];
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = value; }];
    },
    useRef(value) { const index = cursor++; return state[index] ??= { current: value }; },
    useEffect(fn) { fn(); },
    useLayoutEffect(fn) { fn(); },
  };
  const ui = { Button: 'button', Input: 'input', Textarea: 'textarea' };
  const jsx = (type, props) => ({ type, props });
  const moduleAt = name => load(path.resolve(__dirname, '../modules/fitness', name + '.ts'));
  const cache = { value: null, nativePrompts: 0 };
  const scope = { exports: {}, window: { addEventListener() {}, confirm() { cache.nativePrompts++; return true; } }, crypto, require(name) {
    if (name === 'react') return hooks;
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (name === './workout-draft') return {
      readWorkoutDraft: () => ({ draft: workout, baseline: JSON.stringify(workout) }),
      clearWorkoutDraft: () => { cache.value = null; },
      writeWorkoutDraft: draft => { cache.value = draft; },
    };
    if (name.startsWith('.') && !['./workout-history', './workout-record-editor'].includes(name)) return moduleAt(name);
    return ui;
  } };
  require('node:vm').runInNewContext(ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, scope);
  const input = { workouts: [workout], health: moduleAt('./health').defaultHealth, now: new Date('2026-12-22T18:00:00+08:00'),
    blocks: [], meals: [], base: { calories: 1800, protein: 90, carbs: 180, fat: 60 }, profile: { eligible: false } };
  function render() {
    cursor = 0;
    const nodes = [];
    function collect(element) {
      if (Array.isArray(element)) return element.forEach(collect);
      if (!element?.props) return;
      nodes.push(element);
      collect(element.props.children);
    }
    collect(scope.exports.HealthPanel({ input, initialWorkoutId: workout.id, ...ports }));
    return {
      button: label => nodes.find(node => node.type === 'button' && [node.props.children].flat().includes(label))?.props,
      slot: nodes.find(node => node.type === 'button' && [node.props.children].flat().join('').includes('· 新建计划'))?.props,
      title: nodes.find(node => node.type === 'input')?.props,
    };
  }
  return { render, cache };
}

test('a nearby slot uses one decision, keeping the original plan until save or discard', async () => {
  const workout = { id: 'a', title: '原训练', date: '2026-12-22', startTime: '10:00', duration: 45,
    completed: false, status: 'planned', exercises: '', exerciseEntries: [] };
  const saves = [];
  const gate = Promise.withResolvers();
  const { render, cache } = panelFixture(workout, { onSave: async (draft, place) => {
    saves.push([draft.title, place]);
    return gate.promise;
  } });
  const choose = () => {
    render().button('今日健康').onClick();
    const slot = render().slot;
    slot.onClick();
    return slot.children;
  };
  render().title.onChange({ target: { value: '已改标题' } });
  choose();
  assert.equal(cache.nativePrompts, 0);
  assert.equal(cache.value.title, '已改标题');
  render().button('继续编辑').onClick();
  assert.equal(render().title.value, '已改标题');
  assert.equal(render().button('保存后切换'), undefined);
  assert.deepEqual(saves, []);
  const slot = choose();
  const save = render().button('保存后切换').onClick;
  const pending = save();
  await save();
  assert.equal(render().slot.disabled, true);
  assert.equal(cache.value.title, '已改标题');
  gate.resolve(true);
  await pending;
  assert.deepEqual(saves, [['已改标题', false]]);
  assert.equal(render().button('保存后切换'), undefined);
  assert.notEqual(cache.value.id, workout.id);
  assert.equal(cache.value.date, slot[0]);
  assert.equal(cache.value.startTime, slot[2]);
  const firstId = cache.value.id;
  render().title.onChange({ target: { value: '待放弃' } });
  choose();
  render().button('放弃修改并切换').onClick();
  assert.equal(render().title.value, '我的训练');
  assert.notEqual(cache.value.id, firstId);
  assert.equal(cache.nativePrompts, 0);
  assert.equal(saves.length, 1);
});

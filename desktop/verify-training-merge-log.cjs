const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { mergeLog } = load(path.resolve(__dirname, '../modules/fitness/merge-log.ts'));
const { exercise } = load(path.resolve(__dirname, '../modules/fitness/health.ts'));
void test('keep, append and replace are distinct and overflows never mutate the source', () => {
  const original = { ...exercise('卧推'), sets: Array(3).fill({ weight: 60, reps: 8 }) };
  const log = { exercise: '卧推', sets: [{ weight: 40, reps: 6 }] };
  assert.equal(mergeLog([original], [log], {})[0], original);
  assert.equal(mergeLog([original], [log], { 卧推: 'append' })[0].sets.length, 4);
  assert.equal(mergeLog([original], [log], { 卧推: 'replace' })[0].sets.length, 1);
  const all = [{ ...log, exercise: '划船' }, ...Array(6).fill(log)];
  assert.throws(() => mergeLog([original], all, { 卧推: 'append' }), /超过/);
  assert.equal(original.sets.length, 3);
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
  const cache = { value: null };
  const scope = { exports: {}, window: { addEventListener() {} }, crypto, require(name) {
    if (name === 'react') return hooks;
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (name === './workout-draft') return {
      readWorkoutDraft: () => ({ draft: workout, baseline: '' }),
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
      raw: nodes.find(node => node.type === 'textarea' && node.props.placeholder)?.props,
      inputs: nodes.filter(node => node.type === 'input').map(node => node.props),
      selects: nodes.filter(node => node.type === 'select').map(node => node.props),
    };
  }
  return { render, cache };
}

void test('ambiguous rows require a target ID, do not reuse an earlier selection and cannot cancel a pending save', async () => {
  const first = exercise('卧推', 0);
  const second = { ...exercise('卧推', 1), sets: [{ weight: 60, reps: 8 }] };
  const plan = { id: 'a', title: '训练', date: '2026-12-22', startTime: '10:00', duration: 45,
    status: 'planned', exerciseEntries: [first, second], rawLog: '卧推40kg 2×6' };
  const save = Promise.withResolvers();
  let submitted;
  const { render } = panelFixture(plan, { onSave: item => { submitted = item; return save.promise; } });
  const parse = async () => {
    render().button('解析记录').onClick();
    await new Promise(resolve => setImmediate(resolve));
  };
  await parse();
  assert.equal(render().button('确认应用到训练').disabled, true);
  render().selects.find(select => select.value === '').onChange({ target: { value: second.id } });
  render().selects.find(select => select.value === 'keep').onChange({ target: { value: 'append' } });
  render().raw.onChange({ target: { value: '卧推45kg 2×6' } });
  assert.equal(render().button('确认应用到训练'), undefined);
  await parse();
  assert.equal(render().button('确认应用到训练').disabled, true);
  render().selects.find(select => select.value === '').onChange({ target: { value: second.id } });
  render().selects.find(select => select.value === 'keep').onChange({ target: { value: 'append' } });
  const done = render().button('确认应用到训练').onClick();
  assert.equal(render().button('取消').disabled, true);
  assert.equal(render().button('确认应用到训练').disabled, true);
  assert.equal(submitted.exerciseEntries[0], first);
  assert.equal(submitted.exerciseEntries[1].sets.length, 3);
  assert.equal(submitted.exerciseEntries[1].sets[0].weight, 60);
  assert.equal(submitted.exerciseEntries[1].sets[1].weight, 45);
  save.resolve(true);
  await done;
  assert.equal(render().button('确认应用到训练'), undefined);
  assert.throws(() => mergeLog([first, second], [{ exercise: '卧推', sets: second.sets }], {}), /选择/);
});

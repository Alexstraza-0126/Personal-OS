const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { localTrainingLog } = load(path.resolve(__dirname, '../modules/fitness/training-coach.ts'));
void test('do not borrow sets or RPE across a second movement', () => {
  for (const text of ['卧推 60kg，划船 40kg 3×8', '卧推60kg 3×8，划船 RPE 9', '卧推60kg 划船40kg 3×8']) {
    assert.throws(() => localTrainingLog(text), /拆行/);
  }
  const entries = localTrainingLog('卧推60kg 2×6，划船40kg 3×8 RPE9');
  assert.equal(entries.length, 2);
  assert.equal(entries[0].sets.length, 2);
  assert.equal(entries[0].sets[0].rpe, undefined);
  assert.equal(entries[1].sets[0].weight, 40);
  assert.equal(entries[1].sets[0].rpe, 9);
  assert.equal(localTrainingLog('卧推60公斤三组，8、8、7，最后一组RPE 9')[0].sets[2].rpe, 9);
});

void test('dates, rest intervals and last-set annotations do not introduce another exercise', () => {
  const last = localTrainingLog('卧推60kg 3×8，最后RPE 9');
  assert.equal(last[0].sets.length, 3);
  assert.equal(last[0].sets[0].rpe, undefined);
  assert.equal(last[0].sets[1].rpe, undefined);
  assert.equal(last[0].sets[2].rpe, 9);
  for (const raw of ['今天，卧推60kg 3×8', '卧推60kg 3×8，休息90秒', '卧推60kg 3×8，状态很好']) {
    const entries = localTrainingLog(raw);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].exercise, '卧推');
    assert.equal(entries[0].sets.length, 3);
  }
  for (const raw of ['卧推60kg，划船3×8', '卧推60kg 3×8，划船2×6', '卧推60kg，划船8、8、7', '卧推60kg 3×8，划船最后RPE9']) {
    assert.throws(() => localTrainingLog(raw), /拆行/);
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


async function withTrainingStore(t) {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'training-roundtrip-'));
  const { PersonalOsStore } = require('./personal-os-store.cjs');
  const db = new PersonalOsStore(path.join(dir, 'training.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const open = () => db.open(path.join(dir, 'missing.json'), { workouts: [], events: [] });
  await open();
  return { db, reopen: async () => { db.close(); await open(); return db.readState().workouts; } };
}

void test('two segments for one action remain in order in preview, confirmation and the reopened plan', async t => {
  const { db, reopen } = await withTrainingStore(t);
  const rawLog = '卧推60kg 3×8，卧推40kg 2×6';
  const plan = { id: 'a', title: '练习', date: '2026-12-22', startTime: '10:00', duration: 45,
    status: 'planned', completed: false, exerciseEntries: [], rawLog };
  const preview = localTrainingLog(rawLog);
  assert.equal(preview.length, 1);
  assert.deepEqual(Array.from(preview[0].sets, x => x.weight), [60, 60, 60, 40, 40]);
  const { render } = panelFixture(plan, { onSave: item => { db.savePatch({ workouts: [item] }); return true; } });
  render().button('解析记录').onClick();
  await new Promise(resolve => setImmediate(resolve));
  await render().button('确认应用到训练').onClick();
  assert.equal(db.readState().workouts[0].exerciseEntries[0].sets.length, 5);
  assert.deepEqual((await reopen())[0].exerciseEntries[0].sets.map(x => x.weight), [60,60,60,40,40]);
  for (const raw of ['卧推60kg，俯卧撑（自重）3×8', '卧推60kg 3×8，划船（RPE9）', '卧推60kg 3×8,划船(RPE9)']) {
    assert.throws(() => localTrainingLog(raw), /拆行/);
  }
});

void test('parenthesized sets and rep lists stay with their own exercise', async t => {
  const { db, reopen } = await withTrainingStore(t);
  for (const detail of ['（3×8）', '(8、8、7)', '（自重）(3×8)']) {
    const rawLog = '卧推60kg，俯卧撑' + detail;
    assert.throws(() => localTrainingLog(rawLog), /拆行/);
    const invalid = { id: 'bad', title: '练习', date: '2026-12-22', startTime: '10:00', duration: 45,
      status: 'planned', completed: false, exerciseEntries: [], rawLog };
    const { render } = panelFixture(invalid, { onSave: item => { db.savePatch({ workouts: [item] }); return true; } });
    render().button('解析记录').onClick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(render().button('确认应用到训练'), undefined);
    const [saved] = await reopen();
    assert.equal(saved.rawLog, rawLog);
    assert.equal(saved.exerciseEntries.length, 0);
  }
  const rawLog = '卧推60kg（2×6），划船40kg(8、8、7)';
  const plan = { id: 'both', title: '练习', date: '2026-12-22', startTime: '10:00', duration: 45,
    status: 'planned', completed: false, exerciseEntries: [], rawLog };
  const inspect = entries => Array.from(entries, row => [row.exercise ?? row.name, Array.from(row.sets, set => [set.weight, set.reps])]);
  const expected = [['卧推', [[60, 6], [60, 6]]], ['划船', [[40, 8], [40, 8], [40, 7]]]];
  assert.deepEqual(inspect(localTrainingLog(rawLog)), expected);
  const { render } = panelFixture(plan, { onSave: item => { db.savePatch({ workouts: [item] }); return true; } });
  render().button('解析记录').onClick();
  await new Promise(resolve => setImmediate(resolve));
  await render().button('确认应用到训练').onClick();
  assert.deepEqual(inspect((await reopen())[0].exerciseEntries), expected);
});

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { isCurrentLog } = load(path.resolve(__dirname, '../modules/fitness/log-revision.ts'));
test('the same plan, text and generation are all necessary to apply a preview', () => {
  const draft = { id: 'a', rawLog: '卧推 60kg 3×8' };
  const revision = { id: draft.id, text: draft.rawLog, token: 1 };
  assert.ok(isCurrentLog(revision, draft, 1));
  assert.ok(!isCurrentLog(revision, { ...draft, rawLog: '卧推 50kg 2×6' }, 1));
  assert.ok(!isCurrentLog(revision, { ...draft, id: 'b' }, 1));
  assert.ok(!isCurrentLog(revision, draft, 2));
  assert.ok(!isCurrentLog(revision, null, 1));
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

test('a delayed record save owns its lock and cannot clear a newer draft or its cached copy', async () => {
  const save = Promise.withResolvers();
  const plan = { id: 'a', title: '旧标题', date: '2026-12-22', startTime: '10:00', duration: 45,
    status: 'planned', exerciseEntries: [], rawLog: '卧推60kg 3×8' };
  const { render, cache } = panelFixture(plan, { onRecordSave: () => save.promise });
  render().button('保存训练结果与反馈').onClick();
  const waiting = render();
  assert.equal(waiting.raw.disabled, true);
  assert.equal(waiting.button('手动新建').disabled, true);
  assert.equal(waiting.button('保存训练结果与反馈').disabled, true);
  assert.equal(waiting.button('放弃当前草稿').disabled, true);
  // Simulate an unrelated update delivered before the old request settles.
  waiting.inputs.find(input => input.value === '旧标题').onChange({ target: { value: '新标题' } });
  render();
  assert.equal(cache.value.title, '新标题');
  save.resolve();
  await new Promise(resolve => setImmediate(resolve));
  const after = render();
  assert.equal(cache.value.title, '新标题');
  assert.equal(after.button('手动新建').disabled, false);
});

test('a pending log request can be superseded without reviving the old preview', async () => {
  const save = Promise.withResolvers();
  const plan = { id: 'a', title: '训练', date: '2026-12-22', startTime: '10:00', duration: 45,
    status: 'planned', exerciseEntries: [], rawLog: '卧推60kg 3×8' };
  const { render } = panelFixture(plan, { onSave: () => save.promise });
  render().button('解析记录').onClick();
  const waiting = render();
  assert.equal(waiting.raw.disabled, false);
  waiting.raw.onChange({ target: { value: '卧推50kg 2×6' } });
  assert.equal(render().button('解析记录').disabled, false);
  save.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(render().button('确认应用到训练'), undefined);
});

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

void test('a delayed result locks edits and stale plan writes cannot revert a completed workout after reopen', async t => {
  const { db, reopen } = await withTrainingStore(t);
  const mod = name => load(path.resolve(__dirname, '../modules/fitness', name + '.ts'));
  const { prepareTraining } = mod('schedule');
  const { saveWorkoutRecord } = mod('workout-records');
  const plan = { id: 'a', title: '原训练', date: '2026-12-22', startTime: '10:00', duration: 45,
    completed: false, status: 'planned', exercises: '', exerciseEntries: [], rawLog: '' };
  db.savePatch({ workouts: [plan] });
  const gate = Promise.withResolvers();
  const { render } = panelFixture(plan, { onRecordSave: async value => {
    await gate.promise;
     db.savePatch({ workouts: saveWorkoutRecord([plan], value, new Date('2027-01-02T00:00:00Z')) });
  } });
  render().button('保存训练结果与反馈').onClick();
  assert.equal(render().inputs.find(input => input.value === '原训练').disabled, true);
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  const rows = db.readState().workouts;
  assert.equal(rows[0].status, 'completed');
  assert.throws(() => prepareTraining({ ...plan, title: '旧草稿改名' }, false, rows, [], mod('health').defaultHealth, [], () => ({}), () => 'event'), /实绩/);
  const [saved] = await reopen();
  assert.equal(saved.status, 'completed');
  assert.equal(saved.actualDuration, 45);
});

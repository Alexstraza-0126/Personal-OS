const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const { load } = require('../tooling/module-dev/load-test-module.cjs');

function board(initial) {
  const rows = [initial];
  const state = [];
  let cursor = 0;
  const hooks = {
    useState(value) {
      const i = cursor++;
      if (!(i in state)) state[i] = value;
      return [state[i], next => { state[i] = next; }];
    },
    useRef(value) { const i = cursor++; return state[i] ??= { current: value }; },
    useLayoutEffect(fn) { fn(); }, useEffect(fn) { fn(); },
  };
  const components = path.resolve(__dirname, '../modules/tasks/components');
  const jsx = (type, props) => ({ type, props });
  const scope = { exports: {}, require(name) {
    if (name === 'react') return hooks;
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (name === '@/components/ui/button') return { Button: 'button' };
    if (name === './TaskKnowledgeSource') return { TaskKnowledgeSource: 'citation' };
    if (name.endsWith('.mjs')) return require(path.resolve(components, name));
    return load(path.resolve(components, name + '.ts'));
  } };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(components, 'TaskBoard.tsx'), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, scope);
  function render() {
    cursor = 0;
    const nodes = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (!element?.props) return;
      nodes.push(element);
      visit(element.props.children);
    }
    visit(scope.exports.TaskBoard({
      tasks: rows, courses: [{ key: 'course', name: '合成课程' }], events: [],
      onSave: async value => { rows[0] = value; }, filter: 'all', onDirty() {},
    }));
    return {
      button: text => nodes.find(node => node.type === 'button' && node.props.children === text)?.props,
      course: nodes.find(node => node.props['aria-label'] === '所属课程')?.props,
      form: nodes.find(node => node.type === 'form')?.props,
      citation: nodes.find(node => node.type === 'citation')?.props,
    };
  }
  return { rows, render, edit() { render().button('编辑任务').onClick({ currentTarget: { closest: () => null, focus() {} } }); },
    async save() { render().form.onSubmit({ preventDefault() {} }); await new Promise(resolve => setImmediate(resolve)); } };
}
const linked = { id: 'task', title: '合成作业', status: 'inbox', courseKey: 'course', project: '合成课程', source: '合成课程' };

void test('a project with the same name cannot restore an explicitly removed course, even on a second edit', async () => {
  const ui = board(linked);
  assert.ok(ui.render().button('资料'));
  ui.edit();
  ui.render().course.onChange({ target: { value: '' } });
  ui.render().button('取消编辑').onClick();
  assert.equal(ui.rows[0], linked);
  ui.edit();
  ui.render().course.onChange({ target: { value: '' } });
  await ui.save();
  assert.equal(ui.rows[0].project, '合成课程');
  assert.equal(ui.rows[0].courseKey, '');
  assert.equal(ui.render().button('资料'), undefined);
  ui.edit();
  await ui.save();
  assert.equal(ui.render().button('资料'), undefined);
});

void test('legacy text-only course tasks keep navigation and confirmed citations remain independently accessible', async () => {
  const legacy = board({ ...linked, courseKey: undefined, project: undefined });
  assert.ok(legacy.render().button('资料'));
  legacy.edit();
  await legacy.save();
  assert.ok(legacy.render().button('资料'));
  const knowledgeSource = { kind: 'knowledge_assignment', courseName: '合成课程', citationId: 'synthetic' };
  const ui = board({ ...linked, knowledgeSource });
  ui.edit();
  ui.render().course.onChange({ target: { value: '' } });
  await ui.save();
  assert.equal(ui.render().citation.task.knowledgeSource, knowledgeSource);
  assert.equal(ui.render().button('资料'), undefined);
});

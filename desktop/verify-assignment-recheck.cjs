const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { load } = require('../tooling/module-dev/load-test-module.cjs');

// Drive the form's own event handlers without an Electron profile or a remote provider.
function form(actions) {
  const slots = [];
  let cursor;
  const hooks = {
    useRef(value) { const key = cursor++; return slots[key] ??= { current: value }; },
    useState(initial) {
      const key = cursor++;
      if (!(key in slots)) slots[key] = initial;
      return [slots[key], value => { slots[key] = value; }];
    },
  };
  const directory = path.resolve(__dirname, '../modules/knowledge/components');
  const code = ts.transpileModule(fs.readFileSync(path.join(directory, 'AssignmentTaskButton.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const api = {};
  const imports = {
    react: hooks, 'react/jsx-runtime': require('react/jsx-runtime'),
    '@/components/ui/button': { Button: 'button' },
    './recheck-assignment': load(path.join(directory, 'recheck-assignment.ts')),
  };
  vm.runInNewContext(code, { exports: api, Error, crypto: require('node:crypto'), require: name => imports[name] });
  function nodes(element) {
    if (Array.isArray(element)) return element.flatMap(nodes);
    if (!element?.props) return [];
    return [element.props, ...nodes(element.props.children)];
  }
  return function find(label) {
    cursor = 0;
    const page = nodes(api.AssignmentTaskButton({ sectionId: 's', actions, disabled: false }));
    const found = page.find(props => props['aria-label'] === label || props.children === label);
    assert.ok(found, label);
    return found;
  };
}

test('after a disconnect keep edits and withhold duplicate consent until explicit readback', async () => {
  const source = { sectionId: 's', sectionFingerprint: 'region', fileHash: 'file' };
  const prepared = { source, profileGeneration: 'one', draft: { title: '旧标题' }, existingTasks: [] };
  const calls = [];
  let reads = 0;
  const find = form({
    api: { prepare: async () => { reads++; return prepared; } },
    onCreate: async input => { calls.push(input); throw new Error('response missing'); },
  });
  const settle = () => new Promise(setImmediate);
  find('添加到任务板').onClick();
  await settle();
  for (const [label, value] of [['作业任务标题', '新标题'], ['作业任务描述', '编辑后的内容'], ['作业截止日期', '2026-12-27']]) {
    find(label).onChange({ target: { value } });
  }
  const submit = () => find('确认作业任务').onSubmit({ preventDefault() {} });
  submit();
  await settle();
  assert.equal(find('确认添加任务').disabled, true);
  submit();
  assert.equal(calls.length, 1);
  prepared.existingTasks = [{ id: 'saved', title: '新标题' }];
  find('重新核对来源与已有任务').onClick();
  await settle();
  assert.equal(reads, 2);
  assert.equal(calls.length, 1);
  assert.equal(find('作业任务标题').value, '新标题');
  assert.equal(find('作业任务描述').value, '编辑后的内容');
  assert.equal(find('作业截止日期').value, '2026-12-27');
  assert.equal(find('确认添加任务').disabled, true);
});

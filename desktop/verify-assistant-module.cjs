const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function readFunctions(file) {
  const filename = path.resolve(__dirname, '..', file);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const loaded = {};
  vm.runInNewContext(compiled.outputText, { exports: loaded }, {filename});
  return loaded;
}

test('registered planning facts require read permission and preserve joint reads', async () => {
  const { bindPlanningFacts } = readFunctions('shared/contracts/planning-facts.ts');
  const calendar = { id:'calendar.facts', context:'calendar', permission:'read' };
  const tasks = { id:'tasks.facts', context:'tasks', permission:'read' };
  const calls = [];
  const read = bindPlanningFacts([calendar,tasks], async query => { calls.push(query); return 'facts'; });
  assert.equal(await read({requiredContext:['calendar','tasks'],selectedTaskIds:['t1']}), 'facts');
  assert.equal(calls.length,1);
  assert.throws(() => read({requiredContext:['health'],selectedTaskIds:[]}), /读取范围/);
  assert.throws(() => read({requiredContext:['tasks'],selectedTaskIds:[null]}), /读取范围/);
  assert.throws(() => bindPlanningFacts([calendar,calendar],read), /注册无效/);
  assert.throws(() => bindPlanningFacts([{...calendar,permission:'write'}],read), /注册无效/);
  assert.equal(calls.length,1);
});

test('known task planning shortcut retains explicit constraints and routes ambiguous conditions to interpretation', () => {
  const { needsInterpretation } = readFunctions('modules/assistant/routing.ts');
  const tasks = [{title:'光电子作业'}];
  assert.equal(needsInterpretation('帮我看看这周哪天空','query',false,tasks,false), false);
  assert.equal(needsInterpretation('帮我安排完成光电子作业，大概两小时','plan',false,tasks,false), false);
  assert.equal(needsInterpretation('帮我安排完成光电子作业，如果实验课取消','plan',false,tasks,false), true);
  assert.equal(needsInterpretation('聊聊吧','chat',true,tasks,true), false);
});

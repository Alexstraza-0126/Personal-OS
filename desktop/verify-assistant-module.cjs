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

test('proposal commands serialize edits, reject duplicate clicks and release after cancellation or retry', async () => {
  const { createProposalCommands } = readFunctions('modules/assistant/proposal-commands.ts');
  const trace = [], commands = createProposalCommands(value => trace.push(value));
  const draft = commands.enqueueEdit(async () => { trace.push('edit'); throw Error('offline'); });
  const attempt = commands.exclusive(async () => { trace.push('apply'); throw Error('write failed'); });
  assert.equal(commands.busy(), true);
  await assert.rejects(commands.exclusive(async () => trace.push('duplicate')), /处理中/);
  await assert.rejects(draft, /offline/);
  await assert.rejects(attempt, /write failed/);
  assert.equal(commands.busy(), false);
  await commands.exclusive(async () => trace.push('retry'));
  await commands.exclusive(async () => trace.push('cancel'));
  assert.deepEqual(trace, [true, 'edit', 'apply', false, true, 'retry', false, true, 'cancel', false]);
});

test('partial receipts reflect actual saved actions and expired drafts cannot be submitted', () => {
  const { checkPendingProposal, checkProposalSelection, savedProposalCount } = readFunctions('modules/assistant/proposal-commands.ts');
  const draft = {status: 'pending', expiresAt: '2030-01-01T00:00:00Z'};
  checkPendingProposal(draft, Date.parse(draft.expiresAt) - 1);
  assert.throws(() => checkPendingProposal(draft, Date.parse(draft.expiresAt)), /已过期/);
  assert.throws(() => checkPendingProposal({...draft, status: 'rejected'}, 0), /已处理/);
  checkProposalSelection(3, [1,2]);
  for (const selection of [[], [-1], [1,1], [3]]) assert.throws(() => checkProposalSelection(3, selection), /选择/);
  assert.equal(savedProposalCount(3, 2), 1);
  assert.equal(savedProposalCount(2, 0), 2);
  assert.throws(() => savedProposalCount(2, 2), /回执/);
});

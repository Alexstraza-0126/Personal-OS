/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { test } = require('node:test'), ts = require('typescript');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} }; modules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    return loadTs(path.resolve(path.dirname(filename), `${name}.ts`));
  }, loaded); return loaded.exports;
}
const { selectHomeSuggestions } = loadTs(path.join(__dirname, '../lib/agent/proactive/experience/home-preview.ts'));
const now = '2030-01-01T02:00:00.000Z';
const item = (id, type = 'task_risk', status = 'new') => ({ id, type, status, expiresAt: '2030-01-02T02:00:00.000Z' });
const snapshot = suggestions => ({ policy: { enabled: true, scenarios: { task_risk: true, daily_planning: true, goal_review: true } }, suggestions, lastMutationAt: null });

test('home budget keeps risk order, caps two, exposes count and never mutates records', () => {
  const value = snapshot([item('daily', 'daily_planning'), item('risk-b'), item('risk-a')]);
  const before = JSON.stringify(value), selected = selectHomeSuggestions(value, now);
  assert.deepEqual(selected.items.map(record => record.id), ['risk-a', 'risk-b']); assert.equal(selected.total, 3);
  assert.equal(JSON.stringify(value), before);
});
test('disabled global/scenario, snoozed, accepted, ignored, expired and unsupported records stay out of home', () => {
  const value = snapshot([item('risk'), item('daily', 'daily_planning'), item('goal', 'goal_review'),
    ...['snoozed', 'accepted', 'dismissed', 'expired'].map(status => item(status, 'task_risk', status)), { ...item('old'), expiresAt: now }]);
  assert.deepEqual(selectHomeSuggestions(value, now).items.map(record => record.id), ['risk', 'daily']);
  value.policy.scenarios.task_risk = false; assert.deepEqual(selectHomeSuggestions(value, now).items.map(record => record.id), ['daily']);
  value.policy.enabled = false; assert.deepEqual(selectHomeSuggestions(value, now), { items: [], total: 0 });
});
test('empty data and time rollback preserve the ordinary empty home', () => {
  assert.deepEqual(selectHomeSuggestions(snapshot([]), now), { items: [], total: 0 });
  assert.deepEqual(selectHomeSuggestions({ ...snapshot([item('risk')]), lastMutationAt: '2030-01-01T03:00:00.000Z' }, now), { items: [], total: 0 });
});
test('preview has no detector, Planner, Proposal, business write, timer, LLM or Character dependency', () => {
  const source = fs.readFileSync(path.join(__dirname, '../modules/suggestions/SuggestionPreview.tsx'), 'utf8');
  assert.doesNotMatch(source, /checkSuggestions\(|\.refresh\(|runPlanningAgent|sendChat|createPlanProposal|applyPlanProposal|saveState|\.dispatch\(|setInterval\(|setTimeout\(|from ['"][^'"]*(?:planner|character|memory|detector|check-service)/);
});

/* oxlint-disable typescript/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const assert = require('node:assert/strict');
function load(name) {
  const filename = path.isAbsolute(name) ? name : path.join(__dirname, '../lib', name + '.ts');
  const scope = { exports: {}, require: (dependency) => {
    const resolved = path.resolve(path.dirname(filename), dependency);
    return path.extname(resolved) ? require(resolved) : load(`${resolved}.ts`);
  } };
  const source = fs.readFileSync(filename, 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, scope);
  return scope.exports;
}
const { parseConversationResult, cleanAssistantText } = load('ai-conversation');
const holiday = { type: 'holiday', title: '国庆假期', date: '2026-10-01', endDate: '2026-10-07', startTime: null, endTime: null };
const trip = { type: 'upsert', kind: 'travel', title: '旅游', date: '2026-10-01', startTime: '06:00', endDate: '2026-10-05', endTime: '23:59', returnEvidence: '10月5日回来' };
const message = '课程保留，10月1日至7日国庆假期不去上课。旅游10月1日06:00出发，10月5日回来。';
const parse = (actions, users = [message], known = []) => parseConversationResult(JSON.stringify({ intent: 'plan', reply: '冗长回复', actions }), users, known, '2026-09-28');
const result = parse([holiday, trip]);
const unknownReturn = parse([holiday, trip], ['国庆10月1日至7日不去上课，旅游10月1日06:00出发，返程未定。']);
assert.equal(unknownReturn.actions[1].endDate, '');
assert.equal(unknownReturn.actions[1].endTime, '');
assert.equal(result.actions.length, 2);
assert.equal(result.actions[1].endDate, '2026-10-05');
assert.equal(result.actions[1].endTime, '', '23:59 cannot be invented from an end date');
assert.equal(result.question, '“旅游”还需要返程时间，可以在卡片中补充。');
const invented = parse([{ ...trip, returnEvidence: '10月5日23:59回来' }]);
assert.equal(invented.actions[0].endTime, '');
assert.equal(invented.actions[0].endDate, '');
const corrected = parse([{ ...trip, endTime: '20:00', returnEvidence: '晚上八点' }], [message, '晚上八点'], result.actions);
assert.equal(corrected.actions[0].endTime, '20:00');
assert.equal(corrected.actions[0].endDate, '2026-10-05');
assert.equal(parse([{ ...trip, endTime: '20:00', returnEvidence: null }], [message], corrected.actions).actions[0].endTime, '20:00', 'known return time survives a departure-only correction');
assert.throws(() => parse([{ ...trip, type: 'delete_course' }]), /不支持/);
assert.throws(() => parse([{ ...trip, fixed: false }]), /未授权/);
assert.throws(() => parseConversationResult('```json {} ```', [], [], '2026-09-28'), /缺少可核对/);
assert.equal(cleanAssistantText('收到。```\n```'), '收到。');
console.log('PASS: structured replies, unknown return time, quoted evidence, follow-up correction and no text-marker actions');

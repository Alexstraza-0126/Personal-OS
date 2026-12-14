/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { test } = require('node:test');
const scope = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../modules/assistant/proposal-presentation.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, scope);
const { proposalFeedback } = scope.exports;

test('Calendar and Task version errors use the same replan state with a specific cause', () => {
  for (const [error, cause] of [['日程已变化，请重新规划', '日程'], ['日程已变化，请重新生成草案', '日程'],
    ['任务已变化或已有安排，请重新规划', '任务'], ['待安排任务已不存在，请重新生成草案', '任务']]) {
    const result = proposalFeedback(error);
    assert.equal(result.invalid, true); assert.equal(result.title, '需要重新规划');
    assert.match(result.message, new RegExp(cause)); assert.match(result.message, /已失效/);
    assert.match(result.hint, /取消此草案/);
  }
});
test('Memory changes and missing/corrupt evidence invalidate the draft without exposing IPC internals', () => {
  for (const error of ['Memory 偏好已修改、删除或关闭，请重新规划', '草案 Memory 依据缺失，请重新规划',
    '草案 Memory 校验记录无效，请重新规划，未重置旧记录', "Error invoking remote method 'qishi:personal:proposal:apply': Error: 草案 Memory 依据不一致，请重新规划"]) {
    const result = proposalFeedback(error);
    assert.equal(result.invalid, true); assert.match(result.message, /确认保存的偏好/);
    assert.doesNotMatch(result.message, /qishi:|IPC|revision/);
  }
});
test('expiry and lost business evidence require replanning', () => {
  for (const error of ['草案已过期，请重新生成', '草案不存在或已处理', '草案校验依据缺失，请重新规划', '草案版本已变化，请重新规划']) {
    assert.equal(proposalFeedback(error).invalid, true);
  }
});
test('storage failures and editable field errors remain retryable and keep the actual cause', () => {
  for (const error of ['保存失败，请重试', '当前修改尚未保存，请先处理保存提示', '安排超出任务截止时间，请重新规划', '取消草案失败', '请补充开始时间']) {
    const result = proposalFeedback(error);
    assert.equal(result.invalid, false); assert.equal(result.title, '暂未保存'); assert.equal(result.message, error);
  }
});
test('no validation error does not invent a validity decision or an alert', () => {
  assert.equal(proposalFeedback(''), null);
});
test('an active dialogue explains regeneration without requiring the whole request again', () => {
  const result = proposalFeedback('草案已失效，请重新生成', true);
  assert.equal(result.invalid, true);
  assert.match(result.hint, /原任务和要求已保留/);
  assert.doesNotMatch(result.hint, /重新发送规划请求/);
});

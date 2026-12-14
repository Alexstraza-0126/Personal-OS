const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');
const scope = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../modules/calendar/quick-parse.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, scope);
const parseQuickEvent = scope.exports.parseQuickEvent;
const today = '2026-09-20'; // 周日

// 用户核心场景：相对日期 + 时段 + 中文钟点 + 标题。
const r1 = parseQuickEvent('明天下午三点开会', today);
assert.equal(r1.date, '2026-09-21');
assert.equal(r1.startTime, '15:00');
assert.equal(r1.endTime, '16:00');
assert.equal(r1.title, '开会');
assert.equal(r1.matched.date, '明天');
assert.equal(r1.matched.time, '下午三点');

// 相对日 + 中文分钟 + 显式时长。
const r2 = parseQuickEvent('后天上午十点半晨跑，40分钟', today);
assert.equal(r2.date, '2026-09-22');
assert.equal(r2.startTime, '10:30');
assert.equal(r2.endTime, '11:10');
assert.equal(r2.title, '晨跑');

// “晚上”时段 + 一个半小时（90 分钟）。
const r3 = parseQuickEvent('今天晚上八点复习半导体，一个半小时', today);
assert.equal(r3.date, '2026-09-20');
assert.equal(r3.startTime, '20:00');
assert.equal(r3.endTime, '21:30');
assert.equal(r3.title, '复习半导体');

// 周几：周日说“周五”指本周五（已过则下周，这里未过）。
const r4 = parseQuickEvent('周五下午两点半交报告', today);
assert.equal(r4.date, '2026-09-25');
assert.equal(r4.startTime, '14:30');
assert.equal(r4.endTime, '15:30');
assert.equal(r4.title, '交报告');

// 下周X按自然周理解：周日所说的“下周三”是三天后。
const r5 = parseQuickEvent('下周三9:00体检', today);
assert.equal(r5.date, '2026-09-23');
assert.equal(r5.startTime, '09:00');
assert.equal(r5.endTime, '10:00');
assert.equal(r5.title, '体检');

// 月日：默认今年，未过不顺延；无时间时 startTime 保持 undefined。
const r6 = parseQuickEvent('10月3号回家', today);
assert.equal(r6.date, '2026-10-03');
assert.equal(r6.startTime, undefined);
assert.equal(r6.title, '回家');

// 时间范围：结尾“五点”继承“下午”。
const r7 = parseQuickEvent('下午三点到五点小组讨论', today);
assert.equal(r7.date, undefined);
assert.equal(r7.startTime, '15:00');
assert.equal(r7.endTime, '17:00');
assert.equal(r7.title, '小组讨论');

// 今晚/明晚没写钟点 → 默认 19:00。
const r8 = parseQuickEvent('明晚班会', today);
assert.equal(r8.date, '2026-09-21');
assert.equal(r8.startTime, '19:00');
assert.equal(r8.endTime, '20:00');
assert.equal(r8.title, '班会');

// “今晚八点”：时段词随日期片段带走后仍按晚上理解。
const r9 = parseQuickEvent('今晚八点复盘', today);
assert.equal(r9.date, '2026-09-20');
assert.equal(r9.startTime, '20:00');
assert.equal(r9.title, '复盘');

// “三点三楼”：裸中文分钟被门牌排除词挡住，“三楼”留在标题里。
const r10 = parseQuickEvent('三点三楼开会', today);
assert.equal(r10.startTime, '03:00');
assert.equal(r10.title, '三楼开会');

// 跨午夜截断为 23:59；“半小时”识别为时长。
const r11 = parseQuickEvent('晚上11点半睡觉，半小时', today);
assert.equal(r11.startTime, '23:30');
assert.equal(r11.endTime, '23:59');
assert.equal(r11.title, '睡觉');

// “十分钟”是时长不是分钟位；门牌“3号楼”不是日期。
const r12 = parseQuickEvent('提醒一下周五 3号楼 自习十分钟', today);
assert.equal(r12.date, '2026-09-25');
assert.equal(r12.title, '3号楼 自习');
assert.equal(r12.endTime, undefined);

// 只有标题也可预填；空输入返回 null。
const r13 = parseQuickEvent('随便写写', today);
assert.equal(r13.title, '随便写写');
assert.equal(r13.date, undefined);
assert.equal(parseQuickEvent('', today), null);
assert.equal(parseQuickEvent('明天开会', '2026-9-20'), null);

// 周中说“下周一”不得多跳一周。
assert.equal(parseQuickEvent('下周一9点开会', '2026-09-22').date, '2026-09-28');

// “今晚”携带的晚上时段也要传给范围结束时间。
const eveningRange = parseQuickEvent('今晚八点到九点复习', '2026-09-22');
assert.equal(eveningRange.startTime, '20:00');
assert.equal(eveningRange.endTime, '21:00');

// 非法完整日期返回可展示错误，不得抛出 RangeError。
const invalidDate = parseQuickEvent('2026年13月1日开会', '2026-09-22');
assert.match(invalidDate.error, /日期无效/);

// 界面接线：解析器已接入“安排一段时间”表单。
const source = fs.readFileSync(path.join(__dirname, '../app/page.tsx'), 'utf8');
const editor = fs.readFileSync(path.join(__dirname, '../modules/calendar/components/EventEditor.tsx'), 'utf8');
assert(source.includes('parseQuickEvent(raw, todayIso)'));
assert(source.includes('applyQuickParse={applyQuickParse}'));
assert(editor.includes('quick-parse-row') && editor.includes('onClick={applyQuickParse}'));
console.log('PASS: quick event parsing (relative/weekday/date literals, periods, ranges, duration, title cleanup) and add-modal wiring');

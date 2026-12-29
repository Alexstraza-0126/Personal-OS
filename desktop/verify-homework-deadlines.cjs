const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const cache = new Map();
function loadTs(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} }; cache.set(filename, loaded);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${code}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const target = path.resolve(path.dirname(filename), name);
    return path.extname(target) ? require(target) : loadTs(`${target}.ts`);
  }, loaded);
  return loaded.exports;
}
const { homeworkDeadlines, isHomeworkTask, excludeHomeworkCountdownSources } = loadTs(path.join(__dirname, '../lib/homework-deadlines.ts'));
const { importantDates } = loadTs(path.join(__dirname, '../lib/important-dates.ts'));
const { detectTaskRisks } = loadTs(path.join(__dirname, '../lib/agent/proactive/task-risk/task-risk-detector.ts'));
const now = '2030-01-01T10:00:00+08:00';
const after = hours => new Date(Date.parse(now) + hours * 3600000).toISOString();
const task = extra => ({ id: 'homework', title: '半导体物理作业', status: 'inbox', source: '个人任务', note: '', createdAt: now, dueAt: after(24), ...extra });
const all = summary => [...summary.overdue, ...summary.urgent, ...summary.recent];

void test('only explicit homework, confirmed assignment provenance or selected homework source qualifies', () => {
  assert(isHomeworkTask(task()));
  assert(isHomeworkTask(task({ title: 'Homework 2' })));
  assert(isHomeworkTask(task({ title: 'Assignment 2' })));
  assert(isHomeworkTask(task({ title: '第三章习题', source: '课程作业' })));
  assert(isHomeworkTask(task({ title: '练习第 1–3 题', knowledgeSource: { kind: 'knowledge_assignment' } })));
  for (const title of ['购买笔记本', '整理课程资料', '物理考试', '项目里程碑', '半导体物理复习'])
    assert.equal(isHomeworkTask(task({ title, source: '半导体物理', courseKey: 'semi' })), false);
});

void test('72 hours is urgent, greater than 72 hours through seven days is recent, later work is absent', () => {
  const result = homeworkDeadlines([task({ id: 'a', dueAt: after(72) }), task({ id: 'b', dueAt: after(72 + 1 / 3600) }), task({ id: 'c', dueAt: after(168) }), task({ id: 'd', dueAt: after(168 + 1 / 3600) })], now);
  assert.deepEqual(result.urgent.map(item => item.id), ['a']); assert.deepEqual(result.recent.map(item => item.id), ['b', 'c']); assert.equal(result.total, 3);
});

void test('overdue work stays visible and unfinished; exact current instant has no negative remaining label', () => {
  const records = [task({ id: 'old', dueAt: after(-25) }), task({ id: 'now', dueAt: after(0) })];
  const before = JSON.stringify(records), result = homeworkDeadlines(records, now);
  assert.equal(result.overdue[0].remainingLabel, '已逾期 1 天 1 小时');
  assert.equal(result.urgent[0].remainingLabel, '今天截止 · 现在截止');
  assert.equal(JSON.stringify(records), before);
});

void test('today uses Shanghai civil date, also when UTC midnight differs', () => {
  const result = homeworkDeadlines([task({ dueAt: '2030-01-01T15:59:59.000Z' })], '2029-12-31T16:01:00.000Z');
  assert.equal(result.urgent[0].isToday, true); assert.match(result.urgent[0].remainingLabel, /今天截止/);
  assert.equal(result.urgent[0].deadlineLabel, '2030-01-01 23:59（北京时间）');
  const tomorrow = homeworkDeadlines([task({ dueAt: '2030-01-01T16:00:00.000Z' })], '2030-01-01T15:59:00.000Z');
  assert.equal(tomorrow.urgent[0].isToday, false);
});

void test('done, legacy completed, cancelled, missing deadline and ordinary tasks never enter reminders', () => {
  const records = ['done', 'completed', 'cancelled'].map(status => task({ id: status, status }));
  records.push(task({ id: 'no-date', dueAt: null }), task({ id: 'ordinary', title: '买菜', priority: 'high' }));
  assert.equal(homeworkDeadlines(records, now).total, 0);
});

void test('scheduled, blocked and in-progress homework remain reminders independent of calendar links', () => {
  const records = ['scheduled', 'blocked', 'in_progress'].map(status => task({ id: status, status, scheduledEventId: `event-${status}` }));
  assert.equal(homeworkDeadlines(records, now).total, 3);
});

void test('invalid dates, timezone-free values and invalid clocks fail closed', () => {
  const records = ['2030-02-30T12:00:00+08:00', '2030-01-02', '2030-01-02T12:00:00', 'not a date', '2030-01-01T25:00:00Z'].map((dueAt, index) => task({ id: String(index), dueAt }));
  assert.equal(homeworkDeadlines(records, now).total, 0);
  assert.equal(homeworkDeadlines([task()], 'invalid').total, 0);
  assert.equal(homeworkDeadlines([task()], new Date('invalid')).total, 0);
});

void test('duplicate IDs use the last saved record; equal titles with distinct IDs remain separate', () => {
  const result = homeworkDeadlines([task(), task({ status: 'done' }), task({ id: 'different' }), task({ id: 'other' })], now);
  assert.deepEqual(all(result).map(item => item.id).sort((a, b) => a.localeCompare(b)), ['different', 'other']);
});

void test('course display reads existing course key or confirmed Library metadata without inventing a course', () => {
  const courses = [{ key: 'semi', name: '半导体物理' }];
  const result = homeworkDeadlines([task({ id: 'key', courseKey: 'semi' }), task({ id: 'library', knowledgeSource: { kind: 'knowledge_assignment', courseName: '星光场与磁性物理' } }), task({ id: 'unknown', source: '老师口头布置' })], now, courses);
  const records = Object.fromEntries(all(result).map(item => [item.id, item.course]));
  assert.equal(records.key, '半导体物理'); assert.equal(records.library, '星光场与磁性物理'); assert.equal(records.unknown, '未关联课程');
});

void test('each computation reflects changed deadline and completion without updating task or Calendar', () => {
  const record = task(), events = [{ id: 'linked', taskId: record.id }], snapshot = JSON.stringify({ record, events });
  assert.equal(homeworkDeadlines([record], now).urgent.length, 1);
  assert.equal(homeworkDeadlines([{ ...record, dueAt: after(100) }], now).recent.length, 1);
  assert.equal(homeworkDeadlines([{ ...record, dueAt: after(-1) }], now).overdue.length, 1);
  assert.equal(homeworkDeadlines([{ ...record, status: 'done' }], now).total, 0);
  assert.equal(JSON.stringify({ record, events }), snapshot);
});

void test('countdown sources exclude homework and both link styles before applying the five-item limit', () => {
  const records = [task({ priority: 'high', scheduledEventId: 'legacy' }), task({ id: 'exam', title: '期末考试', priority: 'high' })];
  const events = [{ id: 'by-task', taskId: 'homework', title: '作业截止', date: '2030-01-02' }, { id: 'legacy', title: '执行作业', date: '2030-01-02' }, { id: 'unlinked', title: '期末考试', date: '2030-01-02' }];
  const before = JSON.stringify({ records, events }), result = excludeHomeworkCountdownSources(records, events);
  assert.deepEqual(result.tasks.map(item => item.id), ['exam']); assert.deepEqual(result.events.map(item => item.id), ['unlinked']);
  assert.equal(JSON.stringify({ records, events }), before);
  const fiveHomework = Array.from({ length: 5 }, (_, i) => task({ id: `homework-${i}`, priority: 'high', dueAt: after(i + 1) }));
  const available = excludeHomeworkCountdownSources([...fiveHomework, task({ id: 'exam', title: '期末考试', priority: 'high' })], []);
  assert.deepEqual(importantDates(available.tasks, available.events, [], new Date(now)).map(item => item.id), ['exam']);
});

void test('Task Risk keeps its existing 48-hour unlinked policy; homework also covers linked and overdue work', () => {
  const records = [task({ id: 'linked', dueAt: after(24), scheduledEventId: 'event' }), task({ id: 'overdue', dueAt: after(-1) }), task({ id: 'later', dueAt: after(60) })];
  const tasks = records.map(record => ({ id: record.id, title: record.title, status: record.status, dueAt: record.dueAt, source: record.source, revision: 1, estimatedMinutes: null, remainingMinutes: null, calendarBlockIds: record.scheduledEventId ? ['event'] : [], legacyScheduledEventId: record.scheduledEventId || null }));
  const result = detectTaskRisks({ source: 'desktop', format: 'records', capturedAt: now, calendarRevision: 1, complete: true, timeZone: 'Asia/Shanghai', tasks, totalMatching: tasks.length, truncated: false }, { now, policy: { enabled: true, scenarios: { task_risk: true, daily_planning: false, goal_review: false }, cooldownMinutes: 1440 } });
  assert.equal(result.status, 'ready'); assert.equal(result.suggestions.length, 0);
  assert.deepEqual(result.excluded.map(item => item.reason), ['linked_schedule', 'deadline_passed', 'outside_window']);
  assert.equal(homeworkDeadlines(records, now).total, 3);
});

void test('a same-named project is not a course link, but legacy course text and knowledge attribution survive', () => {
  const courses = [{ key: 'physics', name: '合成课程' }];
  const course = extra => all(homeworkDeadlines([task({ source: '合成课程', ...extra })], now, courses))[0].course;
  assert.equal(course({ project: '合成课程', courseKey: '' }), '未关联课程');
  assert.equal(course({}), '合成课程');
  assert.equal(course({ project: '合成课程', courseKey: 'physics' }), '合成课程');
  assert.equal(course({ project: '合成课程', knowledgeSource: { courseName: '原始出处' } }), '原始出处');
});

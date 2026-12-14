/* oxlint-disable typescript/no-require-imports */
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
const load = name => loadTs(path.join(__dirname, '../lib/', name + '.ts'));
const { taskOperations, refersToCurrentTask } = load('agent/task-intent');
const { routeConversationIntent } = load('agent/intent-router');
const { readCaptureDraft, readTaskCaptureInput, readTaskDeadlineRevision, resolveTaskReference, queryTasks, queryHomeworkTasks, taskDuplicates } = load('agent/service/task-capture');
const { runPlanningAgent } = load('agent/service/planning-service');
const { parseConversationResult } = load('ai-conversation');
const now = '2026-10-28T12:00:00+08:00';
const courses = [{ key: 'semi', name: '半导体物理' }, { key: 'dielectric', name: '星光场与磁性物理' }];
const task = { ...readCaptureDraft('我有半导体物理作业，下周四交，帮我记在待办里', now, courses), id: 'semi-task', status: 'inbox', createdAt: now };
const second = { ...task, id: 'dielectric-task', title: '星光场与磁性物理作业', courseKey: 'dielectric', source: '星光场与磁性物理' };

void test('D A: homework capture retains course, explicit deadline and no execution time or duration', () => {
  const input = '帮我记一下，星光场与磁性物理作业下周四交。';
  assert.equal(routeConversationIntent(input), 'task_capture');
  const result = readTaskCaptureInput(input, now, courses);
  assert.equal(result.draft.title, second.title);
  assert.equal(result.draft.courseKey, 'dielectric');
  assert.equal(result.draft.dueAt, '2026-11-05T15:59:59.000Z');
  assert.equal(result.draft.estimatedMinutes, null);
  assert.equal(Object.hasOwn(result.draft, 'startTime'), false);
  assert.deepEqual(result.notices, []);
});
void test('explicit notes stay on original Task note; ambiguous course can remain unassigned', () => {
  const result = readTaskCaptureInput('记一下，半导体物理作业周五交，说明：第三章第 2、4 题，写清推导过程', now, courses);
  assert.equal(result.draft.title, task.title);
  assert.equal(result.draft.note, '第三章第 2、4 题，写清推导过程');
  assert.equal(result.draft.dueAt, '2026-10-30T15:59:59.000Z');
  const ambiguous = readTaskCaptureInput('记一下，半导体物理作业周五交', now, [...courses, { key: 'semi-other', name: '半导体物理' }]);
  assert.equal(ambiguous.draft.courseKey, '');
});
void test('uncertain deadline can be left blank, but invalid dates and competing dates are never silently accepted', () => {
  for (const unknown of ['截止日期待定', '月底交', '下个月交', '下周交']) {
    const result = readTaskCaptureInput(`帮我记一下，半导体物理作业，${unknown}`, now, courses);
    assert.equal(result.draft.title, task.title, unknown);
    assert.equal(result.draft.dueAt, null, unknown);
    assert.match(result.notices.join(''), /留空.*先保存/, unknown);
  }
  for (const invalid of ['2026-02-30截止', '周四交，周五交'])
    assert.throws(() => readTaskCaptureInput(`记一下，半导体物理作业，${invalid}`, now, courses), /截止日期/);
});
void test('D B: later scheduling points to the same discussed homework without recreating it', () => {
  for (const input of ['帮我安排一下什么时候做', '再帮我安排一下什么时候做。', '帮我安排这份作业', '为这项作业排期，安排它明天做'])
    assert.equal(refersToCurrentTask(input), true, input);
  assert.equal(refersToCurrentTask('帮我安排线性代数作业'), false);
  assert.equal(taskDuplicates(task, [task]).existing.id, task.id);
});
void test('D C: teacher postponement and advance wording uses the original deadline parser', () => {
  for (const input of ['老师把截止日期延后到周五了', '这份作业截止时间推迟至周五', '把半导体物理作业截止日期提前到周五', '延期截止日期到周五']) {
    assert.equal(taskOperations(input).reviseDeadline, true, input);
    assert.equal(routeConversationIntent(input), 'revise', input);
    assert.equal(readTaskDeadlineRevision(input, now).dueAt, '2026-10-30T15:59:59.000Z', input);
  }
  assert.equal(readTaskDeadlineRevision('老师把截止日期延后到下周五晚上八点', now).dueAt, '2026-11-06T12:00:00.000Z');
  assert.ok(readTaskDeadlineRevision('截止日期延期到2026-02-30', now).error);
  assert.equal(readTaskDeadlineRevision('截止日期延后一天', now).dueAt, null);
  assert.ok(readTaskDeadlineRevision('截止日期延后到周五，周六交', now).error);
});
void test('D D: clear completion is a separate local task operation, not a plan or capture', async () => {
  for (const input of ['这份作业已经做完了。', '半导体物理作业完成了', '把这项任务标记为已完成', '它已经完成']) {
    const op = taskOperations(input);
    assert.equal(op.complete, true, input); assert.equal(op.capture, false); assert.equal(op.plan, false);
    assert.equal(routeConversationIntent(input), 'task_complete', input);
    const result = await runPlanningAgent(input, { now: () => now, dialogue: null, readContext: () => { throw Error('Unexpected Planner read'); } });
    assert.equal(result.handled, false);
  }
});
void test('negated, hypothetical, future, quoted or interrogative completion never grants a mutation', () => {
  for (const input of ['这份作业还没做完', '这份作业没有完成', '不要把这份作业标记为完成', '这份作业做完了吗？', '这份作业已经完成了吗', '这份作业完成了么', '这份作业完成了吧', '我没做完这份作业，但老师说完成了', '如果这份作业已经做完了', '我可能已经完成这份作业', '等作业做完了再标记完成', '明天这份作业就完成了', '老师问“这份作业做完了”是什么意思？', '解释一下“作业已经完成”', '举个例子，这份作业完成了']) {
    assert.equal(taskOperations(input).complete, false, input);
    assert.notEqual(routeConversationIntent(input), 'task_complete', input);
  }
});
void test('negated, hypothetical and quoted deadline changes remain read-only', () => {
  for (const input of ['不要把截止日期延后到周五', '老师还没把截止日期延后到周五', '老师未把截止日期改到周五', '如果老师把截止日期延后到周五', '截止日期延期到周五了吗？', '截止日期改到周五吗', '老师说“截止日期延后到周五”是什么意思？', '截止日期应该延后到周五'])
    assert.equal(taskOperations(input).reviseDeadline, false, input);
});
void test('current homework pointer resolves pronouns and teacher deadline update, preserving the source object', () => {
  for (const input of ['这份作业已经做完了', '老师把截止日期延后到周五了', '把这个任务截止改到下周五', '它什么时候交']) {
    const result = resolveTaskReference(input, [task, second], task.id);
    assert.equal(result.target, task, input); assert.equal(result.reason, 'matched');
  }
});
void test('an unresolved discussion requires a named target even when only one saved homework remains', () => {
  for (const input of ['这份作业已经做完了', '老师把截止日期延后到周五了', '它什么时候交']) {
    assert.equal(resolveTaskReference(input, [task], null, true).reason, 'missing', input);
  }
  assert.equal(resolveTaskReference('半导体物理作业已经做完了', [task], null, true).target, task);
  assert.match(queryTasks('它什么时候交', [task], null, now, courses, true), /没有找到可核实/);
});
void test('an explicit chat-only limitation overrides every local task operation', () => {
  for (const input of ['这份作业已经做完了，只是想聊。', '截止日期延后到周五了，先聊聊', '帮我记一下作业，只想聊', '帮我安排这份作业，先别排我想聊聊']) {
    assert.equal(routeConversationIntent(input), 'chat', input);
    assert.deepEqual(taskOperations(input), { capture: false, plan: false, query: false, reviseDeadline: false, complete: false, homeworkQuery: false }, input);
  }
});
void test('equal homework titles and deadlines in different known courses do not share a Task ID', () => {
  const marked = { ...task, title: '第一章练习', source: '课程作业' };
  assert.equal(taskDuplicates({ ...marked, courseKey: 'dielectric' }, [marked]).existing, null);
  assert.equal(taskDuplicates(marked, [marked]).existing.id, task.id);
  assert.equal(taskDuplicates({ ...marked, courseKey: 'dielectric' }, [{ ...marked, courseKey: '' }]).existing, null);
});
void test('explicit known name wins over current ID, and an unknown name never falls back to that ID', () => {
  assert.equal(resolveTaskReference('星光场与磁性物理作业已经做完了', [task, second], task.id).target, second);
  for (const input of ['线性代数作业已经做完了', '老师把线性代数作业截止日期延后到周五', '线性代数作业什么时候交？', '高等半导体物理作业完成了']) {
    const result = resolveTaskReference(input, [task, second], task.id);
    assert.equal(result.target, null, input); assert.equal(result.reason, 'missing', input);
  }
  assert.equal(resolveTaskReference('这份作业已经做完了', [second], 'deleted-task').target, null);
});
void test('multiple candidates or repeated titles require selection; generic homework does not point at a normal task', () => {
  const normal = { ...task, id: 'normal', title: '买打印纸', source: '个人任务', courseKey: '' };
  assert.equal(resolveTaskReference('这份作业已经做完了', [task, second]).reason, 'ambiguous');
  assert.equal(resolveTaskReference('半导体物理作业已经做完了', [task, { ...task, id: 'repeat' }]).reason, 'ambiguous');
  assert.equal(resolveTaskReference('半导体物理作业和星光场与磁性物理作业都完成了', [task, second], task.id).reason, 'ambiguous');
  assert.equal(resolveTaskReference('这份作业已经做完了', [task, normal], normal.id).target, null);
  assert.equal(resolveTaskReference('这份作业已经做完了', [task, normal]).target, task);
  assert.equal(resolveTaskReference('这份作业已经做完了', [{ ...task, title: '作业' }, second]).reason, 'ambiguous');
});
void test('already completed current target remains identifiable rather than toggling or selecting unrelated work', () => {
  const done = { ...task, status: 'done', completedAt: now };
  assert.equal(resolveTaskReference('这份作业已经做完了', [done, second], task.id).target, done);
  assert.equal(resolveTaskReference('这份作业已经做完了', [done, second]).target, second);
});
void test('D E: upcoming homework query uses deterministic saved records, including scheduled but unfinished work', () => {
  const tasks = [
    { ...task, dueAt: '2026-10-28T13:00:00+08:00', scheduledEventId: 'linked', status: 'scheduled' },
    { ...second, dueAt: '2026-10-27T23:59:59+08:00' },
    { ...task, id: 'recent', title: '半导体物理第二章作业', dueAt: '2026-11-01T12:00:00+08:00' },
    { ...task, id: 'done', title: '已完成作业', status: 'done', dueAt: '2026-10-29T12:00:00+08:00' },
    { ...task, id: 'cancelled', title: '已取消作业', status: 'cancelled', dueAt: '2026-10-29T12:00:00+08:00' },
    { ...task, id: 'ordinary', title: '去图书馆', dueAt: '2026-10-29T12:00:00+08:00' },
    { ...task, id: 'no-deadline', title: '待定作业', dueAt: null },
    { ...task, id: 'far', title: '远期作业', dueAt: '2026-11-28T12:00:00+08:00' },
  ];
  const before = JSON.stringify(tasks), input = '最近有哪些作业快到期了？';
  assert.equal(taskOperations(input).homeworkQuery, true); assert.equal(routeConversationIntent(input), 'query');
  const reply = queryTasks(input, tasks, null, now, courses);
  assert.match(reply, /今天截止/); assert.match(reply, /已逾期/); assert.match(reply, /2026-11-01/);
  assert.ok(reply.indexOf(second.title) < reply.indexOf(task.title));
  for (const title of ['已完成作业', '已取消作业', '去图书馆', '待定作业', '远期作业']) assert.ok(!reply.includes(title), title);
  assert.equal(JSON.stringify(tasks), before);
  assert.match(queryHomeworkTasks('有哪些逾期作业？', tasks, now, courses), /已逾期的未完成作业/);
  assert.ok(!queryHomeworkTasks('有哪些逾期作业？', tasks, now, courses).includes(task.title));
  assert.match(queryTasks('最近有哪些作业快到期了？', [], null, now), /目前没有/);
});
void test('task status/deadline query never invents missing records or dates, and support is not a query', () => {
  assert.match(queryTasks('线性代数作业什么时候交？', [task], task.id, now), /没有找到可核实/);
  assert.match(queryTasks('它什么时候交？', [{ ...task, dueAt: null }], task.id, now), /未设置截止日期/);
  assert.equal(routeConversationIntent('下周四要交半导体物理作业，最近有点忙。'), 'support');
});
void test('model cannot turn completion into a Calendar proposal or fabricate completion success', () => {
  const input = '这份作业已经做完了';
  const action = { type: 'upsert', title: task.title, date: '2026-10-29', startTime: '09:00', endTime: '10:00' };
  assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'plan', reply: '草案', actions: [action] }), [input], [], '2026-10-28', { intent: 'task_complete', dialogue: null }));
  assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'chat', reply: '已完成这项任务', actions: [] }), [input], [], '2026-10-28', { intent: 'task_complete', dialogue: null }), /尚未执行/);
});

/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const cache = new Map();
function loadTs(filename, overrides = null) {
  if (!overrides && cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} }; if (!overrides) cache.set(filename, loaded);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${code}\n})`, { filename })(loaded.exports, name => {
    if (overrides && Object.hasOwn(overrides, name)) return overrides[name];
    if (!name.startsWith('.') && !name.startsWith('@/')) return require(name);
    const target = name.startsWith('@/') ? path.resolve(__dirname, '..', name.slice(2)) : path.resolve(path.dirname(filename), name);
    if (path.extname(target)) return /\.tsx?$/.test(target) ? loadTs(target, overrides) : require(target);
    return loadTs(fs.existsSync(`${target}.tsx`) ? `${target}.tsx` : `${target}.ts`, overrides);
  }, loaded);
  return loaded.exports;
}
const load = name => loadTs(path.join(__dirname, '../lib/', name + '.ts'));
const { routeConversationIntent } = load('agent/intent-router');
const { taskOperations, refersToCurrentTask } = load('agent/task-intent');
const { deadlineLabel, readCaptureDraft, taskDuplicates, queryTasks } = load('agent/service/task-capture');
const { readTaskDeadline } = load('agent/service/planning-dialogue');
const { runPlanningAgent } = load('agent/service/planning-service');
const { createDesktopContextReader } = load('agent/service/desktop-context-reader');
const { parseConversationResult } = load('ai-conversation');
const at = '2026-10-25T03:00:00+08:00';
const capture = '我有半导体物理作业，下周四交，帮我记在待办里。';
const courses = [{ key: 'semi', name: '半导体物理' }];
const draft = readCaptureDraft(capture, at, courses);
const task = { ...draft, id: 'task-fixture', status: 'inbox', createdAt: at };
function facts(tasks = []) {
  const metadata = { source: 'desktop', capturedAt: at, calendarRevision: 1, complete: true };
  return { calendar: { ...metadata, courses: [{ id: 'course', code: 'semi', name: '半导体物理', day: 1, row: 2, span: 1, time: '18:00–19:00', activeWeeks: [8] }], events: [], annotations: [] },
    tasks: { ...metadata, format: 'records', tasks: tasks.map(task => ({ ...task, estimatedMinutes: null, remainingMinutes: null, revision: 1 })), calendarBlocks: [] } };
}
const options = extra => ({ now: () => at, dialogue: null, readContext: async () => facts(), ...extra });
void test('A: capture is distinct from planning and requires no Calendar read or duration', async () => {
  for (const input of [capture, '帮我记一下，半导体物理作业下周四交。', '添加一个待办：半导体物理作业，下周四交']) {
    assert.equal(routeConversationIntent(input), 'task_capture');
    assert.equal(readCaptureDraft(input, at, courses).title, task.title);
    const result = await runPlanningAgent(input, options({ readContext: () => { throw Error('Planner must not read'); } }));
    assert.equal(result.handled, false);
  }
  assert.equal(draft.estimatedMinutes, null); assert.equal(draft.courseKey, 'semi');
  assert.equal(draft.dueAt, '2026-10-29T15:59:59.000Z');
});
void test('deadline uses Shanghai clock and shared next-week rules across year/week boundaries', () => {
  assert.equal(readCaptureDraft(capture, '2026-10-25T16:00:00Z').dueAt, '2026-11-05T15:59:59.000Z');
  assert.equal(readCaptureDraft(capture, '2026-12-27T12:00:00+08:00').dueAt, '2026-12-31T15:59:59.000Z');
  assert.equal(readCaptureDraft('帮我记一下，半导体物理作业下周四晚上八点交', at).dueAt, '2026-10-29T12:00:00.000Z');
  assert.throws(() => readCaptureDraft('登记半导体物理作业，2026-02-30截止', at), /截止日期/);
  assert.throws(() => readCaptureDraft('登记半导体物理作业，下周四交，下周五交', at), /截止日期/);
  assert.equal(readCaptureDraft('记一下，买打印纸', at).dueAt, null);
});
void test('uncertain course does not prevent task capture', () => {
  assert.equal(readCaptureDraft(capture, at, []).courseKey, '');
  assert.equal(readCaptureDraft(capture, at, [...courses, { key: 'semi-2', name: '半导体物理' }]).courseKey, '');
});
void test('B: combined request keeps deadline on Task and execution tomorrow evening on Calendar proposal', async () => {
  const input = '半导体物理作业下周四交，帮我安排明天晚上做。';
  assert.equal(routeConversationIntent(input), 'plan');
  const result = await runPlanningAgent(input, options());
  assert.equal(result.status, 'proposal', JSON.stringify(result));
  assert.equal(result.input.newTask.title, task.title);
  assert.equal(result.input.newTask.dueAt, draft.dueAt);
  assert.equal(result.input.newTask.courseKey, 'semi');
  assert.equal(result.input.actions[0].date, '2026-10-26');
  assert.ok(result.input.actions[0].startTime >= '18:00');
});
void test('C: scheduling uses the just-captured stable ID and saved deadline without repeating the name', async () => {
  const input = '再帮我安排一下什么时候做。';
  assert.equal(refersToCurrentTask(input), true);
  const result = await runPlanningAgent(input, options({ selectedTaskIds: [task.id], readContext: async () => facts([task]) }));
  assert.equal(result.status, 'proposal', JSON.stringify(result));
  assert.equal(result.input.taskId, task.id); assert.equal(result.input.newTask, undefined);
  assert.equal(result.input.actions[0].title, task.title);
  assert.ok(Date.parse(result.dialogue.draft.endAt) <= Date.parse(task.dueAt));
});
void test('D: task query reads saved task facts and never guesses a missing deadline', async () => {
  const input = '半导体物理作业什么时候交？';
  assert.equal(routeConversationIntent(input), 'query');
  const queries = [];
  const result = await runPlanningAgent(input, options({ readContext: async query => { queries.push(query); return facts([task]); } }));
  assert.equal(result.status, 'query'); assert.match(result.reply, /2026-10-29/); assert.equal(result.input, undefined);
  assert.deepEqual(queries[0].requiredContext, ['tasks']);
  assert.match(queryTasks(input, []), /没有找到可核实/);
  assert.match(queryTasks(input, [{ ...task, dueAt: null }]), /未设置/);
});
void test('E: support, negation and operation questions never capture or schedule', async () => {
  for (const input of ['下周四要交半导体物理作业，最近有点忙。', '不要把作业记在待办里', '我应该如何登记任务？', '老师说“帮我记在待办里”是什么意思？', '明天晚上', '下周四交', '取消登记']) {
    assert.equal(taskOperations(input).capture, false, input);
    assert.notEqual(routeConversationIntent(input), 'plan', input);
    const result = await runPlanningAgent(input, options({ readContext: () => { throw Error('unexpected read'); } }));
    assert.equal(result.input, undefined);
  }
  assert.equal(routeConversationIntent('下周四要交半导体物理作业，最近有点忙。'), 'support');
  assert.equal(routeConversationIntent('最近很累，帮我记一下半导体物理作业，下周四交'), 'task_capture');
});
void test('F: exact duplicate is reused, different deadlines/courses or multiple matches require a choice', () => {
  assert.equal(taskDuplicates(draft, [task]).existing.id, task.id);
  for (const tasks of [[{ ...task, dueAt: '2026-11-05T15:59:59.000Z' }], [{ ...task, courseKey: 'other', source: '其他' }], [task, { ...task, id: 'second' }]]) {
    assert.equal(taskDuplicates(draft, tasks).existing, null);
    assert.ok(taskDuplicates(draft, tasks).similar.length);
  }
  assert.equal(taskDuplicates(draft, [{ ...task, status: 'done' }]).existing.status, 'done');
});
void test('existing combined task keeps its ID, differing deadlines cannot silently change it', async () => {
  const input = '半导体物理作业下周四交，帮我安排明天晚上做';
  const result = await runPlanningAgent(input, options({ readContext: async () => facts([task]) }));
  assert.equal(result.input.taskId, task.id); assert.equal(result.input.newTask, undefined);
  const changed = await runPlanningAgent(input, options({ readContext: async () => facts([{ ...task, dueAt: '2026-11-06T15:59:59.000Z' }]) }));
  assert.equal(changed.status, 'clarification'); assert.equal(changed.input, undefined);
  const legacy = await runPlanningAgent('新增半导体物理作业，并安排明天晚上做', options({ readContext: async () => facts([task]) }));
  assert.equal(legacy.input.taskId, task.id); assert.equal(legacy.input.newTask, undefined);
});
void test('task revision resolves separately; shared deadline parser preserves the new deadline', () => {
  assert.equal(routeConversationIntent('把这个任务截止日期改到下周五'), 'revise');
  assert.equal(readTaskDeadline('把这个任务截止日期改到下周五', at).dueAt, '2026-10-30T15:59:59.000Z');
});
void test('provider replies cannot turn capture/support/query into calendar writes or claim task success', () => {
  const action = { type: 'upsert', title: task.title, date: '2026-10-29', startTime: '09:00', endTime: '10:00' };
  for (const input of [capture, '半导体物理作业什么时候交？', '下周四要交半导体物理作业，最近有点忙']) {
    assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'plan', reply: '草案', actions: [action] }), [input], [], '2026-10-25', { intent: routeConversationIntent(input), dialogue: null }));
  }
  for (const reply of ['已添加半导体物理作业', '已登记待办', '已记下这个任务', '已成功保存任务'])
    assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'chat', reply, actions: [] }), ['你好'], [], '2026-10-25'), /尚未执行/);
});
void test('existing SQLite task save rolls back on failure; no Calendar or Proposal writes; restart and scheduling preserve ID', async () => {
  const root = path.resolve(__dirname, '../work/task-c'); fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'unit-store-')); const file = path.join(dir, 'test.sqlite');
  let store = new PersonalOsStore(file);
  await store.open(path.join(dir, 'legacy.json'), { tasks: [], courses: [], events: [], annotations: [] });
  const schema = () => store.db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all();
  const beforeSchema = schema();
  try {
    const before = store.readState();
    store.db.exec("CREATE TRIGGER reject_capture BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT,'fixture save failure'); END;");
    assert.throws(() => store.savePatch({ tasks: [task] }), /fixture save failure/);
    assert.deepEqual(store.readState(), before);
    store.db.exec('DROP TRIGGER reject_capture');
    store.savePatch({ tasks: [task] });
    assert.equal(store.readState().tasks[0].dueAt, draft.dueAt);
    assert.equal(store.readState().events.length, 0);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM plan_proposals').get().n, 0);
    store.close(); store = new PersonalOsStore(file); await store.open(path.join(dir, 'legacy.json'), {});
    const readContext = createDesktopContextReader({ loadState: async () => store.readState(), getPersonalModels: async () => store.listModels() }, () => at);
    const result = await runPlanningAgent('再帮我安排一下什么时候做', options({ selectedTaskIds: [task.id], readContext }));
    assert.equal(result.status, 'proposal', JSON.stringify(result)); assert.equal(result.input.taskId, task.id);
    assert.deepEqual(schema(), beforeSchema); assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  } finally { store.close(); }
});
void test('task capture datetime helpers format and parse Beijing datetime-local safely without throwing', () => {
  const { formatBeijingDatetimeLocal, parseBeijingDatetimeLocal } = loadTs(path.join(__dirname, '../components/tasks/task-capture-datetime.ts'));
  assert.equal(formatBeijingDatetimeLocal(null), '');
  assert.equal(formatBeijingDatetimeLocal(undefined), '');
  assert.equal(formatBeijingDatetimeLocal(''), '');
  assert.equal(formatBeijingDatetimeLocal('2026-10-29T15:59:59.000Z'), '2026-10-29T23:59');
  assert.equal(formatBeijingDatetimeLocal('2026-05-01T10:00:00+08:00'), '2026-05-01T10:00');
  assert.equal(formatBeijingDatetimeLocal('2026-05-01T10:00:30+08:00'), '2026-05-01T10:00');
  assert.equal(formatBeijingDatetimeLocal('2026-05-01T10:00:00-05:00'), '2026-05-01T23:00');
  assert.equal(formatBeijingDatetimeLocal('2026-12-31T18:30:00Z'), '2027-01-01T02:30');
  assert.equal(formatBeijingDatetimeLocal('0001-01-01T00:00:00+08:00'), '0001-01-01T00:00');
  assert.equal(formatBeijingDatetimeLocal('0000-12-31T16:00:00.000Z'), '0001-01-01T00:00');
  assert.equal(formatBeijingDatetimeLocal('9999-12-31T23:59:00+08:00'), '9999-12-31T23:59');
  for (const malformed of [
    '20260-05-01T10:00:00+08:00',
    '+020260-05-01T10:00:00+08:00',
    '2026-05-01T10:00:30:00+08:00',
    '2026-02-30T10:00:00+08:00',
    '2026-02-29T10:00:00+08:00',
    '9999-12-31T20:00:00Z',
    '0000-12-31T15:59:00Z',
    'not-a-date',
    '1',
  ]) {
    assert.doesNotThrow(() => assert.equal(formatBeijingDatetimeLocal(malformed), '', malformed));
  }

  assert.equal(parseBeijingDatetimeLocal(''), null);
  assert.equal(parseBeijingDatetimeLocal('2026-05-01T10:00'), '2026-05-01T10:00:00+08:00');
  assert.equal(parseBeijingDatetimeLocal('2026-05-01T10:00:30'), '2026-05-01T10:00:30+08:00');
  assert.equal(parseBeijingDatetimeLocal('2024-02-29T23:59'), '2024-02-29T23:59:00+08:00');
  assert.equal(parseBeijingDatetimeLocal('0001-01-01T00:00'), '0001-01-01T00:00:00+08:00');
  assert.equal(parseBeijingDatetimeLocal('9999-12-31T23:59'), '9999-12-31T23:59:00+08:00');
  assert.equal(formatBeijingDatetimeLocal(parseBeijingDatetimeLocal('2026-05-01T10:00:30')), '2026-05-01T10:00');
  for (const invalid of [
    '20260-05-01T10:00',
    '202600-05-01T10:00',
    '0000-05-01T10:00',
    '2026-02-30T10:00',
    '2026-02-29T10:00',
    '2026-04-31T10:00',
    '2026-05-01T24:00',
    '2026-05-01T10:60',
    '2026-05-01T10:00:60',
    '2026-05-01T10:00:30:00',
    '2026-05-01',
    'not-a-date',
    '   ',
  ]) {
    assert.equal(parseBeijingDatetimeLocal(invalid), undefined, invalid);
  }
});
void test('TaskCaptureCard bounds datetime-local and handles 5-digit years, seconds, and invalid calendar dates safely', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  let capturedInputs = [];
  const { TaskCaptureCard } = loadTs(path.join(__dirname, '../components/tasks/TaskCaptureCard.tsx'), {
    '@/components/ui/button': { Button: props => React.createElement('button', props) },
    '@/components/ui/input': { Input: props => { capturedInputs.push(props); return React.createElement('input', props); } },
  });
  let current = { draft: { ...draft }, similar: [] };
  const renderCard = value => {
    capturedInputs = [];
    const html = renderToStaticMarkup(React.createElement(TaskCaptureCard, {
      value,
      courses,
      busy: false,
      error: '',
      onChange: next => { current = next; },
      onSave: async () => {},
      onChoose: () => {},
      onCancel: () => {},
    }));
    const deadlineInput = capturedInputs.find(props => props.type === 'datetime-local');
    assert.ok(deadlineInput, 'expected datetime-local input');
    return { html, deadlineInput };
  };

  const initial = renderCard(current);
  assert.equal(initial.deadlineInput.min, '2000-01-01T00:00');
  assert.equal(initial.deadlineInput.max, '9999-12-31T23:59');
  assert.equal(initial.deadlineInput.value, '2026-10-29T23:59');
  assert.match(initial.html, /min="2000-01-01T00:00"/);
  assert.match(initial.html, /max="9999-12-31T23:59"/);

  // 5-digit year and invalid calendar date must not corrupt draft.dueAt or crash subsequent renders
  initial.deadlineInput.onChange({ target: { value: '20260-05-01T10:00' } });
  assert.equal(current.draft.dueAt, draft.dueAt);
  assert.doesNotThrow(() => renderCard(current));

  initial.deadlineInput.onChange({ target: { value: '2026-02-30T10:00' } });
  assert.equal(current.draft.dueAt, draft.dueAt);
  assert.doesNotThrow(() => renderCard(current));

  // Seconds-inclusive value must normalize cleanly instead of appending ':00+08:00' twice
  initial.deadlineInput.onChange({ target: { value: '2026-05-01T10:00:30' } });
  assert.equal(current.draft.dueAt, '2026-05-01T10:00:30+08:00');
  const afterSeconds = renderCard(current);
  assert.equal(afterSeconds.deadlineInput.value, '2026-05-01T10:00');

  // Standard datetime-local value and clearing the field
  afterSeconds.deadlineInput.onChange({ target: { value: '2026-05-01T10:00' } });
  assert.equal(current.draft.dueAt, '2026-05-01T10:00:00+08:00');
  assert.equal(renderCard(current).deadlineInput.value, '2026-05-01T10:00');

  afterSeconds.deadlineInput.onChange({ target: { value: '' } });
  assert.equal(current.draft.dueAt, null);
  assert.equal(renderCard(current).deadlineInput.value, '');
});
void test('TaskCaptureCard renders malformed draft.dueAt without throwing RangeError', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  let capturedInputs = [];
  const { TaskCaptureCard } = loadTs(path.join(__dirname, '../components/tasks/TaskCaptureCard.tsx'), {
    '@/components/ui/button': { Button: props => React.createElement('button', props) },
    '@/components/ui/input': { Input: props => { capturedInputs.push(props); return React.createElement('input', props); } },
  });
  for (const malformed of [
    '20260-05-01T10:00:00+08:00',
    '2026-05-01T10:00:30:00+08:00',
    '2026-02-30T10:00:00+08:00',
    'invalid-date',
    '9999-12-31T20:00:00Z',
  ]) {
    capturedInputs = [];
    assert.doesNotThrow(() => {
      renderToStaticMarkup(React.createElement(TaskCaptureCard, {
        value: { draft: { ...draft, dueAt: malformed }, similar: [] },
        courses,
        busy: false,
        error: '',
        onChange: () => {},
        onSave: async () => {},
        onChoose: () => {},
        onCancel: () => {},
      }));
    }, malformed);
    const deadlineInput = capturedInputs.find(props => props.type === 'datetime-local');
    assert.equal(deadlineInput.value, '', malformed);
  }
});
void test('empty or punctuation-only course names never match tasks or break valid disambiguation', () => {
  const noisy = [{ key: 'empty', name: '' }, { key: 'spaces', name: '   ' }, { key: 'dash', name: '---' }];
  for (const single of noisy) {
    const personal = readCaptureDraft('记一下，买打印纸', at, [single]);
    assert.equal(personal.courseKey, '', single.key);
    assert.equal(personal.source, '个人任务', single.key);
  }
  const matched = readCaptureDraft(capture, at, [...courses, ...noisy]);
  assert.equal(matched.courseKey, 'semi');
  assert.equal(matched.source, '半导体物理');
});
void test('single-character normalized course names avoid unrelated substring matches while preserving exact and C++ token matches', () => {
  const shortCourses = [{ key: 'c-lang', name: 'C' }, { key: 'cpp', name: 'C++' }, { key: 'r-lang', name: 'R' }];
  assert.equal(readCaptureDraft('记一下，Computer Networks homework', at, [{ key: 'cpp', name: 'C++' }]).courseKey, '');
  assert.equal(readCaptureDraft('记一下，Computer Networks homework', at, [{ key: 'c-lang', name: 'C' }]).courseKey, '');
  assert.equal(readCaptureDraft('记一下，Report', at, [{ key: 'r-lang', name: 'R' }]).courseKey, '');
  assert.equal(readCaptureDraft('记一下，Computer Networks homework', at, shortCourses).courseKey, '');
  assert.equal(readCaptureDraft('记一下，Report', at, shortCourses).courseKey, '');
  assert.equal(
    readCaptureDraft('记一下，Computer Networks homework', at, [...shortCourses, { key: 'cn', name: 'Computer Networks' }]).courseKey,
    'cn',
  );
  assert.equal(readCaptureDraft('记一下，R', at, shortCourses).courseKey, 'r-lang');
  assert.equal(readCaptureDraft('记一下，C', at, shortCourses).courseKey, 'c-lang');
  assert.equal(readCaptureDraft('记一下，C++', at, shortCourses).courseKey, 'cpp');
  assert.equal(readCaptureDraft('记一下，C++作业', at, shortCourses).courseKey, 'cpp');
  assert.equal(readCaptureDraft('记一下，C++ homework', at, shortCourses).courseKey, 'cpp');
  assert.equal(readCaptureDraft('记一下，AC++作业', at, shortCourses).courseKey, '');
  assert.equal(readCaptureDraft('记一下，C+++实验', at, shortCourses).courseKey, '');
});
void test('deadlineLabel and queryTasks handle malformed or out-of-range dueAt without throwing RangeError', () => {
  assert.equal(deadlineLabel(null), '未设置截止日期');
  assert.equal(deadlineLabel(undefined), '未设置截止日期');
  assert.equal(deadlineLabel(''), '未设置截止日期');
  assert.equal(deadlineLabel('2026-10-29T15:59:59.000Z'), '2026-10-29 23:59（北京时间）');
  assert.equal(deadlineLabel('0001-01-01T00:00:00.000Z'), '0001-01-01 08:00（北京时间）');
  assert.equal(deadlineLabel('9999-12-31T15:59:59.000Z'), '9999-12-31 23:59（北京时间）');
  for (const malformed of [
    'not-a-date',
    '10000-01-01T00:00:00.000Z',
    '+010000-01-01T00:00:00.000Z',
    '9999-12-31T20:00:00.000Z',
    '0000-01-01T00:00:00.000Z',
    '-000001-01-01T00:00:00.000Z',
    '+275760-09-13T00:00:00.000Z',
  ]) {
    assert.equal(deadlineLabel(malformed), '截止时间无效', malformed);
    const reply = queryTasks('半导体物理作业什么时候交？', [{ ...task, dueAt: malformed }]);
    assert.match(reply, /截止时间无效/, malformed);
  }
  assert.match(queryTasks('半导体物理作业什么时候交？', [{ ...task, dueAt: '' }]), /未设置截止日期/);
});

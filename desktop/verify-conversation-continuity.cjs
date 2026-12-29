/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { positionForDate } = require('./calendar-domain.mjs');
const cache = new Map();
function loadTs(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} }; cache.set(filename, loaded);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${code}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const target = path.resolve(path.dirname(filename), name);
    return path.extname(target) ? require(target) : loadTs(`${target}.ts`);
  }, loaded);
  return loaded.exports;
}
const { runPlanningAgent, createDesktopContextReader } = loadTs(path.join(__dirname, '../lib/agent/index.ts'));
const { routeConversationIntent } = loadTs(path.join(__dirname, '../lib/agent/intent-router.ts'));
const { parseConversationResult, cleanAssistantText, conversationTurnInstructions } = loadTs(path.join(__dirname, '../lib/ai-conversation.ts'));
const { readResponseDetail } = loadTs(path.join(__dirname, '../lib/conversation-policy.ts'));
const at = '2026-10-20T10:00:00+08:00', tomorrow = '2026-10-21';
const task = { id: 'hw1', title: '光电子作业', status: 'inbox', estimatedMinutes: 120, remainingMinutes: 120, dueAt: null, source: 'manual', revision: 1 };
const other = { ...task, id: 'hw2', title: '数学作业', estimatedMinutes: 45, remainingMinutes: 45 };
function data(extra = {}) {
  const meta = { source: 'desktop', capturedAt: at, calendarRevision: 7, complete: true };
  return { calendar: { ...meta, courses: [], events: [], annotations: [], ...extra.calendar },
    tasks: { ...meta, format: 'records', tasks: [task], calendarBlocks: [], ...extra.tasks } };
}
const options = (extra = {}) => ({ now: () => at, dialogue: null, readContext: async () => data(), ...extra });
const proposal = result => { assert.equal(result.status, 'proposal', JSON.stringify(result)); return result; };
const continueWith = (text, previous, extra = {}) => runPlanningAgent(text, options({ dialogue: previous.dialogue, hasPendingProposal: previous.status === 'proposal', ...extra }));
function course(id = 'c1', name = '示例课程28', start = '15:00', end = '17:00') {
  const position = positionForDate(tomorrow);
  return { id, name, day: position.day, row: 3, span: 1, time: `${start}–${end}`, activeWeeks: [position.week] };
}

test('A: same task and deadline survive tomorrow, evening, then +30 minutes through the real service and Adapter', async () => {
  let result = proposal(await runPlanningAgent('帮我安排完成光电子作业，大概两小时，周五交', options()));
  const original = result.dialogue;
  result = proposal(await continueWith('明天吧。', result));
  assert.equal(result.input.actions[0].date, tomorrow);
  result = proposal(await continueWith('改成晚上。', result));
  assert.equal(result.input.actions[0].startTime, '18:00');
  result = proposal(await continueWith('再加半小时。', result));
  assert.equal(result.input.actions[0].endTime, '20:30');
  assert.equal(result.dialogue.durationMinutes, 150);
  assert.equal(result.dialogue.goal, original.goal);
  assert.equal(result.dialogue.dueAt, original.dueAt);
  assert.deepEqual(result.dialogue.selectedTaskIds, ['hw1']);
  assert.deepEqual(result.basis, { expectedRevision: 7, taskId: 'hw1', taskRevision: 1 });
  assert.equal(result.dialogue.draft.status, 'candidate');
});

test('B: availability queries read Calendar only and never produce a saveable input, including during a discussion', async () => {
  const first = proposal(await runPlanningAgent('帮我安排光电子作业两小时', options()));
  for (const input of ['帮我看看这周哪天空', '帮我找本周的空闲时间', '查看明天日程', '明天有没有两小时空闲']) {
    const queries = [];
    const result = await continueWith(input, first, { readContext: async query => { queries.push(query); return { calendar: data().calendar }; } });
    assert.equal(result.status, 'query', input);
    assert.equal('input' in result, false);
    assert.equal('dialogue' in result, false, 'query cannot reset the suspended planning request');
    assert.deepEqual(queries[0].requiredContext, ['calendar']);
  }
});

test('C: support, advice and chat cannot silently become planning, even if a task/deadline is mentioned', async () => {
  for (const [input, intent] of [
    ['最近事情太多了，感觉有点累。', 'support'],
    ['光电子作业明天截止，我好累，感觉做不完', 'support'],
    ['我应该怎么安排这些任务？', 'advice'],
    ['你觉得先做作业还是先休息好？', 'advice'],
    ['我只是想聊聊', 'chat'],
  ]) {
    assert.equal(routeConversationIntent(input), intent);
    const result = await runPlanningAgent(input, options({ now: () => { throw new Error('clock'); }, readContext: () => { throw new Error('facts'); } }));
    assert.equal('input' in result, false);
    assert.equal(result.handled, intent === 'chat');
  }
  assert.equal(routeConversationIntent('我很累，但请帮我安排明天完成光电子作业'), 'plan');
});

test('D: cancellation releases every condition; new task resolves its own duration and stable ID', async () => {
  const readContext = async () => data({ tasks: { tasks: [task, other] } });
  const old = proposal(await runPlanningAgent('帮我安排明天晚上光电子作业两小时，周五交', options({ readContext })));
  const cancelled = await continueWith('取消当前安排', old, { readContext });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.dialogue, null);
  const fresh = proposal(await runPlanningAgent('帮我安排数学作业', options({ readContext, dialogue: cancelled.dialogue })));
  assert.equal(fresh.input.taskId, other.id);
  assert.equal(fresh.input.actions[0].date, '2026-10-20');
  assert.equal(fresh.dialogue.durationMinutes, null);
  assert.equal(fresh.dialogue.draft.durationMinutes, 45);
  assert.equal(fresh.dialogue.dailyWindow, null);
  assert.equal(fresh.dialogue.dueAt, null);
});

test('E: pronoun follows the current unique task and fresh course occurrence', async () => {
  const readContext = async () => data({ calendar: { courses: [course()] } });
  const first = proposal(await runPlanningAgent('帮我安排明天光电子作业两小时', options({ readContext })));
  const result = proposal(await continueWith('放到那门课之后。', first, { readContext }));
  assert.equal(result.input.taskId, 'hw1');
  assert.equal(result.input.actions[0].startTime, '17:00');
  assert.equal(result.dialogue.afterCourse.title, '示例课程28');
});

test('E: multiple targets ask one inline question; a numbered answer retains earlier date/duration', async () => {
  const readContext = async () => data({ calendar: { courses: [course()] }, tasks: { tasks: [task, other] } });
  const first = await runPlanningAgent('把它安排到课后吧', options({ readContext }));
  assert.equal(first.status, 'clarification');
  assert.equal(first.dialogue.pendingQuestion.kind, 'target');
  const dated = await continueWith('明天吧', first, { readContext });
  assert.equal(dated.dialogue.pendingQuestion.kind, 'target');
  const result = proposal(await continueWith('第二个', dated, { readContext }));
  assert.equal(result.input.taskId, 'hw2');
  assert.equal(result.input.actions[0].date, tomorrow);
  assert.equal(result.input.actions[0].startTime, '17:00');
});

test('E: multiple matching titles and courses are disambiguated within the original request', async () => {
  const duplicate = { ...task, id: 'hw3' };
  const readContext = async () => data({ tasks: { tasks: [task, duplicate] },
    calendar: { courses: [course(), course('c2', '数学', '09:00', '10:00')] } });
  const first = await runPlanningAgent('帮我安排明天光电子作业两小时', options({ readContext }));
  assert.equal(first.dialogue.pendingQuestion.kind, 'target');
  const chosen = proposal(await continueWith('第二个', first, { readContext }));
  assert.equal(chosen.input.taskId, 'hw3');
  const question = await continueWith('放到那门课之后', chosen, { readContext });
  assert.equal(question.dialogue.pendingQuestion.kind, 'course');
  const result = proposal(await continueWith('第一个', question, { readContext }));
  assert.equal(result.input.taskId, 'hw3');
  assert.equal(result.input.actions[0].startTime, '10:00');
});

test('F: no-solution retains requirements and rereads facts after changing only the time window', async () => {
  let reads = 0;
  const readContext = async () => { reads++; return data({ calendar: { events: [{ id: 'busy', title: '会议', date: tomorrow, startTime: '18:00', endTime: '00:00' }] } }); };
  const failed = await runPlanningAgent('帮我安排明天晚上光电子作业两小时，周五交', options({ readContext }));
  assert.equal(failed.status, 'no_solution');
  assert.equal(failed.dialogue.recovery, 'adjust_constraints');
  const before = reads;
  const recovered = proposal(await continueWith('改成上午', failed, { readContext }));
  assert(reads >= before + 2);
  assert.equal(recovered.dialogue.dueAt, failed.dialogue.dueAt);
  assert.equal(recovered.dialogue.durationMinutes, 120);
  assert.equal(recovered.input.taskId, 'hw1');
});

test('F: stale revision creates no reusable evidence and can regenerate from the same request', async () => {
  let reads = 0;
  const failed = await runPlanningAgent('帮我安排明天晚上光电子作业两小时', options({ readContext: async () => {
    const value = data();
    if (++reads > 1) { value.calendar.calendarRevision = 8; value.tasks.calendarRevision = 8; }
    return value;
  } }));
  assert.equal(failed.status, 'replan_required');
  assert.equal(failed.dialogue.recovery, 'refresh_facts');
  const result = proposal(await continueWith('重新生成', failed));
  assert.equal(result.input.taskId, 'hw1');
  assert.equal(result.dialogue.durationMinutes, 120);
  assert.equal(result.input.actions[0].date, tomorrow);
});

test('F: later and alternative candidates exclude old placement while retaining explicit window and deadline', async () => {
  const first = proposal(await runPlanningAgent('帮我安排明天晚上光电子作业两小时，周五交', options()));
  const later = proposal(await continueWith('还是太早了，晚一点。', first));
  assert.equal(later.input.actions[0].startTime, '18:30');
  assert.deepEqual(later.dialogue.dailyWindow, first.dialogue.dailyWindow);
  const alternate = proposal(await continueWith('这个方案不合适，重新找一个。', later));
  assert.equal(alternate.input.actions[0].startTime, '20:30');
  assert.equal(alternate.dialogue.dueAt, first.dialogue.dueAt);
});

test('G: invalid date, expired deadline, oversized delta and course conflicts remain guarded', async () => {
  const first = proposal(await runPlanningAgent('帮我安排明天晚上光电子作业两小时', options()));
  for (const input of ['昨天', '2026-02-30', '再加24小时']) {
    const result = await continueWith(input, first);
    assert.equal(result.status, 'clarification', input);
    assert.equal(result.dialogue.draft.status, 'invalid');
    assert.equal(result.input, undefined);
    assert.equal(result.dialogue.selectedTaskIds[0], 'hw1');
  }
  const expired = await runPlanningAgent('帮我安排光电子作业', options({ readContext: async () => data({ tasks: { tasks: [{ ...task, dueAt: '2026-10-19T23:00:00+08:00' }] } }) }));
  assert.equal(expired.status, 'clarification');
  const result = proposal(await runPlanningAgent('帮我安排明天光电子作业两小时，15:00-20:00', options({ readContext: async () => data({ calendar: { courses: [course()] } }) })));
  assert.equal(result.input.actions[0].startTime, '17:00');
});

test('pending question survives an unrelated query and a failed data read without leaking a candidate', async () => {
  const initial = await runPlanningAgent('明天晚上两小时', options({ readContext: () => { throw new Error('unnecessary'); } }));
  assert.equal(initial.dialogue.pendingQuestion.kind, 'target');
  assert.equal(initial.dialogue.durationMinutes, 120);
  const query = await continueWith('看看这周哪天空', initial);
  assert.equal('dialogue' in query, false);
  const named = proposal(await continueWith('光电子作业', initial));
  assert.equal(named.input.taskId, 'hw1');
  assert.equal(named.input.actions[0].date, tomorrow);
  assert.equal(named.input.actions[0].startTime, '18:00');
});

test('relative duration uses the effective task duration when no duration was explicitly repeated', async () => {
  const first = proposal(await runPlanningAgent('帮我安排明天光电子作业', options()));
  const next = proposal(await continueWith('再加半小时', first));
  assert.equal(next.dialogue.durationMinutes, 150);
});

test('response_detail is read with enable/delete validation and affects both prompts and planning explanations', async () => {
  const memory = value => ({ schemaVersion: 1, generation: 'fixture', revision: 1, enabled: true,
    memories: [{ id: 'm1', category: 'interaction_preference', key: 'response_detail', value, source: 'user_confirmed', enabled: true, createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString() }] });
  assert.equal(readResponseDetail(memory('detailed')), 'detailed');
  assert.equal(readResponseDetail({ ...memory('detailed'), enabled: false }), 'standard');
  assert.equal(readResponseDetail({ ...memory('detailed'), memories: [] }), 'standard');
  assert.equal(readResponseDetail(memory('invented')), 'standard');
  assert.match(conversationTurnInstructions('concise', 'support', null), /一两句/);
  assert.match(conversationTurnInstructions('detailed', 'advice', null), /解释依据/);
  const concise = proposal(await runPlanningAgent('帮我安排明天晚上光电子作业两小时', options({ responseDetail: 'concise' })));
  const detailed = proposal(await runPlanningAgent('帮我安排明天晚上光电子作业两小时', options({ responseDetail: 'detailed' })));
  assert(detailed.reply.length > concise.reply.length);
  assert.match(detailed.reply, /连续空闲/);
  assert.deepEqual(concise.input, detailed.input);
  const long = '一段需要完整呈现的解释。'.repeat(30);
  assert.equal(cleanAssistantText(long), long);
});

test('one existing model reply may locate a literal continuation clause; it cannot invent fields, IDs or omit a delta modifier', async () => {
  const first = proposal(await runPlanningAgent('帮我安排明天晚上光电子作业两小时', options()));
  const current = '这样可能更合适，再加半小时';
  const turn = { intent: 'unknown', dialogue: first.dialogue };
  const raw = evidence => JSON.stringify({ intent: 'revise', reply: '', actions: [], planningUpdate: { evidence } });
  const result = parseConversationResult(raw('再加半小时'), [current], [], '2026-10-20', turn);
  const next = proposal(await continueWith(result.continuation, first));
  assert.equal(next.dialogue.durationMinutes, 150);
  for (const evidence of ['半小时', '两小时', 'taskId=hw2', '明天']) {
    assert.throws(() => parseConversationResult(raw(evidence), [current], [], '2026-10-20', turn), /原要求/);
  }
  assert.throws(() => parseConversationResult(raw('再加半小时'), [current], [], '2026-10-20', { intent: 'support', dialogue: first.dialogue }), /只是交流/);
});

test('H: read-only intent, invented save claims and independent model actions cannot bypass the service', async () => {
  const action = { type: 'upsert', title: '安排', date: tomorrow, startTime: '18:00', endTime: '19:00' };
  const first = proposal(await runPlanningAgent('帮我安排光电子作业两小时', options()));
  for (const intent of ['chat', 'support', 'advice', 'query']) {
    assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'plan', reply: '草案', actions: [action] }), ['想聊聊'], [], tomorrow, { intent, dialogue: first.dialogue }));
  }
  assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'plan', reply: '草案', actions: [action] }), ['随便换个'], [], tomorrow, { intent: 'unknown', dialogue: first.dialogue }));
  assert.throws(() => parseConversationResult(JSON.stringify({ intent: 'chat', reply: '已经保存成功', actions: [] }), ['你好'], [], tomorrow), /尚未执行/);
});

test('H: real Store remains unchanged through multi-turn generation and cancellation; only successful apply writes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xike-continuity-'));
  const store = new PersonalOsStore(path.join(root, 'fixture.sqlite'));
  try {
    const legacy = path.join(root, 'seed.json');
    fs.writeFileSync(legacy, JSON.stringify({ tasks: [{ ...task, note: '', createdAt: at }], courses: [], events: [] }));
    await store.open(legacy, {});
    const readContext = createDesktopContextReader({ loadState: async () => store.readState(), getPersonalModels: async () => store.listModels() }, () => at);
    const before = store.readState();
    let result = proposal(await runPlanningAgent('帮我安排光电子作业两小时', options({ readContext })));
    for (const input of ['明天吧', '改成晚上', '再加半小时']) result = proposal(await continueWith(input, result, { readContext }));
    assert.deepEqual(store.readState(), before);
    assert.equal(store.listProposals().length, 0);
    const discarded = store.createProposal(result.input.actions, result.input.taskId, new Date(at));
    store.rejectProposal(discarded.id);
    assert.deepEqual(store.readState(), before);
    const pending = store.createProposal(result.input.actions, result.input.taskId, new Date(at));
    assert.deepEqual(store.readState(), before);
    const saved = store.applyProposal(pending.id, new Date(at));
    assert.equal(saved.events.length, 1);
    assert.equal(saved.events[0].taskId, 'hw1');
    assert.equal(saved.events[0].endTime, '20:30');
    assert.throws(() => store.applyProposal(pending.id, new Date(at)));
    assert.equal(store.readState().events.length, 1);
  } finally {
    store.close();
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('chat-only autosaves omit business fields and never acquire a newer business version; dirty edits retain the version guard', () => {
  const { conversationAutosavePatch } = loadTs(path.join(__dirname, '../lib/conversation-persistence.ts'));
  const business = { events: [{ id: 'local' }], tasks: [{ id: 'hw1' }], courses: [] };
  const signature = JSON.stringify(business);
  assert.deepEqual(conversationAutosavePatch(business, ['chat'], signature, 7), { chatHistory: ['chat'], expectedCalendarRevision: 7 });
  const dirty = { ...business, events: [{ id: 'unsaved' }] };
  assert.deepEqual(conversationAutosavePatch(dirty, ['chat'], signature, 7), { ...dirty, chatHistory: ['chat'], expectedCalendarRevision: 7 });
  assert.equal(conversationAutosavePatch(business, [], null, 7).expectedCalendarRevision, 7);
});


test('failed task-duration planning can accept a relative duration without asking for already known workload', async () => {
  const readContext = async () => data({ calendar: { events: [{ id: 'busy', title: '忙碌', date: tomorrow, startTime: '18:00', endTime: '00:00' }] } });
  const first = await runPlanningAgent('帮我安排明天晚上光电子作业', options({ readContext }));
  assert.equal(first.status, 'no_solution');
  const next = await continueWith('再加半小时', first, { readContext });
  assert.equal(next.status, 'no_solution');
  assert.equal(next.dialogue.durationMinutes, 150);
});
test('a new task after a failed request does not inherit the previous selected ID', async () => {
  const readContext = async () => data({ tasks: { tasks: [task, other] } });
  const first = await runPlanningAgent('帮我安排昨天光电子作业两小时', options({ readContext, selectedTaskIds: ['hw1'] }));
  const next = proposal(await runPlanningAgent('帮我安排数学作业', options({ readContext, dialogue: first.dialogue, selectedTaskIds: ['hw1'] })));
  assert.equal(next.input.taskId, 'hw2');
  assert.equal(next.dialogue.draft.durationMinutes, 45);
});
test('fresh-task deadline revisions update the unsaved task and preserve the other request conditions', async () => {
  const first = proposal(await runPlanningAgent('新建周五截止的项目报告并安排明天晚上两小时', options()));
  const next = proposal(await continueWith('截止日期改成周六', first));
  assert.equal(next.input.newTask.dueAt, next.dialogue.dueAt);
  assert.equal(next.dialogue.dueAt, '2026-10-24T15:59:59.000Z');
  assert.equal(next.input.actions[0].date, tomorrow);
  assert.equal(next.dialogue.durationMinutes, 120);
});


test('blocked new planning leaves the existing pending dialogue and draft intact', async () => {
  const first = proposal(await runPlanningAgent('帮我安排明天晚上光电子作业两小时', options()));
  const second = await continueWith('帮我安排数学作业', first);
  assert.equal(second.status, 'blocked');
  assert.deepEqual(second.dialogue, first.dialogue);
});
test('task titles containing addition words do not become relative-duration instructions', async () => {
  const first = proposal(await runPlanningAgent('帮我安排明天完成加法作业两小时', options({ readContext: async () => data({ tasks: { tasks: [] } }) })));
  assert.equal(first.dialogue.durationMinutes, 120);
});
test('compound verbs ending in 加/减 set absolute duration on first turn and follow-ups while explicit delta operators remain relative', async () => {
  const noTasks = { readContext: async () => data({ tasks: { tasks: [] } }) };
  const meeting = proposal(await runPlanningAgent('帮我安排明天参加1小时会议，下午', options(noTasks)));
  assert.equal(meeting.dialogue.durationMinutes, 60);
  assert.equal(meeting.input.actions[0].date, tomorrow);
  assert.equal(meeting.input.actions[0].startTime, '12:00');
  assert.equal(meeting.input.actions[0].endTime, '13:00');

  const interview = proposal(await runPlanningAgent('帮我安排明天参加30分钟面试', options(noTasks)));
  assert.equal(interview.dialogue.durationMinutes, 30);

  const lab = proposal(await runPlanningAgent('帮我安排明天参加2小时实验', options(noTasks)));
  assert.equal(lab.dialogue.durationMinutes, 120);

  const extraQa = proposal(await runPlanningAgent('帮我安排明天附加30分钟答疑', options(noTasks)));
  assert.equal(extraQa.dialogue.durationMinutes, 30);

  const pending = await runPlanningAgent('明天晚上两小时', options({ readContext: () => { throw new Error('unnecessary'); } }));
  assert.equal(pending.dialogue.durationMinutes, 120);
  const replaced = proposal(await continueWith('参加30分钟面试', pending, noTasks));
  assert.equal(replaced.dialogue.durationMinutes, 30);
  assert.equal(replaced.input.actions[0].startTime, '18:00');
  assert.equal(replaced.input.actions[0].endTime, '18:30');

  const { updatePlanningDialogue } = loadTs(path.join(__dirname, '../lib/agent/service/planning-dialogue.ts'));
  for (const phrase of ['改成参加30分钟面试', '改成附加30分钟答疑', '改成追加30分钟实验', '改成削减30分钟复盘', '改成缩减30分钟复盘']) {
    const updated = updatePlanningDialogue(phrase, pending.dialogue, [], at, true);
    assert.equal(updated.durationMinutes, 30, phrase);
  }

  let current = meeting;
  for (const [followupText, expectedMinutes, expectedEnd] of [
    ['再加半小时', 90, '13:30'],
    ['加30分钟', 120, '14:00'],
    ['增加30分钟', 150, '14:30'],
    ['加半小时', 180, '15:00'],
    ['缩短15分钟', 165, '14:45'],
    ['减30分钟', 135, '14:15'],
  ]) {
    current = proposal(await continueWith(followupText, current, noTasks));
    assert.equal(current.dialogue.durationMinutes, expectedMinutes, followupText);
    assert.equal(current.input.actions[0].endTime, expectedEnd, followupText);
  }
});
test('a past explicit date without a window keeps the original date clarification', async () => {
  const result = await runPlanningAgent('帮我安排2026-10-19光电子作业', options());
  assert.equal(result.status, 'clarification');
  assert.match(result.reply, /早于今天|过去/);
});


test('card edits remain part of the same dialogue; duration follow-up uses the visible draft', async () => {
  const { reflectPlanningDraft } = loadTs(path.join(__dirname, '../lib/agent/service/planning-dialogue.ts'));
  const first = proposal(await runPlanningAgent('帮我安排明天晚上光电子作业两小时，周五交', options()));
  const edited = reflectPlanningDraft(first.dialogue, [{ ...first.input.actions[0], endTime: '21:00' }]);
  const next = proposal(await continueWith('再加半小时', { ...first, dialogue: edited }));
  assert.equal(next.input.actions[0].endTime, '21:30');
  assert.equal(next.dialogue.dueAt, first.dialogue.dueAt);
  assert.equal(next.input.taskId, first.input.taskId);
  const incomplete = reflectPlanningDraft(first.dialogue, [{ ...first.input.actions[0], startTime: '' }]);
  assert.equal(incomplete.draft.status, 'invalid');
  const repaired = reflectPlanningDraft(incomplete, first.input.actions);
  assert.equal(repaired.draft.status, 'pending');
  const expired = { ...first.dialogue, recovery: 'refresh_facts', draft: { ...first.dialogue.draft, status: 'invalid' } };
  const editExpired = reflectPlanningDraft(expired, [{ ...first.input.actions[0], startTime: '' }]);
  assert.equal(reflectPlanningDraft(editExpired, first.input.actions).draft.status, 'invalid', 'card repair cannot revive expired evidence');
});

test('card edits outside or straddling dailyWindow widen window endTime while in-window edits preserve it', async () => {
  const { reflectPlanningDraft } = loadTs(path.join(__dirname, '../lib/agent/service/planning-dialogue.ts'));
  const morning = proposal(await runPlanningAgent('帮我安排明天上午光电子作业一小时', options()));
  assert.deepEqual(morning.dialogue.dailyWindow, { startTime: '08:00', endTime: '12:00' });
  assert.equal(morning.input.actions[0].startTime, '08:00');
  assert.equal(morning.input.actions[0].endTime, '09:00');

  // Moving draft past window end (14:00-15:00) must widen dailyWindow.endTime to 00:00 instead of creating an inverted window.
  const movedPast = reflectPlanningDraft(morning.dialogue, [{ ...morning.input.actions[0], startTime: '14:00', endTime: '15:00' }]);
  assert.deepEqual(movedPast.dailyWindow, { startTime: '14:00', endTime: '00:00' });
  const expandedPast = proposal(await continueWith('再加半小时', { ...morning, dialogue: movedPast }));
  assert.equal(expandedPast.input.actions[0].startTime, '14:00');
  assert.equal(expandedPast.input.actions[0].endTime, '15:30');
  const regeneratedPast = proposal(await continueWith('重新生成', { ...morning, dialogue: movedPast }));
  assert.equal(regeneratedPast.input.actions[0].startTime, '14:00');
  assert.equal(regeneratedPast.input.actions[0].endTime, '15:00');
  const laterPast = proposal(await continueWith('晚一点', { ...morning, dialogue: movedPast }));
  assert.equal(laterPast.input.actions[0].startTime, '14:30');
  assert.equal(laterPast.input.actions[0].endTime, '15:30');

  // Moving draft to start exactly at window end (12:00-13:00) must also widen endTime.
  const atBoundary = reflectPlanningDraft(morning.dialogue, [{ ...morning.input.actions[0], startTime: '12:00', endTime: '13:00' }]);
  assert.deepEqual(atBoundary.dailyWindow, { startTime: '12:00', endTime: '00:00' });
  const regeneratedBoundary = proposal(await continueWith('重新生成', { ...morning, dialogue: atBoundary }));
  assert.equal(regeneratedBoundary.input.actions[0].startTime, '12:00');
  assert.equal(regeneratedBoundary.input.actions[0].endTime, '13:00');

  // Straddling window end (11:30-12:30) must widen endTime so regeneration does not fail with insufficient_contiguous_time.
  const straddling = reflectPlanningDraft(morning.dialogue, [{ ...morning.input.actions[0], startTime: '11:30', endTime: '12:30' }]);
  assert.deepEqual(straddling.dailyWindow, { startTime: '11:30', endTime: '00:00' });
  const regeneratedStraddling = proposal(await continueWith('重新生成', { ...morning, dialogue: straddling }));
  assert.equal(regeneratedStraddling.input.actions[0].startTime, '11:30');
  assert.equal(regeneratedStraddling.input.actions[0].endTime, '12:30');
  const expandedStraddling = proposal(await continueWith('再加半小时', { ...morning, dialogue: straddling }));
  assert.equal(expandedStraddling.input.actions[0].startTime, '11:30');
  assert.equal(expandedStraddling.input.actions[0].endTime, '13:00');

  // Extending only endTime past window end (08:00-13:00) must widen endTime while keeping startTime.
  const extendedEnd = reflectPlanningDraft(morning.dialogue, [{ ...morning.input.actions[0], endTime: '13:00' }]);
  assert.deepEqual(extendedEnd.dailyWindow, { startTime: '08:00', endTime: '00:00' });
  const regeneratedExtended = proposal(await continueWith('重新生成', { ...morning, dialogue: extendedEnd }));
  assert.equal(regeneratedExtended.input.actions[0].startTime, '08:00');
  assert.equal(regeneratedExtended.input.actions[0].endTime, '13:00');

  // Midnight rollover (23:00-00:00) with implicit or explicit next-day endDate must widen endTime to 00:00.
  const midnightImplicit = reflectPlanningDraft(morning.dialogue, [{ ...morning.input.actions[0], startTime: '23:00', endTime: '00:00', endDate: '' }]);
  assert.deepEqual(midnightImplicit.dailyWindow, { startTime: '23:00', endTime: '00:00' });
  const midnightRegen = proposal(await continueWith('重新生成', { ...morning, dialogue: midnightImplicit }));
  assert.equal(midnightRegen.input.actions[0].startTime, '23:00');
  assert.equal(midnightRegen.input.actions[0].endTime, '00:00');
  assert.equal(midnightRegen.input.actions[0].endDate, '2026-10-22');
  const midnightExplicit = reflectPlanningDraft(morning.dialogue, [{ ...morning.input.actions[0], startTime: '23:00', endTime: '00:00', endDate: '2026-10-22' }]);
  assert.deepEqual(midnightExplicit.dailyWindow, { startTime: '23:00', endTime: '00:00' });

  // Cross-day edit past midnight (23:00 to next-day 01:00) must widen even when prior windowEnd (06:00) lexically exceeds 01:00.
  const dawn = proposal(await runPlanningAgent('帮我安排明天凌晨光电子作业一小时', options()));
  assert.deepEqual(dawn.dialogue.dailyWindow, { startTime: '00:00', endTime: '06:00' });
  const crossDay = reflectPlanningDraft(dawn.dialogue, [{ ...dawn.input.actions[0], startTime: '23:00', endDate: '2026-10-22', endTime: '01:00' }]);
  assert.deepEqual(crossDay.dailyWindow, { startTime: '23:00', endTime: '00:00' });

  // Editing within the existing morning window (09:00-10:00) must preserve endTime: '12:00'.
  const withinWindow = reflectPlanningDraft(morning.dialogue, [{ ...morning.input.actions[0], startTime: '09:00', endTime: '10:00' }]);
  assert.deepEqual(withinWindow.dailyWindow, { startTime: '09:00', endTime: '12:00' });
  const expandedWithin = proposal(await continueWith('再加半小时', { ...morning, dialogue: withinWindow }));
  assert.equal(expandedWithin.input.actions[0].startTime, '09:00');
  assert.equal(expandedWithin.input.actions[0].endTime, '10:30');
  assert.deepEqual(expandedWithin.dialogue.dailyWindow, { startTime: '09:00', endTime: '12:00' });
});

test('dialogueRequestOptions flags out-of-range/non-integer/negative recorded durations and marks zero estimate as defaultDuration', () => {
  const { dialogueRequestOptions, updatePlanningDialogue } = loadTs(path.join(__dirname, '../lib/agent/service/planning-dialogue.ts'));
  const base = updatePlanningDialogue('帮我安排毕业设计', null, ['p1'], at, false);
  const oversized = dialogueRequestOptions(base, at, { remainingMinutes: null, estimatedMinutes: 1800, dueAt: null });
  assert.equal(oversized.invalidRecordedDuration, true);
  assert.equal(oversized.defaultDuration, false);
  assert.equal(oversized.options.constraints.durationMinutes, 60);

  const fractional = dialogueRequestOptions(base, at, { remainingMinutes: null, estimatedMinutes: 45.5, dueAt: null });
  assert.equal(fractional.invalidRecordedDuration, true);
  assert.equal(fractional.defaultDuration, false);

  const negative = dialogueRequestOptions(base, at, { remainingMinutes: null, estimatedMinutes: -10, dueAt: null });
  assert.equal(negative.invalidRecordedDuration, true);
  assert.equal(negative.defaultDuration, false);

  const maxValid = dialogueRequestOptions(base, at, { remainingMinutes: null, estimatedMinutes: 1440, dueAt: null });
  assert.equal(maxValid.invalidRecordedDuration, false);
  assert.equal(maxValid.defaultDuration, false);
  assert.equal(maxValid.options.constraints.durationMinutes, 1440);

  const zeroEstimate = dialogueRequestOptions(base, at, { remainingMinutes: null, estimatedMinutes: 0, dueAt: null });
  assert.equal(zeroEstimate.invalidRecordedDuration, false);
  assert.equal(zeroEstimate.defaultDuration, true);
  assert.equal(zeroEstimate.options.constraints.durationMinutes, 60);

  const zeroRemaining = dialogueRequestOptions(base, at, { remainingMinutes: 0, estimatedMinutes: 60, dueAt: null });
  assert.equal(zeroRemaining.invalidRecordedDuration, false);
  assert.equal(zeroRemaining.defaultDuration, false);

  const explicit = { ...base, durationMinutes: 120 };
  const overridden = dialogueRequestOptions(explicit, at, { remainingMinutes: null, estimatedMinutes: 1800, dueAt: null });
  assert.equal(overridden.invalidRecordedDuration, false);
  assert.equal(overridden.defaultDuration, false);
  assert.equal(overridden.options.constraints.durationMinutes, 120);
});

test('out-of-range and fractional recorded task durations clarify while retaining task and window for duration follow-up', async () => {
  const capstone = { ...task, id: 'cap1', title: '毕业设计', estimatedMinutes: 1800, remainingMinutes: null };
  const readCapstone = async () => data({ tasks: { tasks: [capstone] } });
  const first = await runPlanningAgent('帮我安排明天上午毕业设计', options({ readContext: readCapstone }));
  assert.equal(first.status, 'clarification');
  assert.equal('input' in first, false);
  assert.match(first.reply, /超出单次可安排范围（1–1440 分钟）/);
  assert.deepEqual(first.dialogue.selectedTaskIds, ['cap1']);
  assert.deepEqual(first.dialogue.timeframe, { startDate: tomorrow, endDate: tomorrow });
  assert.deepEqual(first.dialogue.dailyWindow, { startTime: '08:00', endTime: '12:00' });
  const follow = proposal(await continueWith('120分钟', first, { readContext: readCapstone }));
  assert.equal(follow.input.taskId, 'cap1');
  assert.equal(follow.input.actions[0].date, tomorrow);
  assert.equal(follow.input.actions[0].startTime, '08:00');
  assert.equal(follow.input.actions[0].endTime, '10:00');
  assert.equal(follow.dialogue.durationMinutes, 120);

  const remOversized = { ...task, id: 'cap2', title: '大论文修改', estimatedMinutes: 60, remainingMinutes: 1500 };
  const readRem = async () => data({ tasks: { tasks: [remOversized] } });
  const remFirst = await runPlanningAgent('帮我安排大论文修改', options({ readContext: readRem }));
  assert.equal(remFirst.status, 'clarification');
  assert.deepEqual(remFirst.dialogue.selectedTaskIds, ['cap2']);

  const fractional = { ...task, id: 'frac1', title: '电路实验预习', estimatedMinutes: 45.5, remainingMinutes: null };
  const readFrac = async () => data({ tasks: { tasks: [fractional] } });
  const fracFirst = await runPlanningAgent('帮我安排明天下午电路实验预习', options({ readContext: readFrac }));
  assert.equal(fracFirst.status, 'clarification');
  assert.match(fracFirst.reply, /1–1440/);
  assert.deepEqual(fracFirst.dialogue.selectedTaskIds, ['frac1']);
  const fracFollow = proposal(await continueWith('45分钟', fracFirst, { readContext: readFrac }));
  assert.equal(fracFollow.input.taskId, 'frac1');
  assert.equal(fracFollow.input.actions[0].date, tomorrow);
  assert.equal(fracFollow.input.actions[0].startTime, '12:00');
  assert.equal(fracFollow.input.actions[0].endTime, '12:45');

  const zeroEst = { ...task, id: 'zero1', title: '整理实验记录', estimatedMinutes: 0, remainingMinutes: null };
  const readZeroEst = async () => data({ tasks: { tasks: [zeroEst] } });
  const asked = await runPlanningAgent('帮我安排明天下午整理实验记录', options({ readContext: readZeroEst, askForMissingDuration: true }));
  assert.equal(asked.status, 'clarification');
  assert.equal(asked.reply, '这项安排需要多少分钟？');
  assert.deepEqual(asked.dialogue.selectedTaskIds, ['zero1']);
  const supplied = proposal(await continueWith('90分钟', asked, { readContext: readZeroEst, askForMissingDuration: true }));
  assert.equal(supplied.input.taskId, 'zero1');
  assert.equal(supplied.input.actions[0].startTime, '12:00');
  assert.equal(supplied.input.actions[0].endTime, '13:30');
  const conciseDefault = proposal(await runPlanningAgent('帮我安排明天下午整理实验记录', options({ readContext: readZeroEst, responseDetail: 'concise' })));
  assert.equal(conciseDefault.input.actions[0].endTime, '13:00');
  assert.match(conciseDefault.reply, /默认 1 小时/);
});


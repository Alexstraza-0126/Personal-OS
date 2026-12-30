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

test('calendar inspection intersects a morning before limiting and retains all-day results', async () => {
  const events = [
    ['早餐', '06:30', '08:00'], ['通勤', '07:30', '08:30'],
    ['理发', '10:00', '11:00'], ['午饭', '12:00', '13:00'], ['超市', '15:00', '16:00'],
  ].map(([title, startTime, endTime]) => ({ id: title, date: tomorrow, title, startTime, endTime }));
  const opts = options({ readContext: async () => data({ calendar: { events } }) });
  const result = await runPlanningAgent('查看明天上午的日程', opts);
  assert.equal(result.status, 'query');
  assert.match(result.reply, /通勤[\s\S]*理发/);
  assert.doesNotMatch(result.reply, /早餐|午饭|超市/);
  const full = await runPlanningAgent('查看明天日程', opts);
  for (const event of events) assert.ok(full.reply.includes(event.title));
});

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

test('course-only inspection distinguishes an empty timetable from private appointments', async () => {
  const events = [{ id: 'e', title: '理发', date: tomorrow, startTime: '10:00', endTime: '11:00' }];
  const inspect = (input, courses = []) => runPlanningAgent(input,
    options({ readContext: async () => data({ calendar: { events, courses } }) }));
  assert.match((await inspect('查看明天有哪些课程')).reply, /没有课程/);
  const result = await inspect('查看明天有哪些课程', [course()]);
  assert.match(result.reply, /示例课程28/);
  assert.doesNotMatch(result.reply, /理发/);
  assert.match((await inspect('查看明天的课程和日程', [course()])).reply, /理发[\s\S]*示例课程28/);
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

test('next week begins Monday in Beijing even on Sundays and year boundaries', async () => {
  for (const [date, range] of [
    ['2030-01-01', '2030-01-07 至 2030-01-13'], ['2030-01-06', '2030-01-07 至 2030-01-13'],
    ['2030-01-31', '2030-02-04 至 2030-02-10'], ['2030-12-29', '2030-12-30 至 2031-01-05'],
  ]) {
    const now = () => date + 'T10:00:00+08:00';
    const result = await runPlanningAgent('看看下周的空闲时间', options({
      now, readContext: async () => data({ calendar: { capturedAt: now() } }),
    }));
    assert.equal(result.status, 'query');
    assert.ok(result.reply.startsWith(range), result.reply);
    assert.equal(result.reply.split('00:00–').length - 1, 7);
  }
  assert.equal((await runPlanningAgent('查看本周和下周空闲', options())).status, 'clarification');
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

test('the clarification example works verbatim and retains time validation', async () => {
  for (const delimiter of ['–', '-', '至', '到']) {
    const query = await runPlanningAgent(`查看明天09:00${delimiter}12:00的空闲时间`, options());
    assert.equal(query.status, 'query');
    assert.match(query.reply, /09:00–12:00/);
  }
  for (const range of ['12:00–09:00', '09:66–12:00', '09:00–24:00']) {
    assert.equal((await runPlanningAgent(`查看明天${range}的空闲时间`, options())).status, 'clarification');
  }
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

void test('the dawn window includes 06:00 as a right boundary only', async () => {
  for (const range of ['明天凌晨03:00到06:00', '明天凌晨03:00到凌晨06:00', '明天凌晨03:00到早上06:00']) {
    const result = proposal(await runPlanningAgent('帮我安排' + range + '复习两小时', options()));
    assert.deepEqual(result.dialogue.dailyWindow, { startTime: '03:00', endTime: '06:00' });
    assert.equal(result.input.actions[0].endTime, '05:00');
    const query = await runPlanningAgent('查看' + range + '的空闲时间', options());
    assert.equal(query.status, 'query');
    assert.match(query.reply, /03:00–06:00/);
    assert.equal('input' in query, false);
  }
  for (const range of ['明天凌晨03:00到06:01', '明天凌晨06:00']) {
    const result = await runPlanningAgent('帮我安排' + range + '复习30分钟', options());
    assert.equal(result.status, 'clarification', result.reply);
  }
});

void test('an omitted dawn period keeps the midnight deadline when scheduling', async () => {
  for (const range of ['明天凌晨12:00到12:30', '明天凌晨12:00到凌晨12:30', '今晚12:00到12:30']) {
    const plan = proposal(await runPlanningAgent('帮我安排' + range + '复习30分钟', options()));
    const action = plan.input.actions[0];
    assert.deepEqual(plan.dialogue.dailyWindow, { startTime: '00:00', endTime: '00:30' });
    assert.deepEqual([action.date, action.startTime, action.endTime], [tomorrow, '00:00', '00:30']);
    const tooLong = await runPlanningAgent('帮我安排' + range + '复习一小时', options());
    assert.equal(tooLong.status, 'no_solution', tooLong.reply);
  }
  const later = proposal(await runPlanningAgent('帮我安排今晚12:00到1:00复习一小时', options()));
  assert.equal(later.input.actions[0].date, tomorrow);
  assert.equal(later.input.actions[0].endTime, '01:00');
  for (const range of ['明天凌晨12:30到12:00', '明天凌晨12:30到12:15', '今晚12:30到12:00']) {
    const result = await runPlanningAgent('帮我安排' + range + '复习30分钟', options());
    assert.equal(result.status, 'clarification', result.reply);
  }
});

test('a late-night start is on the following date but midnight can end the selected day', async () => {
  const plan = proposal(await runPlanningAgent('帮我安排今晚12:00以后复习30分钟', options()));
  assert.equal(plan.input.actions[0].date, tomorrow);
  assert.equal(plan.input.actions[0].startTime, '00:00');
  assert.equal(plan.input.actions[0].endTime, '00:30');
  const query = await runPlanningAgent('查看明晚12:30以后的空闲时间', options());
  assert.equal(query.status, 'query', query.reply);
  assert.match(query.reply, /2026-10-22 00:30/);
  const end = await runPlanningAgent('查看明晚11:00到12:00的空闲时间', options());
  assert.equal(end.status, 'query', end.reply);
  assert.match(end.reply, /2026-10-21 23:00–(?:2026-10-22 )?00:00/);
  const unclear = await runPlanningAgent('查看晚上12:00以后的空闲时间', options());
  assert.equal(unclear.status, 'clarification', unclear.reply);
});

test('colon clocks preserve periods and refuse contradictory hours', async () => {
  for (const [time, expected] of [['下午3:00', '15:00'], ['15:00', '15:00'], ['中午12:00', '12:00'],
    ['凌晨12:00', '00:00'], ['下午3:00到5:00', '15:00–17:00'], ['上午9:00到下午3:00', '09:00–15:00']]) {
    const result = await runPlanningAgent(`查看明天${time}的空闲时间`, options());
    assert.equal(result.status, 'query', result.reply);
    assert.ok(result.reply.includes(tomorrow + ' ' + expected), result.reply);
  }
  assert.equal((await runPlanningAgent('查看明天上午15:00的空闲时间', options())).status, 'clarification');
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

test('historical queries read only the calendar while past planning remains blocked', async () => {
  const events = [{ id: 'e', title: '昨日事项', date: '2026-10-19', startTime: '09:00', endTime: '11:00' }];
  for (const when of ['昨天', '2026-10-18至2026-10-19']) {
    const result = await runPlanningAgent('查看' + when + '的日程', options({ readContext: async query => {
      assert.deepEqual(query.requiredContext, ['calendar']);
      return data({ calendar: { events } });
    } }));
    assert.equal(result.status, 'query');
    assert.match(result.reply, /昨日事项/);
    assert.ok(!('input' in result));
  }
  const plan = await runPlanningAgent('帮我安排昨天光电子作业', options());
  assert.equal(plan.status, 'clarification');
  assert.match(plan.reply, /过去/);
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

test('short evening aliases keep the same window, clipped to the future', async () => {
  for (const [alias, full] of [['今晚', '今天晚上'], ['明晚', '明天晚上']]) {
    const inspect = async word => (await runPlanningAgent('查看' + word + '的空闲时间', options())).reply;
    const result = await inspect(alias);
    assert.equal(result, await inspect(full));
    assert.match(result, /18:00–/);
  }
  const result = await runPlanningAgent('查看今晚的空闲时间', options({ now: () => '2026-10-20T20:00:00+08:00' }));
  assert.match(result.reply, /20:01–/);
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

test('day pages re-read the same snapshot and never leak event internals into a continuation', async () => {
  const events = Array.from({ length: 16 }, (_, i) => ({
    id: 'private-' + String(i).padStart(2, '0'), title: '项目' + String(i).padStart(2, '0'),
    date: tomorrow, startTime: '10:00', endTime: '10:05', note: 'private-note',
  }));
  const opts = options({ readContext: async () => data({ calendar: { events } }) });
  const first = await runPlanningAgent('查看明天日程', opts);
  assert.match(first.reply, /14 \/ 16/);
  assert.doesNotMatch(first.reply, /项目14|private/);
  assert.doesNotMatch(JSON.stringify(first.nextPage), /项目|private/);
  const next = { ...opts, calendarPage: first.nextPage };
  const last = await runPlanningAgent('继续查看', next);
  assert.match(last.reply, /项目14[\s\S]*项目15/);
  assert.doesNotMatch(last.reply, /项目13|private/);
  assert.equal(last.nextPage, undefined);
  const stale = await runPlanningAgent('继续查看', { ...next,
    readContext: async () => data({ calendar: { events, calendarRevision: 8 } }) });
  assert.match(stale.reply, /重新查询/);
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

const focusPreference = minutes => minutes === null ? null : {
  minutes, basis: { generation: 'memory_gen', revision: 3, preferenceId: 'focus_id' },
};

test('after an infeasible window only an unchanged focus choice can be reused', async () => {
  let focus = 45, workload = null, reads = 0;
  const opts = options({ askForMissingDuration: true,
    readFocusPreference: async () => { reads++; return focusPreference(focus); },
    readContext: async () => data({ tasks: { tasks: [{ ...task, estimatedMinutes: workload, remainingMinutes: workload }] } }) });
  const first = await runPlanningAgent('帮我安排明天09:00-09:30光电子作业', opts);
  assert.equal(first.status, 'clarification', first.reply);
  const blocked = await runPlanningAgent('采用专注时长', { ...opts, dialogue: first.dialogue });
  assert.equal(blocked.status, 'no_solution', blocked.reply);
  const retry = extra => runPlanningAgent('改成后天上午', { ...opts, dialogue: blocked.dialogue, ...extra });
  const unchanged = proposal(await retry({ responseDetail: 'concise' }));
  assert.equal(unchanged.dialogue.draft.durationMinutes, 45);
  assert.match(unchanged.reply, /选择的专注时长/);
  focus = 35;
  const revised = await retry();
  assert.equal(revised.status, 'clarification');
  assert.match(revised.reply, /35 分钟/);
  const changed = proposal(await runPlanningAgent('采用专注时长', { ...opts, dialogue: revised.dialogue }));
  assert.equal(changed.dialogue.draft.durationMinutes, 35);
  focus = null;
  const disabled = await retry();
  assert.equal(disabled.status, 'clarification');
  assert.doesNotMatch(disabled.reply, /45 分钟|采用专注时长/);
  workload = 25;
  const previousReads = reads;
  const fresh = proposal(await retry());
  assert.equal(fresh.dialogue.draft.durationMinutes, 25);
  assert.doesNotMatch(fresh.reply, /选择的专注时长/);
  const manual = proposal(await runPlanningAgent('改成后天上午20分钟', { ...opts, dialogue: blocked.dialogue }));
  assert.equal(manual.dialogue.draft.durationMinutes, 20);
  assert.doesNotMatch(manual.reply, /选择的专注时长/);
  assert.equal(reads, previousReads);
});

test('focus duration is opt-in, checked again and never displaces a workload', async () => {
  let minutes = 45;
  const opts = options({ askForMissingDuration: true, readFocusPreference: async () => focusPreference(minutes),
    readContext: async () => data({ tasks: { tasks: [{ ...task, estimatedMinutes: null, remainingMinutes: null }] } }) });
  const first = await runPlanningAgent('帮我安排明天光电子作业', opts);
  assert.equal(first.status, 'clarification');
  assert.match(first.reply, /45 分钟/);
  const next = { ...opts, dialogue: first.dialogue };
  const chosen = proposal(await runPlanningAgent('采用专注时长', next));
  assert.equal(chosen.dialogue.draft.durationMinutes, 45);
  assert.match(chosen.reply, /选择的专注时长/);
  minutes = 30;
  assert.equal((await runPlanningAgent('采用专注时长', next)).status, 'clarification');
  minutes = null;
  assert.doesNotMatch((await runPlanningAgent('采用专注时长', next)).reply, /45 分钟/);
  const direct = proposal(await runPlanningAgent('帮我安排明天光电子作业20分钟', opts));
  assert.equal(direct.dialogue.draft.durationMinutes, 20);
  const existing = proposal(await runPlanningAgent('采用专注时长', { ...next, readContext: async () => data() }));
  assert.equal(existing.dialogue.draft.durationMinutes, 120);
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-continuity-'));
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

test('a relative adjustment cannot convert a disabled focus selection into manual minutes', async () => {
  let focus = 45;
  const opts = options({ askForMissingDuration: true, readFocusPreference: async () => focusPreference(focus),
    readContext: async () => data({ tasks: { tasks: [{ ...task, estimatedMinutes: null, remainingMinutes: null }] } }) });
  const first = await runPlanningAgent('帮我安排明天光电子作业', opts);
  const selected = proposal(await runPlanningAgent('采用专注时长', { ...opts, dialogue: first.dialogue }));
  focus = null;
  for (const previous of [selected, await runPlanningAgent('改成后天', { ...opts, dialogue: selected.dialogue })]) {
    const extra = await runPlanningAgent('再加10分钟', { ...opts, dialogue: previous.dialogue });
    assert.equal(extra.status, 'clarification');
    assert.equal(extra.dialogue.durationMinutes, null);
    const manual = proposal(await runPlanningAgent('改成20分钟', { ...opts, dialogue: extra.dialogue }));
    assert.equal(manual.dialogue.draft.durationMinutes, 20);
    assert.equal(manual.basis.memory, undefined);
  }
});

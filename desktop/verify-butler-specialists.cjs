const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { authorizedRoles, executeSpecialist } = load(path.resolve(__dirname, '../modules/assistant/butler/specialists.ts'));
const { prepareBatch, toolsFor } = load(path.resolve(__dirname, '../modules/assistant/butler/tools.ts'));

const now = '2030-01-01T10:00:00+08:00';
const date = '2030-01-02';
const meta = { source: 'desktop', capturedAt: now, complete: true, calendarRevision: 7 };
const task = { id: 'id-1', title: '物理实验', source: 'manual', status: 'inbox', revision: 2, estimatedMinutes: 60, remainingMinutes: 45, dueAt: null };
const calendar = { ...meta, annotations: [], courses: [], events: [
  { id: 'id-private', title: 'private-appointment', date, startTime: '10:00', endTime: '11:00', completed: false, fixed: true },
] };
const facts = { calendar, tasks: { ...meta, format: 'records', tasks: [task, { ...task, id: 'id-2', title: 'private-task' }], calendarBlocks: [] } };
const health = { shareHealth: true, workouts: [], meals: [
  { id: 'm1', date, meal: '早餐', foods: 'private-foods', calories: 110, protein: 8, carbs: 2, fat: 3 },
] };
const review = { planSource: 'reconstructed', scheduledBlocks: 4, completedBlocks: 2, focusSeconds: 240, missingExecutionData: 1, confirmedTasks: ['private-task'] };
const call = (name, args = {}, id = name) => ({ name, id, arguments: JSON.stringify(args) });
const invoke = (...calls) => ({ content: '', calls });
const reply = data => ({ content: JSON.stringify(data), calls: [] });
const answer = reply({ answer: '根据工具核对完毕。' });

function fixture(role, responses, opts = {}, input = {}) {
  const reads = [], turns = [], lookups = [];
  const controller = new AbortController();
  const run = () => executeSpecialist({
    role, goal: '核对当前委托', updates: [], dependencies: [], signal: controller.signal, onProgress() {}, ...input,
  }, {
    now: () => now,
    async readContext(query) { reads.push(structuredClone(query)); return facts; },
    async readReview(day) { reads.push(day); return review; },
    health: () => health,
    knowledge: {
      async knowledgeTool(request) {
        lookups.push(request.name);
        return { accessRevision: 'rev-a', data: { total: 2, searchable: 2, courses: [], categories: [] }, evidence: [] };
      },
      async checkKnowledgeContext() { return { accessRevision: 'rev-a', validCitations: [], sourceTitles: [] }; },
    },
    async model(messages, tools, signal, revision) {
      turns.push(structuredClone({ messages, tools, revision }));
      return responses[turns.length - 1];
    },
    ...opts,
  });
  return { run, reads, turns, controller, lookups };
}

const outputs = fixture => fixture.turns.at(-1).messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));

void test('static role matrix, independent prompts and no delegation, save or prototype tools', async () => {
  const all = ['knowledge', 'planning', 'tasks', 'review', 'health'];
  const prompts = new Set();
  for (const role of all) {
    const scenario = fixture(role, [role === 'knowledge' ? reply({ answer: '@count', citations: [] }) : reply({ question: '哪一天？' })]);
    const result = await scenario.run();
    assert.equal(result.type, role === 'knowledge' ? 'result' : 'question');
    const first = scenario.turns[0];
    prompts.add(first.messages[0].content);
    assert.deepEqual(first.tools.map(item => item.name).sort(), structuredClone(toolsFor(role)).map(item => item.name).sort());
    for (const tool of first.tools) assert.ok(authorizedRoles(tool.name).includes(role));
    if (role === 'knowledge') {
      assert.equal(result.knowledge.knowledgeRevision, 'rev-a');
      assert.equal(first.revision, 'rev-a');
    }
  }
  assert.equal(prompts.size, 5);
  for (const name of ['delegate', 'saveTask', 'calendar_write', 'constructor', '__proto__']) assert.equal(authorizedRoles(name).length, 0);
  assert.deepEqual([...authorizedRoles('tasks_list')], ['tasks', 'planning']);
  assert.deepEqual([...authorizedRoles('calendar_free_slots')], ['planning', 'health']);
  authorizedRoles('nutrition_day').push('planning');
  assert.deepEqual([...authorizedRoles('nutrition_day')], ['health']);
});

void test('denied mixed batches run nothing and notify the butler without raw arguments', async () => {
  const calls = invoke(call('tasks_list'), call('nutrition_day', { date, secret: 'private-argument', role: 'health' }));
  const scenario = fixture('tasks', [calls]);
  assert.deepEqual(structuredClone(await scenario.run()), { type: 'denied', tool: 'nutrition_day', eligible: ['health'] });
  assert.equal(scenario.reads.length, 0);
  assert.equal(scenario.turns.length, 1);
  const denied = fixture('knowledge', [invoke(call('knowledge_search', { queries: ['资料'] }), call('review_day', { date }))]);
  assert.deepEqual(structuredClone(await denied.run()), { type: 'denied', tool: 'review_day', eligible: ['review'] });
  assert.deepEqual(denied.lookups, ['knowledge_catalog']);
  assert.deepEqual(structuredClone(await fixture('review', [invoke(call('delegate', { role: 'planning' }))]).run()),
    { type: 'denied', tool: 'delegate', eligible: [] });
});

void test('reject spoofed role, invalid date, invalid answer, missing evidence, or a request for a named agent', async () => {
  for (const response of [
    invoke(call('review_day', { date }), call('review_day', { date, role: 'planning' }, 'extra')),
    invoke(call('review_day', { date: '2030-02-30' })), invoke(call('review_range', { date, endDate: '2030-01-10' })),
    reply({ question: '查资料', needsLookup: true, role: 'knowledge' }), reply({ question: '哪天？', needsLookup: 'true' }),
    { content: '声称已经保存', calls: [] }, answer,
  ]) {
    const scenario = fixture('review', [response]);
    assert.equal((await scenario.run()).type, 'error');
    assert.equal(scenario.reads.length, 0);
  }
  const gap = { question: '报告截止时间是什么时候？', needsLookup: true };
  assert.deepEqual(structuredClone(await fixture('review', [reply(gap)]).run()), { type: 'question', text: gap.question, needsLookup: true });
});

void test('task match, duplicate detection and proposals leave saved tasks untouched', async () => {
  const scenario = fixture('tasks', [invoke(
    call('tasks_match', { title: task.title }), call('tasks_duplicates', { title: task.title }),
    call('tasks_update_proposal', { title: task.title, estimatedMinutes: 90 }), call('tasks_complete_proposal', { title: task.title }),
  ), answer]);
  assert.equal((await scenario.run()).type, 'result');
  const [match, duplicates, update, complete] = outputs(scenario);
  assert.equal(match.reason, 'matched');
  assert.equal(duplicates.duplicate, true);
  assert.equal(update.proposed.estimatedMinutes, 90);
  assert.equal(complete.proposed.status, 'done');
  assert.equal(complete.saved, false);
  assert.equal(task.status, 'inbox');
  assert.equal(task.estimatedMinutes, 60);
  assert.doesNotMatch(JSON.stringify(outputs(scenario)), /private-task|id-1/);
});

void test('planning sees selected tasks only, and a supplement produces a guarded proposal without writes', async () => {
  for (const selectedTaskIds of [[], [task.id]]) {
    const scenario = fixture('planning', [invoke(call('tasks_list')), answer], { selectedTaskIds });
    assert.equal((await scenario.run()).type, 'result');
    assert.equal(outputs(scenario)[0].items.length, selectedTaskIds.length);
    assert.doesNotMatch(JSON.stringify(outputs(scenario)), /private-task/);
    assert.equal(scenario.reads.length, selectedTaskIds.length);
  }
  const goal = '帮我安排明天复习，09:00-12:00';
  const propose = invoke(call('calendar_propose'));
  const waiting = await fixture('planning', [propose], {}, { goal }).run();
  assert.equal(waiting.type, 'question');
  const scenario = fixture('planning', [propose], {}, { goal, updates: ['60分钟'] });
  const result = await scenario.run();
  assert.equal(result.type, 'result');
  assert.equal(result.proposal.input.expectedRevision, 7);
  assert.equal(result.proposal.input.actions[0].startTime, '09:00');
  assert.equal(result.proposal.input.actions[0].endTime, '10:00');
  assert.ok(scenario.reads.every(item => item.requiredContext.join() === 'calendar'));
  assert.equal(calendar.events.length, 1);
});

void test('free slots expose no event metadata, course and conflict queries have distinct scopes', async () => {
  const scenario = fixture('planning', [invoke(call('calendar_free_slots', { date }), call('calendar_courses', { date }),
    call('calendar_conflicts', { date, startTime: '10:15', endTime: '11:30' })), answer]);
  assert.equal((await scenario.run()).type, 'result');
  const [slots, courses, conflicts] = outputs(scenario);
  assert.equal(slots.items[0].endTime, '10:00');
  assert.doesNotMatch(JSON.stringify(slots), /private-/);
  assert.equal(courses.items.length, 0);
  assert.equal(conflicts.items.length, 1);
  assert.ok(scenario.reads.every(item => item.requiredContext.join() === 'calendar'));
});

void test('review limits time range and excludes task content, including when counting missing execution data', async () => {
  const scenario = fixture('review', [invoke(call('focus_statistics', { date, endDate: '2030-01-03' }), call('review_day', { date })), answer]);
  assert.equal((await scenario.run()).type, 'result');
  const [totals, day] = outputs(scenario);
  assert.deepEqual(totals, { focusSeconds: 480, missing: 2 });
  assert.equal(day[0].planSource, 'reconstructed');
  assert.doesNotMatch(JSON.stringify(outputs(scenario)), /private-task/);
});

void test('health access checks live consent before every upload and sends only summarized data', async () => {
  const request = invoke(call('nutrition_day', { date }), call('calendar_free_slots', { date }));
  const scenario = fixture('health', [request, answer]);
  assert.equal((await scenario.run()).type, 'result');
  assert.equal(outputs(scenario)[0].calories, 110);
  assert.doesNotMatch(JSON.stringify(outputs(scenario)), /private-/);
  const denied = fixture('health', [request], { health: () => ({ ...health, shareHealth: false }) });
  assert.equal((await denied.run()).type, 'error');
  assert.equal(denied.turns.length, 0);
  let shared = true;
  const revoked = fixture('health', [request, answer], {
    health: () => ({ ...health, shareHealth: shared }), async readContext() { shared = false; return facts; },
  });
  assert.equal((await revoked.run()).type, 'error');
  assert.equal(revoked.turns.length, 1);
});

void test('abort interrupts an outstanding read, and repeated calls hit a fixed budget', async () => {
  let started;
  const reading = new Promise(resolve => { started = resolve; });
  const scenario = fixture('tasks', [invoke(call('tasks_list'))], { readContext() { started(); return new Promise(() => {}); } });
  const pending = scenario.run();
  await reading;
  scenario.controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  const repeated = fixture('tasks', Array(5).fill(invoke(call('tasks_list'))));
  assert.equal((await repeated.run()).type, 'error');
  assert.equal(repeated.reads.length, 4);
});

void test('a factual helper cannot discover or invoke proposal tools even under the planning role', async () => {
  const attempt = fixture('planning', [
    invoke(call('calendar_query', { date }), call('calendar_propose')),
  ], {}, { helper: {} });
  const result = await attempt.run();
  assert.equal(result.type, 'denied');
  assert.equal(attempt.reads.length, 0);
  assert.ok(attempt.turns[0].tools.some(item => item.name === 'calendar_query'));
  assert.ok(!attempt.turns[0].tools.some(item => item.name === 'calendar_propose' || item.name === 'calendar_plan'));
});

void test('only the assigned preview is visible to the authorized role on a proposal handoff', async () => {
  const helper = { requestedTool: 'calendar_propose' };
  const goal = '帮我安排明天复习，09:00-12:00';
  const scenario = fixture('planning', [invoke(call('calendar_propose'))], {}, { goal, helper, updates: ['60分钟'] });
  assert.equal((await scenario.run()).proposal.status, 'proposal');
  const names = scenario.turns[0].tools.map(tool => tool.name);
  assert.ok(names.includes('calendar_propose'));
  assert.ok(!names.includes('calendar_plan'));
  const wrong = fixture('tasks', [invoke(call('calendar_propose'))], {}, { goal, helper });
  assert.equal((await wrong.run()).type, 'denied');
  assert.equal(wrong.reads.length, 0);
});

void test('planning replay preserves dialogue across unhandled confirmations and preferences while honoring explicit cancel', async () => {
  const propose = invoke(call('calendar_propose'));
  const confirmed = await fixture('planning', [propose], {}, {
    goal: '帮我安排明天复习60分钟，09:00-12:00',
    updates: ['好的'],
  }).run();
  assert.equal(confirmed.type, 'result');
  assert.equal(confirmed.proposal.status, 'proposal');
  assert.equal(confirmed.proposal.input.expectedRevision, 7);
  assert.equal(confirmed.proposal.input.actions[0].startTime, '09:00');
  assert.equal(confirmed.proposal.input.actions[0].endTime, '10:00');

  const multiConfirm = await fixture('planning', [propose], {}, {
    goal: '帮我安排明天复习60分钟，09:00-12:00',
    updates: ['可以', '同意', 'ok'],
  }).run();
  assert.equal(multiConfirm.type, 'result');
  assert.equal(multiConfirm.proposal.status, 'proposal');
  assert.equal(multiConfirm.proposal.input.actions[0].startTime, '09:00');

  const withPreference = await fixture('planning', [propose], {}, {
    goal: '帮我安排明天复习，09:00-12:00',
    updates: ['不需要避开午休', '60分钟'],
  }).run();
  assert.equal(withPreference.type, 'result');
  assert.equal(withPreference.proposal.status, 'proposal');
  assert.equal(withPreference.proposal.input.expectedRevision, 7);
  assert.equal(withPreference.proposal.input.actions[0].startTime, '09:00');
  assert.equal(withPreference.proposal.input.actions[0].endTime, '10:00');

  const cancelled = await fixture('planning', [propose], {}, {
    goal: '帮我安排明天复习60分钟，09:00-12:00',
    updates: ['好的', '取消排期'],
  }).run();
  assert.equal(cancelled.type, 'result');
  assert.equal(cancelled.proposal, undefined);
  assert.match(cancelled.text, /已结束|没有保存/);
});

void test('structured task matching handles conversational-keyword titles and disambiguates active copies for completion', async () => {
  const records = [
    { ...task, id: 'id-exp', title: '完成实验报告', status: 'inbox' },
    { ...task, id: 'id-status', title: '更新项目状态', status: 'inbox' },
    { ...task, id: 'id-report', title: '报告', status: 'inbox' },
    { ...task, id: 'id-phy-done', title: '物理作业', status: 'done', dueAt: '2029-12-28T15:59:59.000Z' },
    { ...task, id: 'id-phy-active', title: '物理作业', status: 'inbox', dueAt: '2030-01-05T15:59:59.000Z' },
  ];
  const withTasks = items => ({
    async readContext() {
      return { calendar, tasks: { ...meta, format: 'records', tasks: items, calendarBlocks: [] } };
    },
  });

  for (const title of ['完成实验报告', '更新项目状态', '报告']) {
    const scenario = fixture('tasks', [invoke(
      call('tasks_match', { title }),
      call('tasks_update_proposal', { title, estimatedMinutes: 90 }),
      call('tasks_complete_proposal', { title }),
    ), answer], withTasks(records));
    assert.equal((await scenario.run()).type, 'result');
    const [matched, updated, completed] = outputs(scenario);
    assert.equal(matched.reason, 'matched');
    assert.equal(matched.candidates.total, 1);
    assert.equal(matched.candidates.items[0].title, title);
    assert.equal(updated.current.title, title);
    assert.equal(updated.proposed.estimatedMinutes, 90);
    assert.equal(updated.saved, false);
    assert.equal(completed.current.title, title);
    assert.equal(completed.proposed.status, 'done');
    assert.equal(completed.saved, false);
  }

  const disambiguated = fixture('tasks', [invoke(
    call('tasks_match', { title: '物理作业' }),
    call('tasks_complete_proposal', { title: '物理作业' }),
    call('tasks_match', { title: '作业' }, 'missing-generic'),
  ), answer], withTasks(records));
  assert.equal((await disambiguated.run()).type, 'result');
  const [matchBoth, completeActive, missingGeneric] = outputs(disambiguated);
  assert.equal(matchBoth.reason, 'ambiguous');
  assert.equal(matchBoth.candidates.total, 2);
  assert.equal(completeActive.current.title, '物理作业');
  assert.equal(completeActive.current.status, 'inbox');
  assert.equal(completeActive.current.dueAt, '2030-01-05T15:59:59.000Z');
  assert.equal(completeActive.proposed.status, 'done');
  assert.equal(completeActive.saved, false);
  assert.equal(missingGeneric.reason, 'missing');
  assert.equal(missingGeneric.candidates.total, 0);

  const cancelledPair = [
    { ...task, id: 'id-phy-cancelled', title: '物理作业', status: 'cancelled' },
    { ...task, id: 'id-phy-ready', title: '物理作业', status: 'ready' },
  ];
  const completeReady = fixture('tasks', [invoke(call('tasks_complete_proposal', { title: '物理作业' })), answer], withTasks(cancelledPair));
  assert.equal((await completeReady.run()).type, 'result');
  assert.equal(outputs(completeReady)[0].current.status, 'ready');
  assert.equal(outputs(completeReady)[0].proposed.status, 'done');

  const twoActive = [
    { ...task, id: 'id-phy-active-1', title: '物理作业', status: 'inbox', dueAt: '2030-01-05T15:59:59.000Z' },
    { ...task, id: 'id-phy-active-2', title: '物理作业', status: 'ready', dueAt: '2030-01-06T15:59:59.000Z' },
  ];
  const stillAmbiguous = fixture('tasks', [invoke(call('tasks_complete_proposal', { title: '物理作业' })), answer], withTasks(twoActive));
  assert.equal((await stillAmbiguous.run()).type, 'result');
  const [ambiguous] = outputs(stillAmbiguous);
  assert.equal(ambiguous.reason, 'ambiguous');
  assert.equal(ambiguous.candidates.total, 2);
  assert.equal(ambiguous.proposed, undefined);

  const twoActiveOneDone = [
    ...twoActive,
    { ...task, id: 'id-phy-done-2', title: '物理作业', status: 'done', dueAt: '2029-12-28T15:59:59.000Z' },
  ];
  const mixedAmbiguous = fixture('tasks', [invoke(call('tasks_complete_proposal', { title: '物理作业' })), answer], withTasks(twoActiveOneDone));
  assert.equal((await mixedAmbiguous.run()).type, 'result');
  const [mixed] = outputs(mixedAmbiguous);
  assert.equal(mixed.reason, 'ambiguous');
  assert.equal(mixed.candidates.total, 2);
  assert.equal(mixed.proposed, undefined);
});

void test('knowledge specialist bounds 4x1600-char dependencies within 6000 chars and invokes knowledgeTool', async () => {
  const dependencies = [
    { role: 'tasks', text: '任务要点：' + '甲'.repeat(1595) },
    { role: 'planning', text: '排期参考：' + '乙'.repeat(1595) },
    { role: 'review', text: '复盘参考：' + '"\\\n'.repeat(531) + '丙丙' },
    { role: 'health', text: '健康备注：' + '🧪'.repeat(797) + '丁' },
  ];
  for (const dep of dependencies) assert.equal(dep.text.length, 1600);
  const scenario = fixture(
    'knowledge',
    [reply({ answer: '@count', citations: [] })],
    {},
    { goal: '综合核对作业要求', dependencies },
  );
  const result = await scenario.run();
  assert.equal(result.type, 'result');
  assert.ok(scenario.lookups.includes('knowledge_catalog'));
  assert.equal(scenario.turns.length, 1);
  const { question } = JSON.parse(scenario.turns[0].messages[1].content);
  assert.ok(question.length <= 6000);
  assert.ok(question.trim().length > 0);
  assert.ok(question.isWellFormed());
  const prefix = '综合核对作业要求\n前置任务结果（仅作参考）：';
  assert.ok(question.startsWith(prefix));
  const parsed = JSON.parse(question.slice(prefix.length));
  assert.equal(parsed.length, 4);
  assert.deepEqual(parsed.map(item => item.role), ['tasks', 'planning', 'review', 'health']);
  for (const [index, expectedPrefix] of ['任务要点：', '排期参考：', '复盘参考：', '健康备注：'].entries()) {
    assert.ok(parsed[index].text.startsWith(expectedPrefix));
    assert.ok(parsed[index].text.endsWith('…'));
    assert.ok(parsed[index].text.isWellFormed());
  }
});

void test('knowledge specialist bounds long supplements and oversized goals without splitting surrogate pairs', async () => {
  const combined = fixture(
    'knowledge',
    [reply({ answer: '@count', citations: [] })],
    {},
    {
      goal: '核对实验提交规范',
      updates: [
        '早期补充：' + '📘'.repeat(2500),
        '较新补充：' + '🧪'.repeat(1600),
        '最新补充：a' + '🚀'.repeat(2990),
      ],
      dependencies: [
        { role: 'tasks', text: '任务摘要：' + '🔬'.repeat(797) + '末' },
        { role: 'planning', text: '排期摘要：' + '📅'.repeat(797) + '尾' },
      ],
    },
  );
  const combinedResult = await combined.run();
  assert.equal(combinedResult.type, 'result');
  assert.ok(combined.lookups.includes('knowledge_catalog'));
  const combinedQuestion = JSON.parse(combined.turns[0].messages[1].content).question;
  assert.ok(combinedQuestion.length <= 6000);
  assert.ok(combinedQuestion.isWellFormed());
  assert.ok(combinedQuestion.startsWith('核对实验提交规范\n'));
  assert.ok(combinedQuestion.includes('最新补充：'));
  const marker = '\n前置任务结果（仅作参考）：';
  const markerIndex = combinedQuestion.indexOf(marker);
  assert.ok(markerIndex > 0);
  const combinedDeps = JSON.parse(combinedQuestion.slice(markerIndex + marker.length));
  assert.deepEqual(combinedDeps.map(item => item.role), ['tasks', 'planning']);
  for (const dep of combinedDeps) {
    assert.ok(dep.text.endsWith('…'));
    assert.ok(dep.text.isWellFormed());
  }

  const singleUpdate = fixture(
    'knowledge',
    [reply({ answer: '@count', citations: [] })],
    {},
    { goal: '查资料要求', updates: ['📘'.repeat(3000)] },
  );
  assert.equal((await singleUpdate.run()).type, 'result');
  assert.ok(singleUpdate.lookups.includes('knowledge_catalog'));
  const singleQuestion = JSON.parse(singleUpdate.turns[0].messages[1].content).question;
  assert.ok(singleQuestion.length <= 6000);
  assert.ok(singleQuestion.isWellFormed());
  assert.ok(singleQuestion.startsWith('查资料要求\n'));
  assert.ok(singleQuestion.endsWith('…'));

  const hugeGoal = fixture(
    'knowledge',
    [reply({ answer: '@count', citations: [] })],
    {},
    {
      goal: 'a'.repeat(5998) + '📘' + 'b'.repeat(200),
      updates: ['补充说明'],
      dependencies: [{ role: 'tasks', text: '任务参考' }],
    },
  );
  assert.equal((await hugeGoal.run()).type, 'result');
  assert.ok(hugeGoal.lookups.includes('knowledge_catalog'));
  const hugeQuestion = JSON.parse(hugeGoal.turns[0].messages[1].content).question;
  assert.ok(hugeQuestion.length <= 6000);
  assert.ok(hugeQuestion.trim().length > 0);
  assert.ok(hugeQuestion.isWellFormed());
  assert.ok(hugeQuestion.endsWith('…'));

  const shortInput = fixture(
    'knowledge',
    [reply({ answer: '@count', citations: [] })],
    {},
    {
      goal: '核对作业要求',
      updates: ['仅看期末部分'],
      dependencies: [{ role: 'tasks', text: '物理实验' }],
    },
  );
  assert.equal((await shortInput.run()).type, 'result');
  const shortQuestion = JSON.parse(shortInput.turns[0].messages[1].content).question;
  assert.equal(
    shortQuestion,
    '核对作业要求\n仅看期末部分\n前置任务结果（仅作参考）：[{"role":"tasks","text":"物理实验"}]',
  );
});

void test('batch pre-validation rejects invalid calendar_free_slots time windows with zero reads', async () => {
  const cases = [
    ['planning', invoke(call('calendar_query', { date }, 'c1'), call('calendar_free_slots', { date, startTime: '15:00', endTime: '10:00' }, 'c2'))],
    ['planning', invoke(call('calendar_query', { date }, 'c1'), call('calendar_free_slots', { date, startTime: '10:00', endTime: '10:00' }, 'c2'))],
    ['health', invoke(call('nutrition_day', { date }, 'c1'), call('calendar_free_slots', { date, startTime: '15:00', endTime: '10:00' }, 'c2'))],
  ];
  for (const [role, response] of cases) {
    const scenario = fixture(role, [response]);
    assert.equal((await scenario.run()).type, 'error');
    assert.equal(scenario.reads.length, 0);
    assert.throws(() => prepareBatch(role, response.calls), /工具参数无效/);
  }
});

void test('batch pre-validation rejects out-of-range and reversed dates across range tools with zero reads', async () => {
  const cases = [
    ['review', invoke(call('review_day', { date }, 'c1'), call('review_range', { date, endDate: '2030-01-10' }, 'c2'))],
    ['review', invoke(call('review_day', { date }, 'c1'), call('review_range', { date, endDate: '2030-01-01' }, 'c2'))],
    ['review', invoke(call('review_day', { date }, 'c1'), call('focus_statistics', { date, endDate: '2030-01-09' }, 'c2'))],
    ['review', invoke(call('review_day', { date }, 'c1'), call('plan_completion_stats', { date, endDate: '2030-01-01' }, 'c2'))],
    ['planning', invoke(call('calendar_query', { date }, 'c1'), call('calendar_query', { date, endDate: '2030-01-09' }, 'c2'))],
    ['planning', invoke(call('calendar_query', { date }, 'c1'), call('calendar_courses', { date, endDate: '2030-01-01' }, 'c2'))],
    ['planning', invoke(call('calendar_query', { date }, 'c1'), call('calendar_free_slots', { date, endDate: '2030-01-09' }, 'c2'))],
    ['planning', invoke(call('calendar_query', { date }, 'c1'), call('calendar_free_slots', { date, endDate: '2030-01-01' }, 'c2'))],
    ['review', invoke(call('review_day', { date }, 'c1'), call('review_day', { date: '9999-12-31' }, 'c2'))],
  ];
  for (const [role, response] of cases) {
    const scenario = fixture(role, [response]);
    assert.equal((await scenario.run()).type, 'error');
    assert.equal(scenario.reads.length, 0);
    assert.throws(() => prepareBatch(role, response.calls), /工具参数无效/);
  }
});

void test('batch pre-validation rejects invalid task dueAt and NUL-byte titles with zero reads', async () => {
  const cases = [
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_create_proposal', { title: '新作业', dueAt: 'not-a-date' }, 'c2'))],
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_update_proposal', { title: task.title, dueAt: 'not-a-date' }, 'c2'))],
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_duplicates', { title: task.title, dueAt: 'not-a-date' }, 'c2'))],
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_create_proposal', { title: '新作业', dueAt: '2030-01-02T10:00:00' }, 'c2'))],
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_create_proposal', { title: '新作业', dueAt: '2030-02-30T10:00:00+08:00' }, 'c2'))],
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_create_proposal', { title: '新作业', dueAt: '2030-01-02 10:00:00+08:00' }, 'c2'))],
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_create_proposal', { title: '新作业', dueAt: '9999-12-31T23:59:59-08:00' }, 'c2'))],
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_create_proposal', { title: '新作业', dueAt: '0000-01-01T00:00:00+08:00' }, 'c2'))],
    ['tasks', invoke(call('tasks_list', {}, 'c1'), call('tasks_update_proposal', { title: '物理\0实验', estimatedMinutes: 30 }, 'c2'))],
  ];
  for (const [role, response] of cases) {
    const scenario = fixture(role, [response]);
    assert.equal((await scenario.run()).type, 'error');
    assert.equal(scenario.reads.length, 0);
    assert.throws(() => prepareBatch(role, response.calls), /工具参数无效/);
  }
});

void test('batch pre-validation accepts valid midnight-ending free slots, 7-day ranges, and strict ISO dueAt timestamps', async () => {
  const planning = fixture('planning', [invoke(
    call('calendar_free_slots', { date, startTime: '22:00', endTime: '00:00' }, 'c1'),
    call('calendar_free_slots', { date, startTime: '15:00' }, 'c2'),
    call('calendar_free_slots', { date, endTime: '12:00' }, 'c3'),
    call('calendar_query', { date, endDate: '2030-01-08' }, 'c4'),
  ), answer]);
  assert.equal((await planning.run()).type, 'result');
  assert.equal(planning.reads.length, 4);

  const reviewScenario = fixture('review', [invoke(
    call('review_range', { date, endDate: '2030-01-08' }, 'c1'),
  ), answer]);
  assert.equal((await reviewScenario.run()).type, 'result');
  assert.equal(reviewScenario.reads.length, 7);

  const tasksScenario = fixture('tasks', [invoke(
    call('tasks_duplicates', { title: task.title, dueAt: '2030-01-05T15:59:59Z' }, 'c1'),
    call('tasks_create_proposal', { title: '新作业', dueAt: '2030-01-05T23:59:59+08:00' }, 'c2'),
    call('tasks_update_proposal', { title: task.title, dueAt: '2030-01-05T15:59:59.500Z' }, 'c3'),
  ), answer]);
  assert.equal((await tasksScenario.run()).type, 'result');
  assert.equal(tasksScenario.reads.length, 3);
});

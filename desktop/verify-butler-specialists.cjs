const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { authorizedRoles, executeSpecialist } = load(path.resolve(__dirname, '../modules/assistant/butler/specialists.ts'));
const { toolsFor } = load(path.resolve(__dirname, '../modules/assistant/butler/tools.ts'));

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

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { routeButler, validateActions, validateJobs } = load(path.join(__dirname, '../modules/assistant/butler/router.ts'));

const run = (runId, goal, question) => ({
  runId, goal, revision: 2, status: question ? 'waiting' : 'running',
  jobs: [{ id: 'job', role: 'planning', status: question ? 'waiting' : 'running' }],
  questions: question ? [{ jobId: 'job', questionId: 'q-' + runId, text: question }] : [],
});
const homework = run('a', '排作业时间', '作业需要几个小时？');
const training = run('b', '做训练计划', '每周训练几次？');
const data = (text, options = {}) => ({ text, runs: [homework, training], history: [], now: '2027-01-04T14:00:00+08:00', ...options });
const supplement = (runId, content) => ({ type: 'SUPPLEMENT', runId, questionId: 'q-' + runId, content });
const facts = { id: 'facts', role: 'knowledge', goal: '查作业要求', dependsOn: [] };
const slots = { id: 'slots', role: 'planning', goal: '查空闲', dependsOn: [] };
const plan = { id: 'plan', role: 'planning', goal: '排作业时间', dependsOn: ['facts', 'slots'] };
const request = { type: 'NEW', goal: '根据作业要求和空闲安排时间', jobs: [plan, facts, slots] };
const response = actions => ({ content: JSON.stringify({ actions }), calls: [] });
const send = (input, model) => routeButler(input, model, new AbortController().signal);
const noRequest = async () => assert.fail('ambiguous or stale input must not call the model');

void test('one butler request plans parallel work and dependencies with only the task index and bounded history', async () => {
  const input = data(request.goal, {
    runs: [{ ...homework, detail: '不可见', citations: ['不可见'], jobs: [{ ...homework.jobs[0], result: '不可见' }] }],
    history: [{ role: 'user', text: '不可见' }, ...Array(12).fill({ role: 'assistant', text: '答'.repeat(600) + '不可见' })],
    focusedRunId: 'a',
  });
  let count = 0;
  const result = await send(input, async (messages, tools, signal) => {
    count++;
    assert.equal(tools.length, 0);
    assert.equal(signal.aborted, false);
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, 'system');
    assert.match(messages[0].content, /管家/);
    assert.equal(messages[1].role, 'user');
    assert.doesNotMatch(messages[1].content, /不可见/);
    const { history, runs, text, focusedRunId } = JSON.parse(messages[1].content);
    assert.equal(history.length, 12);
    assert.equal(text, request.goal);
    assert.equal(focusedRunId, 'a');
    assert.deepEqual(runs[0].questions, [{ questionId: 'q-a', text: homework.questions[0].text }]);
    return response([request]);
  });
  assert.equal(count, 1);
  assert.deepEqual(structuredClone(result), [request]);
});

void test('one message can supplement separate tasks and start an independent new goal', async () => {
  const input = data('作业要三小时，训练每周两次。另外查一下昨天的复盘。');
  const actions = [
    supplement('a', '作业要三小时'), supplement('b', '训练每周两次'),
    { type: 'NEW', goal: '查昨天的复盘', jobs: [{ id: 'review', role: 'review', goal: '查昨天的复盘', dependsOn: [] }] },
  ];
  assert.deepEqual(structuredClone(await send(input, async () => response(actions))), actions);
});

void test('duration, frequency and explicit task take priority over conversational focus', async () => {
  for (const [text, runId] of [['三个小时', 'a'], ['每周两次', 'b']]) {
    const other = runId === 'a' ? 'b' : 'a';
    const input = data(text, { focusedRunId: other });
    assert.throws(() => validateActions([supplement(other, text)], input));
    assert.equal(validateActions([supplement(runId, text)], input)[0].runId, runId);
  }
  const runs = [homework, run('c', '给报告排期', '报告要多久？')];
  const options = { runs, focusedRunId: 'a' };
  for (const text of ['3', '三个小时', '约 3 小时']) {
    const answer = await send(data(text, options), noRequest);
    assert.equal(answer[0].type, 'CLARIFY');
    assert.match(answer[0].text, /作业.*报告/);
  }
  const input = data('三个小时', { ...options, targetId: 'c' });
  assert.throws(() => validateActions([supplement('a', input.text)], input));
  assert.throws(() => validateActions([request], input));
  assert.equal(validateActions([supplement('c', input.text)], input)[0].runId, 'c');
  assert.equal((await send({ ...input, targetId: 'missing' }, noRequest))[0].type, 'CLARIFY');
});

void test('short controls require one eligible target and respect explicit selection and focus', async () => {
  const cancel = runId => ({ type: 'CANCEL', runId });
  assert.equal((await send(data('取消'), noRequest))[0].type, 'CLARIFY');
  const follow = data('继续', { targetId: 'b', runs: [{ ...homework, status: 'cancelled' }, { ...training, status: 'succeeded' }] });
  const followAction = { type: 'FOLLOW_UP', runId: 'b', content: follow.text };
  assert.deepEqual(structuredClone(await send(follow, async () => response([followAction]))), [followAction]);
  const input = data('取消', { focusedRunId: 'a' });
  assert.equal(validateActions([cancel('a')], input)[0].runId, 'a');
  assert.throws(() => validateActions([cancel('b')], input));
  assert.throws(() => validateActions([cancel('a'), cancel('b')], input));
  assert.equal(validateActions([cancel('b')], { ...input, targetId: 'b' })[0].runId, 'b');
  for (const status of ['paused', 'cancelled', 'failed']) {
    const resume = data('继续', { runs: [{ ...homework, status }] });
    assert.equal(validateActions([{ type: 'RESUME', runId: 'a' }], resume)[0].type, 'RESUME');
    assert.throws(() => validateActions([{ type: 'PAUSE', runId: 'a' }], resume));
  }
});

void test('modification, follow-up, progress and chat have separate contracts', () => {
  const input = data('改成下周', { runs: [homework, { ...training, status: 'succeeded', questions: [] }] });
  const modify = { type: 'MODIFY', runId: 'a', content: input.text };
  const follow = { type: 'FOLLOW_UP', runId: 'b', content: input.text, jobs: [slots] };
  for (const action of [modify, follow, { type: 'QUERY', runId: 'b' }, { type: 'CHAT', text: '你好！' }]) {
    assert.deepEqual(structuredClone(validateActions([action], input)), [action]);
  }
  for (const invalid of [
    { ...modify, content: '明天' }, { ...modify, tool: 'tasks_list' }, { ...follow, runId: 'a' },
    { type: 'CANCEL', runId: 'b' }, { type: 'PAUSE', runId: 'x' }, { type: 'CHAT', text: '已经提交' },
    { type: 'RESUME', runId: 'a' }, { type: 'SUPPLEMENT', runId: 'a', questionId: 'q-b', content: input.text },
  ]) assert.throws(() => validateActions([invalid], input));
});

void test('reject unknown roles and authority fields, malformed jobs and invalid dependency graphs', () => {
  for (const jobs of [
    null, [], Array.from({ length: 7 }, (_, i) => ({ ...facts, id: 'x' + i })),
    [{ ...facts, role: 'butler' }], [{ ...facts, tools: ['calendar_query'] }], [{ ...facts, id: '' }],
    [{ ...facts, goal: '查'.repeat(1001) }], [{ ...facts, dependsOn: null }], [facts, facts], [facts, plan],
    [{ ...facts, dependsOn: ['facts'] }, slots], [{ ...plan, dependsOn: ['facts', 'facts'] }, facts, slots],
    [plan, { ...facts, dependsOn: ['plan'] }, slots],
  ]) assert.throws(() => validateJobs(jobs));
});

void test('malformed or mixed model batches fail closed, including extra side effects after a valid action', async () => {
  const input = data('作业三小时，安排时间');
  for (const result of [
    response([]), response([request, request]), response([request, { type: 'CHAT', text: '正在做' }]),
    response([request, { ...request, goal: '另一个目标', jobs: [{ ...facts, permissions: ['write'] }] }]),
    response([request, { type: 'SUPPLEMENT', runId: 'a', questionId: 'old', content: '三小时' }]),
    response([supplement('a', '作业三小时'), { type: 'QUERY', runId: 'a' }]),
    response(Array.from({ length: 5 }, (_, i) => ({ ...request, goal: '不同任务' + i }))),
    { ...response([request]), calls: [{ name: 'calendar_propose' }] },
    { content: JSON.stringify({ actions: [request], execute: true }), calls: [] },
    { content: '说明 ' + response([request]).content, calls: [] },
  ]) {
    const actions = await send(input, async () => result);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].type, 'CLARIFY');
  }
});

void test('aborting before or during a model request prevents dispatch even on a late success', async () => {
  const controller = new AbortController();
  const input = data(request.goal);
  await assert.rejects(routeButler(input, async () => {
    controller.abort();
    return response([request]);
  }, controller.signal), { name: 'AbortError' });
  await assert.rejects(routeButler(input, noRequest, controller.signal), { name: 'AbortError' });
});

void test('unrelated or negated turns cannot silently insert task controls or duplicate one reply', async () => {
  const cancelA = { type: 'CANCEL', runId: 'a' };
  for (const text of ['今天几号', '不要取消作业', '作业取消了吗？']) {
    const actions = await send(data(text), async () => response([cancelA]));
    assert.equal(actions[0].type, 'CLARIFY');
  }
  const both = [cancelA, { type: 'CANCEL', runId: 'b' }];
  assert.equal((await send(data('取消作业'), async () => response(both)))[0].type, 'CLARIFY');
  assert.deepEqual(structuredClone(await send(data('作业和训练都取消'), async () => response(both))), both);
  assert.throws(() => validateActions([supplement('a', '三小时'), supplement('b', '三小时')], data('作业三小时')));
});

void test('redacted sensitive questions stay in replyCandidates and never leak sensitive text or internal fields', async () => {
  const healthRun = (text = '待用户补充信息', extra = { redacted: true }) => ({
    runId: 'h', goal: '制定力量训练', revision: 2, status: 'waiting',
    jobs: [{ id: 'job', role: 'health', status: 'waiting' }],
    questions: [{ jobId: 'job', questionId: 'q-h', text, ...extra }],
  });

  // Explicit redacted: true + non-sensitive duration question -> must clarify, never misroute or call model.
  const durationInput = data('两个小时', { runs: [healthRun(), homework], focusedRunId: 'h' });
  const durationClarify = await send(durationInput, noRequest);
  assert.equal(durationClarify[0].type, 'CLARIFY');
  assert.match(durationClarify[0].text, /制定力量训练.*待用户补充信息/);
  assert.match(durationClarify[0].text, /排作业时间.*作业需要几个小时/);
  assert.throws(() => validateActions([supplement('a', '两个小时')], durationInput));
  assert.throws(() => validateActions([supplement('h', '两个小时')], durationInput));

  // Redacted + non-sensitive frequency question with bare frequency reply -> must clarify too.
  const freqInput = data('每周两次', { runs: [healthRun(), training], focusedRunId: 'b' });
  assert.equal((await send(freqInput, noRequest))[0].type, 'CLARIFY');
  assert.throws(() => validateActions([supplement('b', '每周两次')], freqInput));

  // Placeholder text without explicit redacted flag still triggers clarification.
  const placeholderInput = data('两个小时', { runs: [healthRun('待用户补充信息', {}), homework], focusedRunId: 'h' });
  assert.equal((await send(placeholderInput, noRequest))[0].type, 'CLARIFY');
  assert.throws(() => validateActions([supplement('a', '两个小时')], placeholderInput));

  // Redacted + non-matching non-sensitive question must clarify rather than blindly auto-narrowing onto redacted run.
  const nonMatchingInput = data('两个小时', { runs: [healthRun(), training], focusedRunId: 'b' });
  assert.equal((await send(nonMatchingInput, noRequest))[0].type, 'CLARIFY');

  // Defense in depth: even if a caller forgets to scrub text on a redacted question, CLARIFY and model payload never leak it.
  const unscrubbed = healthRun('敏感健康隐私问题', { redacted: true });
  const leakCheckClarify = await send(data('两个小时', { runs: [unscrubbed, homework], focusedRunId: 'h' }), noRequest);
  assert.equal(leakCheckClarify[0].type, 'CLARIFY');
  assert.doesNotMatch(leakCheckClarify[0].text, /敏感健康隐私问题/);

  // Explicit targetId or sole waiting redacted run routes cleanly and projects out internal fields before calling model.
  for (const input of [
    data('两个小时', { runs: [unscrubbed, homework], targetId: 'h' }),
    data('两个小时', { runs: [unscrubbed] }),
  ]) {
    let seenPayload;
    const expected = [supplement('h', '两个小时')];
    const routed = await send(input, async messages => {
      seenPayload = messages[1].content;
      return response(expected);
    });
    assert.deepEqual(structuredClone(routed), expected);
    assert.doesNotMatch(seenPayload, /敏感健康隐私问题/);
    assert.doesNotMatch(seenPayload, /"redacted"/);
    const parsed = JSON.parse(seenPayload);
    const targetRun = parsed.runs.find(r => r.runId === 'h');
    assert.deepEqual(targetRun.questions, [{ questionId: 'q-h', text: '待用户补充信息' }]);
  }
});

void test('punctuated short PAUSE replies route cleanly without false positives on longer sentences', async () => {
  const pauseA = { type: 'PAUSE', runId: 'a' };
  for (const text of ['停', '停吧', '停！', '停。', '停吧。', '停吧！', '停!', '停.', ' 停！ ']) {
    const input = data(text, { focusedRunId: 'a' });
    const actions = await send(input, async () => response([pauseA]));
    assert.deepEqual(structuredClone(actions), [pauseA], `expected PAUSE for ${JSON.stringify(text)}`);
  }
  for (const text of ['停了吗？', '停吗？', '不要停！', '停电了！', '停！今天天气怎么样', '停吧，另外帮我查日程']) {
    const input = data(text, { focusedRunId: 'a' });
    const actions = await send(input, async () => response([pauseA]));
    assert.equal(actions[0].type, 'CLARIFY', `expected CLARIFY for ${JSON.stringify(text)}`);
  }
});

const { askButler } = load(path.join(__dirname, '../modules/assistant/butler/handoff.ts'));
const denied = {
  goal: request.goal, job: plan, tool: 'knowledge_search', eligible: ['knowledge', 'tasks'],
  candidates: [facts, slots, plan],
};
const missing = {
  goal: request.goal, job: plan, question: '作业截止日期是哪天？', eligible: ['knowledge'], candidates: [],
};
const answer = choice => ({ content: JSON.stringify(choice), calls: [] });
const transfer = (input, model) => askButler(input, model, new AbortController().signal);

void test('denied calls return to the butler with filtered candidates and no arguments or results', async () => {
  const input = {
    ...denied, arguments: '不可见', job: { ...plan, result: '不可见' },
    candidates: [{ ...facts, updates: ['不可见'] }, slots, plan],
  };
  const result = await transfer(input, async (messages, tools) => {
    assert.equal(tools.length, 0);
    assert.match(messages[0].content, /汐刻管家/);
    assert.doesNotMatch(messages[1].content, /不可见/);
    const payload = JSON.parse(messages[1].content);
    assert.equal(payload.type, 'PERMISSION_DENIED');
    assert.equal(payload.tool, 'knowledge_search');
    assert.deepEqual(payload.eligible, ['knowledge']);
    assert.deepEqual(payload.candidates, [{ id: facts.id, role: facts.role, goal: facts.goal }]);
    return answer({ reuseId: facts.id });
  });
  assert.deepEqual(structuredClone(result), { reuseId: facts.id });
  const duplicate = await transfer(input, async () => answer({ role: facts.role, goal: facts.goal }));
  assert.deepEqual(structuredClone(duplicate), { reuseId: facts.id });
});

void test('missing facts may go to another eligible specialist or be returned for user clarification', async () => {
  const choice = { role: 'knowledge', goal: '查作业提交时间' };
  const result = await transfer(missing, async messages => {
    const payload = JSON.parse(messages[1].content);
    assert.equal(payload.type, 'INFO_REQUEST');
    assert.equal(payload.question, missing.question);
    assert.equal(payload.tool, undefined);
    return answer(choice);
  });
  assert.deepEqual(structuredClone(result), choice);
  assert.equal(await transfer(missing, async () => answer({ defer: true })), null);
});

void test('handoff rejects unavailable tools, unauthorized or invented routes, and attempts at extra operations', async () => {
  const query = { role: 'knowledge', goal: '查作业要求' };
  for (const input of [
    { ...denied, tool: 'not_registered' }, { ...denied, eligible: ['health'] }, { ...missing, eligible: [] },
    { ...denied, question: missing.question }, { ...missing, question: ' ' }, { ...missing, question: undefined },
  ]) assert.equal(await transfer(input, noRequest), null);
  for (const result of [
    answer({ reuseId: 'missing' }), answer({ reuseId: slots.id }), answer({ reuseId: plan.id }),
    answer({ reuseId: facts.id, ...query }), answer({ ...query, role: 'tasks' }), answer({ ...query, role: 'butler' }),
    answer({ ...query, arguments: {} }), answer({ ...query, goal: '立即写入日程' }), answer({ ...query, goal: ' ' }),
    answer({ ...query, goal: '查'.repeat(501) }), { ...answer(query), calls: [{ name: 'knowledge_search' }] },
    { content: 'bad json', calls: [] },
  ]) assert.equal(await transfer(denied, async () => result), null);

  const controller = new AbortController();
  await assert.rejects(askButler(missing, async () => {
    controller.abort();
    return answer(query);
  }, controller.signal), { name: 'AbortError' });
});

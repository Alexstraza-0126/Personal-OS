const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { createButler } = load(path.resolve(__dirname, '../modules/assistant/butler/coordinator.ts'));

const job = (role, goal, ...dependsOn) => ({ id: role, role, goal, dependsOn });
const reply = data => ({ content: JSON.stringify(data), calls: [] });
const call = (name, args) => ({ content: '', calls: [{ name, id: 'call', arguments: JSON.stringify(args) }] });
const date = '2030-01-02';

// Real router, scheduler, specialist loops and access checks. Only the provider and local data sources are fixtures.
async function scenario(jobs, responses, ports = {}, onResult = () => {}) {
  const requests = [], events = [], messages = [];
  let run;
  const session = createButler({
    current: () => true,
    message: message => messages.push(message),
    change: views => { run = views[0]; },
    event(header) {
      events.push(header);
      if (header.type === 'TASK_RESULT') onResult(header.jobId);
    },
    ports: () => ({
      ...ports,
      async model(history, tools, signal, revision) {
        const input = JSON.parse(history.find(item => item.role === 'user').content);
        const index = requests.length;
        requests.push({ input, history: structuredClone(history), tools: tools.map(item => item.name), revision });
        if (!index) return reply({ actions: [{ type: 'NEW', goal: input.text, jobs }] });
        return responses[index - 1];
      },
    }),
  });
  try {
    await session.send('根据记录核对学习任务');
    // All fixture I/O is already resolved. Flush promise continuations from background jobs.
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(run, JSON.stringify(messages));
    return { requests, events, run };
  } finally {
    session.dispose();
  }
}

void test('only the butler delegates a denied call, and the original job resumes without elevated rights', async () => {
  const reads = [];
  const { run, events, requests } = await scenario([job('tasks', '结合完成情况核对任务')], [
    call('review_day', { date, extra: 'private-denied-arguments' }),
    reply({ role: 'review', goal: '查询当日执行汇总' }),
    call('review_day', { date }), reply({ answer: '标记完成两项。' }), reply({ answer: '有两项标记完成。' }),
  ], {
    async readReview(day) {
      reads.push(day);
      return { scheduledBlocks: 3, completedBlocks: 2, planSource: 'snapshot', missingExecutionData: 0, focusSeconds: 60 };
    },
  });
  assert.equal(run.status, 'succeeded');
  assert.equal(events.filter(header => header.type === 'PERMISSION_DENIED').length, 1);
  assert.deepEqual(reads, [date]);
  assert.deepEqual(requests[2].input.eligible, ['review']);
  assert.doesNotMatch(JSON.stringify(requests), /private-denied-arguments/);
  assert.ok(requests[3].tools.includes('review_day'));
  assert.ok(!requests.at(-1).tools.includes('review_day'));
  assert.deepEqual(requests.at(-1).input.dependencies, [{ role: 'review', text: '标记完成两项。' }]);
});

for (const revoked of [false, true]) {
  void test(revoked ? 'revoked citations block dependent uploads' : 'only revalidated citation text reaches the consumer after a revision change', async () => {
    let revision = 'original';
    const title = '课程要求.pdf';
    const evidence = {
      title, text: 'private-original-excerpt',
      source: { documentId: 'private-id', pageNumber: 1, contentFingerprint: 'private-fingerprint', locator: { startOffset: 0, endOffset: 12 } },
    };
    const knowledge = {
      async knowledgeTool(request) {
        return request.name === 'knowledge_catalog'
          ? { accessRevision: revision, data: { total: 1, searchable: 1 }, evidence: [] }
          : { accessRevision: revision, data: { count: 1 }, evidence: [evidence] };
      },
      async createCitation() { return { citationId: 'local-citation' }; },
      async checkKnowledgeContext({ sources, citationIds }) {
        return {
          accessRevision: revision, sourceTitles: sources.map(() => title),
          validCitations: revoked ? [] : citationIds.map(citationId => ({ citationId, text: '现在可用的原文' })),
        };
      },
    };
    const { run, requests } = await scenario([job('knowledge', '核实课程要求'), job('tasks', '归纳要求', 'knowledge')], [
      call('knowledge_search', { queries: ['课程要求'] }), reply({ answer: 'private-old-answer[E1]', citations: ['E1'] }),
      reply({ answer: '已根据原文归纳。' }),
    ], { knowledge }, id => { if (id === 'knowledge') revision = 'current'; });
    assert.equal(run.jobs[0].status, 'succeeded');
    const consumers = requests.filter(request => request.input.goal === '归纳要求');
    if (revoked) {
      assert.equal(run.status, 'failed');
      assert.equal(consumers.length, 0);
    } else {
      assert.equal(run.status, 'succeeded');
      assert.equal(consumers[0].revision, 'current');
      assert.deepEqual(consumers[0].input.dependencies, [{ role: 'knowledge', text: '现在可用的原文' }]);
      assert.doesNotMatch(JSON.stringify(consumers), /private-|local-citation/);
    }
  });
}

void test('a health-derived summary retains the sharing constraint across multiple dependencies', async () => {
  let shareHealth = true;
  const { run, requests } = await scenario([
    job('health', '查训练记录'), job('review', '归纳训练情况', 'health'), job('tasks', '综合评估', 'review'),
  ], [
    call('training_summary', { date }), reply({ answer: '本周训练记录为空。' }), reply({ answer: 'private-derived-summary' }),
  ], { health: () => ({ shareHealth, workouts: [], meals: [] }) }, id => { if (id === 'review') shareHealth = false; });
  assert.equal(run.jobs[1].status, 'succeeded');
  assert.equal(run.jobs[2].status, 'failed');
  assert.ok(!requests.some(request => request.input.goal === '综合评估'));
  assert.doesNotMatch(JSON.stringify(requests), /private-derived-summary/);
});

const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const sameRealmModules = new Map();
function loadSameRealm(filename) {
  if (sameRealmModules.has(filename)) return sameRealmModules.get(filename).exports;
  const loaded = { exports: {} };
  sameRealmModules.set(filename, loaded);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`, { filename })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadSameRealm(`${resolved}.ts`);
  }, loaded);
  return loaded.exports;
}
const { createButler: createSameRealmButler } = loadSameRealm(path.resolve(__dirname, '../modules/assistant/butler/coordinator.ts'));

const planningNow = '2030-01-01T02:00:00.000Z';
const planningSchedule = {
  category: 'schedule_preference',
  key: 'preferred_planning_window',
  value: { startTime: '19:00', endTime: '21:00', timeZone: 'Asia/Shanghai' },
  source: 'user_confirmed',
};

function makeMemoryContext({ enabled = true, generation = 'generation_1', revision = 5, preferenceId = 'memory_0', includeSchedule = true } = {}) {
  return {
    intent: 'schedule_planning',
    status: enabled ? 'ready' : 'disabled',
    preferences: enabled && includeSchedule ? [{ ...planningSchedule, id: preferenceId }] : [],
    basis: { generation, revision, enabled, capturedAt: planningNow },
  };
}

function createPlanningButler(t, getPorts, factory = createButler) {
  const views = [], messages = [];
  const session = factory({
    current: () => true,
    message: message => messages.push(message),
    change: next => { views.splice(0, views.length, ...next); },
    ports: () => ({
      now: () => planningNow,
      ...getPorts(),
      async model(history) {
        const input = JSON.parse(history.find(item => item.role === 'user').content);
        if (Array.isArray(input.runs)) {
          return reply({ actions: [{ type: 'NEW', goal: input.text, jobs: [job('planning', input.text)] }] });
        }
        return call('calendar_propose', {});
      },
    }),
  });
  t.after(() => session.dispose());
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return { session, views, messages, flush };
}

void test('calendarRevision drift blocks staging, reclaims 16-run slots on cleanup, and preserves transient read retries', async t => {
  let calendarRevision = 7;
  let readError = null;
  const { session, views, messages, flush } = createPlanningButler(t, () => ({
    async readContext() {
      if (readError) throw readError;
      return {
        calendar: { source: 'desktop', capturedAt: planningNow, calendarRevision, complete: true, courses: [], events: [], annotations: [] },
      };
    },
  }));
  const goal = '帮我安排明天复习60分钟，09:00-12:00';
  for (let i = 0; i < 16; i++) {
    await session.send(goal);
    await flush();
  }
  assert.equal(views.length, 16);
  assert.equal(views.filter(run => run.hasProposal).length, 16);
  assert.equal(await session.clearInvalidProposals(views[0].runId), 0);

  calendarRevision = 8;
  const targetId = views[0].runId;
  assert.equal(await session.offerProposal(targetId, async () => assert.fail('stale calendar proposal must not stage')), false);
  await session.send(goal);
  await flush();
  assert.equal(views.length, 16);
  assert.equal(views.filter(run => run.hasProposal).length, 16);
  assert.match(messages.at(-1).text, /任务已满.*清理失效草案/);

  readError = new Error('sqlite busy');
  await assert.rejects(session.clearInvalidProposals(targetId), /sqlite busy/);
  await assert.rejects(session.offerProposal(targetId, async () => assert.fail('transient error must not stage')), /sqlite busy/);
  assert.equal(views.filter(run => run.hasProposal).length, 16);

  readError = null;
  assert.equal(await session.clearInvalidProposals(targetId), 1);
  assert.equal(await session.clearInvalidProposals(targetId), 0);
  assert.equal(views.filter(run => run.hasProposal).length, 15);

  await session.send(goal);
  await flush();
  assert.equal(views.length, 16);
  assert.ok(!views.some(run => run.runId === targetId));
  assert.equal(views[0].status, 'succeeded');
  assert.equal(views[0].hasProposal, true);
  let stagedRevision = null;
  assert.equal(await session.offerProposal(views[0].runId, async proposal => { stagedRevision = proposal.input.expectedRevision; }), true);
  assert.equal(stagedRevision, 8);
  assert.equal(views[0].hasProposal, false);
});

void test('task basis drift (revision, status, blocks, deletion, deadline) invalidates proposals even when calendarRevision is unchanged', async t => {
  const baseTask = () => ({
    id: 't1', title: '物理实验', source: 'manual', status: 'inbox',
    revision: 2, estimatedMinutes: 60, remainingMinutes: 60, dueAt: null,
  });
  const cases = [
    { name: 'task revision changed', mutate: state => { state.tasks[0].revision = 3; } },
    { name: 'task completed', mutate: state => { state.tasks[0].status = 'done'; } },
    { name: 'task blocked', mutate: state => { state.tasks[0].status = 'blocked'; } },
    { name: 'task zero remaining', mutate: state => { state.tasks[0].remainingMinutes = 0; } },
    { name: 'task already has calendar block', mutate: state => { state.calendarBlocks.push({ id: 'b1', taskId: 't1' }); } },
    { name: 'task deleted', mutate: state => { state.tasks = []; } },
    { name: 'task dueAt moved earlier than slot', mutate: state => { state.tasks[0].dueAt = '2030-01-02T09:30:00+08:00'; } },
  ];
  for (const item of cases) {
    const state = { tasks: [baseTask()], calendarBlocks: [], events: [], selectedTaskIds: ['t1'], readError: null, mismatchRevision: false };
    const { session, views, flush } = createPlanningButler(t, () => ({
      selectedTaskIds: state.selectedTaskIds,
      async readContext() {
        if (state.readError) throw state.readError;
        const meta = { source: 'desktop', capturedAt: planningNow, calendarRevision: 7, complete: true };
        return {
          calendar: { ...meta, courses: [], events: state.events, annotations: [] },
          tasks: {
            ...meta,
            calendarRevision: state.mismatchRevision ? 8 : 7,
            format: 'records',
            tasks: state.tasks,
            calendarBlocks: state.calendarBlocks,
          },
        };
      },
    }));
    await session.send('帮我安排明天复习，09:00-12:00');
    await flush();
    assert.equal(views[0].status, 'succeeded', item.name);
    assert.equal(views[0].hasProposal, true, item.name);
    const { runId } = views[0];
    // Changing UI selection alone does not invalidate a proposal whose stored task is unchanged.
    state.selectedTaskIds = [];
    assert.equal(await session.clearInvalidProposals(runId), 0, item.name);
    // Transient inconsistent snapshot rejects cleanup and preserves the proposal for retry.
    state.mismatchRevision = true;
    await assert.rejects(session.clearInvalidProposals(runId), /不一致/);
    assert.equal(views[0].hasProposal, true, item.name);
    state.mismatchRevision = false;

    item.mutate(state);
    assert.equal(await session.offerProposal(runId, async () => assert.fail(`stale task (${item.name}) must not stage`)), false, item.name);
    assert.equal(await session.clearInvalidProposals(runId), 1, item.name);
    assert.equal(views[0].hasProposal, false, item.name);
  }
});

void test('memory basis drift invalidates proposals while transient memory read errors preserve retry semantics', async t => {
  const cases = [
    { name: 'memory revision advanced', next: () => makeMemoryContext({ revision: 6 }) },
    { name: 'memory disabled', next: () => makeMemoryContext({ enabled: false }) },
    { name: 'memory preference deleted/replaced', next: () => makeMemoryContext({ preferenceId: 'memory_9' }) },
  ];
  for (const item of cases) {
    let memory = makeMemoryContext();
    let memoryError = null;
    const { session, views, flush } = createPlanningButler(t, () => ({
      async readContext() {
        return {
          calendar: { source: 'desktop', capturedAt: planningNow, calendarRevision: 7, complete: true, courses: [], events: [], annotations: [] },
        };
      },
      async readMemoryContext() {
        if (memoryError) throw memoryError;
        return memory;
      },
    }), createSameRealmButler);
    await session.send('帮我安排明天复习60分钟');
    await flush();
    assert.equal(views[0].status, 'succeeded', item.name);
    assert.equal(views[0].hasProposal, true, item.name);
    const { runId } = views[0];
    assert.equal(await session.clearInvalidProposals(runId), 0, item.name);

    memoryError = new Error('memory store busy');
    await assert.rejects(session.clearInvalidProposals(runId), /memory store busy/);
    assert.equal(views[0].hasProposal, true, item.name);
    memoryError = null;

    // Corrupt memory payload is treated as an unreadable transient state, not deterministic staleness.
    const savedMemory = memory;
    memory = { broken: true };
    await assert.rejects(session.clearInvalidProposals(runId));
    assert.equal(views[0].hasProposal, true, item.name);
    memory = savedMemory;
    assert.equal(await session.clearInvalidProposals(runId), 0, item.name);

    memory = item.next();
    assert.equal(await session.offerProposal(runId, async () => assert.fail(`stale memory (${item.name}) must not stage`)), false, item.name);
    assert.equal(await session.clearInvalidProposals(runId), 1, item.name);
    assert.equal(views[0].hasProposal, false, item.name);
  }

  // Valid memory-backed proposal still stages cleanly when memory has not drifted.
  const { session, views, flush } = createPlanningButler(t, () => ({
    async readContext() {
      return {
        calendar: { source: 'desktop', capturedAt: planningNow, calendarRevision: 7, complete: true, courses: [], events: [], annotations: [] },
      };
    },
    async readMemoryContext() { return makeMemoryContext(); },
  }), createSameRealmButler);
  await session.send('帮我安排明天复习60分钟');
  await flush();
  let stagedBasis = null;
  assert.equal(await session.offerProposal(views[0].runId, async proposal => { stagedBasis = proposal.basis; }), true);
  assert.deepEqual(stagedBasis.memory, { generation: 'generation_1', revision: 5, preferenceId: 'memory_0' });
  assert.equal(views[0].hasProposal, false);
});


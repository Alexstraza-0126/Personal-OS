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

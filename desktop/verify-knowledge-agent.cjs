const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { runKnowledgeAgent } = load(path.resolve(__dirname, '../modules/assistant/agent/knowledge-agent.ts'));

function fragment(pageNumber) {
  return {
    title: '课程报告.pdf', text: '报告应包含结果分析。',
    source: {
      fileHash: 'private-hash', documentId: 'private-document', parserVersion: 'v1', pageNumber,
      contentFingerprint: 'private-fingerprint', locator: { kind: 'page', startOffset: 0, endOffset: 11, offsetUnit: 'unicode-codepoint' },
    },
  };
}
const accessRevision = 'private-revision';
const catalog = { accessRevision, data: { total: 1, searchable: 1, courses: [{ name: '物理', count: 1 }], path: '/private/never-send' }, evidence: [] };
const call = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
const search = (id, keyword = '报告') => call(id, 'knowledge_search', { queries: [keyword] });
const invoke = (...calls) => ({ content: '', calls });
const answer = (text, ...citations) => ({ content: JSON.stringify({ answer: text, citations }), calls: [] });

function mock(replies, retrieve = () => ({ data: { count: 1 }, evidence: [fragment(2)] })) {
  const calls = [], created = [], progress = [], turns = [], revisions = [];
  const controller = new AbortController();
  const options = {
    question: '报告要求是什么？', history: [], signal: controller.signal,
    onProgress: label => progress.push(label),
    knowledge: {
      async checkKnowledgeContext({ sources }) {
        return { accessRevision, validCitations: [], sourceTitles: sources.map(() => '课程报告.pdf') };
      },
      async knowledgeTool(request) {
        calls.push(structuredClone(request));
        if (calls.length === 1) return catalog;
        return { accessRevision, ...await Promise.resolve(retrieve(request)) };
      },
      async createCitation(source) {
        created.push(source);
        return { citationId: 'citation-' + source.pageNumber };
      },
    },
    async model(messages, tools, signal, revision) {
      revisions.push(revision);
      assert.equal(signal, controller.signal);
      assert.doesNotMatch(JSON.stringify(messages), /private-|\/private\/|fileHash|contentFingerprint|documentId|folderId/);
      turns.push(structuredClone({ messages, tools }));
      const next = replies[turns.length - 1];
      assert.ok(next, 'unexpected model call');
      return typeof next === 'function' ? next() : next;
    },
  };
  return { calls, created, progress, turns, revisions, controller, options, run: () => runKnowledgeAgent(options) };
}

void test('overview → batched catalog and search → evidence context → validated citations', async () => {
  const fixture = mock([
    invoke(call('a', 'knowledge_catalog', { course: '物理', limit: 2 }), search('b')),
    invoke(call('c', 'knowledge_read', { evidenceId: 'E1', direction: 'after', maxCharacters: 300 })),
    answer('应包含结果分析。[E1] 附上数据。[E2] 结论见报告。[E1]', 'E1', 'E2'),
  ], request => {
    if (request.name === 'knowledge_catalog') return catalog;
    if (request.name === 'knowledge_read') return { data: { count: 2 }, evidence: [fragment(2), fragment(3)] };
    return { data: { count: 1 }, evidence: [fragment(2)] };
  });
  const result = await fixture.run();
  assert.deepEqual(fixture.turns[0].tools.map(t => t.name), ['knowledge_catalog', 'knowledge_search', 'knowledge_read']);
  assert.ok(fixture.turns[0].tools.every(t => t.parameters.additionalProperties === false));
  assert.match(fixture.turns[0].messages.at(-1).content, /物理/);
  assert.deepEqual(fixture.calls[0], { name: 'knowledge_catalog', args: {} });
  assert.deepEqual(fixture.turns[1].messages.slice(-2).map(m => m.tool_call_id), ['a', 'b']);
  assert.deepEqual(fixture.calls[3], { name: 'knowledge_read', args: { direction: 'after', maxCharacters: 300 }, source: fragment(2).source });
  assert.deepEqual(JSON.parse(fixture.turns[2].messages.at(-1).content).evidence.map(item => item.id), ['E1', 'E2']);
  assert.deepEqual(structuredClone(result.citations), [2, 3].map(page => ({
    id: 'E' + (page - 1), page, citationId: 'citation-' + page, title: '课程报告.pdf',
  })));
  assert.deepEqual(fixture.created, [fragment(2).source, fragment(3).source]);
  assert.ok(fixture.progress.includes('核对引用来源'));
});

void test('catalog marks a truncated list without changing count or complete replies', async () => {
  const list = async (total, token) => (await mock([
    invoke(call('c', 'knowledge_catalog', { course: '物理', limit: 5 })), answer(token),
  ], () => ({ data: { total, searchable: total, documents: Array.from({ length: 5 }, (_, i) => ({ title: '讲义' + i })) }, evidence: [] })).run()).text;
  assert.match(await list(24, '@catalog'), /匹配到24份资料。[\s\S]*当前展示 5 份/);
  assert.doesNotMatch(await list(5, '@catalog'), /当前展示|缩小范围/);
  assert.equal(await list(24, '@count'), '匹配到24份资料。');
});

void test('a direct answer uses only the overview; no mandatory search', async () => {
  const fixture = mock([answer('资料库中有一份资料。')]);
  fixture.options.question = '这里有多少资料？';
  assert.equal((await fixture.run()).text, '资料库中有一份资料。');
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.created.length, 0);
});

void test('a single library needs no selection; empty and unparsed content have distinct guidance', async () => {
  const empty = mock([]);
  empty.options.knowledge.knowledgeTool = async () => ({ accessRevision, data: { total: 0, searchable: 0 }, evidence: [] });
  assert.match((await empty.run()).text, /添加资料/);
  assert.equal(empty.turns.length, 0);
  const unparsed = mock([invoke(search('a')), answer('后天截止。')]);
  unparsed.options.knowledge.knowledgeTool = async request => ({
    accessRevision, data: request.name === 'knowledge_catalog' ? { total: 2, searchable: 0 } : { count: 0 }, evidence: [],
  });
  assert.match((await unparsed.run()).text, /先解析资料/);
});

void test('invalid search is not a zero-hit search and corrected parameters can recover', async () => {
  const invalid = invoke(search('bad', 'C 语言'));
  const failed = mock([invalid, answer('无结果')]);
  assert.match((await failed.run()).text, /参数无效，未完成正文检索/);
  assert.equal(failed.calls.length, 1);
  const empty = mock([invalid, invoke(search('ok')), answer('无结果')], () => ({ data: { count: 0 }, evidence: [] }));
  assert.match((await empty.run()).text, /没有找到匹配的原文/);
  const recovered = mock([invalid, invoke(search('ok')), answer('分析。[E1]', 'E1')]);
  assert.equal((await recovered.run()).citations.length, 1);
});

void test('invalid names, extra fields, invented anchors and parameters never reach the bridge', async () => {
  const fixture = mock([
    invoke(call('a', 'unknown', {}), call('b', 'knowledge_catalog', { path: '/forbidden' }),
      call('c', 'knowledge_read', { evidenceId: 'E7' }), call('d', 'knowledge_search', { queries: ['甲'] })),
    invoke(call('e', 'knowledge_search', { queries: ['提交'], topK: 9 }), search('f')),
    answer('应包含结果分析。[E1]', 'E1'),
  ]);
  await fixture.run();
  assert.deepEqual(fixture.calls.map(item => item.name), ['knowledge_catalog', 'knowledge_search']);
  assert.ok(fixture.turns[1].messages.slice(-4).every(m => JSON.parse(m.content).error));
});

void test('invalid or stale evidence cannot create a partial set of citations', async () => {
  for (const invalid of [
    answer('错误。[E1][E8]', 'E1', 'E8'), answer('未标注。', 'E1'), answer('[E1]'),
    answer('[E1]', 'E1', 'E1'), answer('[E1,E2]'), answer('[E01]', 'E01'),
  ]) {
    const fixture = mock([invoke(search('a')), invalid]);
    await assert.rejects(fixture.run(), /引用/);
    assert.equal(fixture.created.length, 0);
  }
  const stale = mock([invoke(search('s')), answer('结果分析。[E1]', 'E1')]);
  stale.options.knowledge.createCitation = async () => { throw new Error('/private/path'); };
  await assert.rejects(stale.run(), /引用来源已变化/);
});

void test('empty or failed reads do not pass through unsupported answers or native paths', async () => {
  for (const retrieve of [() => ({ data: { count: 0 }, evidence: [] }), () => { throw new Error('/private/path'); }]) {
    const fixture = mock([invoke(search('a')), answer('报告明天截止。')], retrieve);
    const result = await fixture.run();
    assert.match(result.text, /没有找到|未能核对/);
    assert.doesNotMatch(result.text, /明天|private/);
    assert.equal(fixture.created.length, 0);
  }
});

void test('identical calls are deduplicated, rounds and tool calls are bounded', async () => {
  const fixture = mock([1, 2, 3, 4].map(i => invoke(search('a' + i, '  报告  '))).concat(answer('结果分析。[E1]', 'E1')));
  await fixture.run();
  assert.equal(fixture.calls.length, 2);
  assert.equal(fixture.turns.length, 5);
  assert.equal(fixture.turns[4].tools.length, 0);
  assert.deepEqual(fixture.revisions, Array(5).fill(accessRevision));
  const batch = i => invoke(...[0, 1, 2, 3].map(j => search(String(i + j), '关键词' + (i + j))));
  const many = mock([batch(1), batch(5), answer('报告。[E1]', 'E1')]);
  await many.run();
  assert.equal(many.calls.length, 9);
  assert.equal(many.turns.at(-1).tools.length, 0);
});

void test('the evidence cap stops extra reads and already issued calls retain matching replies', async () => {
  let page = 0;
  const fixture = mock([
    invoke(...[1, 2, 3, 4].map(i => search('c' + i, '试题' + i))),
    answer('参见报告。[E24]', 'E24'),
  ], () => ({ data: { count: 8 }, evidence: Array.from({ length: 8 }, () => fragment(++page)) }));
  const result = await fixture.run();
  assert.equal(fixture.calls.length, 4);
  assert.equal(fixture.turns[1].tools.length, 0);
  const last = fixture.turns[1].messages.find(m => m.tool_call_id === 'c4');
  assert.match(JSON.parse(last.content).error, /上限/);
  assert.equal(result.citations[0].page, 24);
});

void test('repeated call IDs in a batch fail before executing any of its requests', async () => {
  const fixture = mock([invoke(search('same'), search('same', '报告结论'))]);
  await assert.rejects(fixture.run(), /调用超出范围/);
  assert.equal(fixture.calls.length, 1);
});

void test('combined input budget keeps complete tool exchanges and omits intermediate prose', async () => {
  const bulk = i => ({ ...invoke(...[0, 1, 2, 3].map(j => search(String(i + j), '词组' + (i + j)))), content: '不发送'.repeat(10000) });
  const fixture = mock([bulk(1), bulk(5), answer('报告中的说明。[E1]', 'E1')], () => ({
    data: { count: 8 }, evidence: Array.from({ length: 8 }, (_, i) => ({ ...fragment(i + 1), text: '甲'.repeat(240) })),
  }));
  fixture.options.history = Array.from({ length: 9 }, () => ({ role: 'user', text: '乙'.repeat(2300) }));
  for (let i = 0; i < 4; i++) fixture.options.history.push(
    { role: 'user', text: String(i) + '乙'.repeat(2300) },
    { role: 'assistant', text: '丙'.repeat(2300), knowledgeRevision: accessRevision },
  );
  await fixture.run();
  const history = fixture.turns[0].messages.slice(1, -1);
  assert.equal(history.length, 6);
  assert.equal(history[0].content[0], '1');
  assert.ok(history.every(message => message.content.length === 1500));
  let cost = 0;
  for (const turn of fixture.turns) {
    const json = JSON.stringify(turn);
    cost += json.length;
    assert.ok(json.length <= 32000);
    assert.doesNotMatch(json, /不发送/);
    assert.deepEqual(turn.messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []),
      turn.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id));
  }
  assert.ok(cost <= 96000);
  assert.equal(fixture.turns.at(-1).tools.length, 0);
});

void test('cancellation prevents new work before startup, during model calls and during desktop reads', async () => {
  const early = mock([]);
  early.controller.abort();
  await assert.rejects(early.run(), { name: 'AbortError' });
  assert.equal(early.calls.length, 0);
  const hang = () => new Promise(() => {});
  for (const atModel of [true, false]) {
    const fixture = mock([atModel ? hang : invoke(search('s'), search('t', '第二次'))], hang);
    const pending = fixture.run();
    await new Promise(resolve => setImmediate(resolve));
    fixture.controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(fixture.calls.length, atModel ? 1 : 2);
    assert.equal(fixture.created.length, 0);
  }
});

void test('no search or catalog alone cannot substantiate an invented assignment deadline', async () => {
  for (const prefix of [[], [invoke(call('a', 'knowledge_catalog', { course: '物理' }))]]) {
    const fixture = mock([...prefix, answer('作业周五晚上九点截止。')], () => catalog);
    fixture.options.question = '物理作业什么时候截止？';
    const result = await fixture.run();
    assert.doesNotMatch(result.text, /周五|九点/);
    assert.match(result.text, /AI 生成.*未查到出处/);
    assert.match(fixture.turns[0].messages[0].content, /AI 生成.*未查到出处/);
    assert.equal(result.citations.length, 0);
    assert.equal(fixture.created.length, 0);
    assert.ok(fixture.calls.every(item => item.name === 'knowledge_catalog'));
  }
});

void test('overview counts are computed locally and never include extra model claims', async () => {
  const fixture = mock([answer('共有九份资料，作业明天截止。')]);
  fixture.options.question = '这里有多少资料？';
  assert.equal((await fixture.run()).text, '资料库中有一份资料。');
  assert.equal(fixture.calls.length, 1);
});

const unavailable = '上次回答已省略，需要时请按当前资料重新核对。';

void test('history keeps user questions, omits stale or unversioned catalog answers and keeps revisions local', async () => {
  const fixture = mock([invoke(search('a')), answer('包含结果分析。[E1]', 'E1')]);
  fixture.options.history = [
    { role: 'user', text: '旧提问' }, { role: 'assistant', text: '停用目录的原文', knowledgeRevision: 'old' },
    { role: 'user', text: '未标记提问' }, { role: 'assistant', text: '旧版回答' },
    { role: 'user', text: '本次提问' }, { role: 'assistant', text: '当前目录内容', knowledgeRevision: accessRevision },
  ];
  const result = await fixture.run();
  assert.deepEqual(fixture.turns[0].messages.slice(1, -1).map(m => m.content),
    ['旧提问', unavailable, '未标记提问', unavailable, '本次提问', '当前目录内容']);
  for (const turn of fixture.turns) {
    assert.doesNotMatch(JSON.stringify(turn.messages), /停用目录的原文|旧版回答|private-revision/);
  }
  assert.deepEqual(fixture.revisions, [accessRevision, accessRevision]);
  assert.equal(result.knowledgeRevision, accessRevision);
});

void test('missing and changed revisions stop a turn before sending unverified data', async () => {
  const missing = mock([answer('无依据')]);
  missing.options.knowledge.knowledgeTool = async () => ({ ...catalog, accessRevision: undefined });
  await assert.rejects(missing.run(), /资料库已变化/);
  assert.equal(missing.turns.length, 0);
  const stale = mock([invoke(search('a')), answer('不应收到这次请求')], () => ({
    accessRevision: 'other', data: { count: 1 }, evidence: [fragment(2)],
  }));
  await assert.rejects(stale.run(), /资料库已变化/);
  assert.equal(stale.turns.length, 1);
});

void test('catalog replies use local course and title data without treating it as body evidence', async () => {
  const overview = mock([answer('@catalog')]);
  overview.options.question = '资料库里有哪些课程？';
  assert.match((await overview.run()).text, /物理（1 份）/);
  const listing = () => ({ data: { total: 1, searchable: 1, documents: [{ title: '课程报告.pdf' }] }, evidence: [] });
  for (const [selector, expected] of [['@catalog', /课程报告\.pdf/], ['@count', /^匹配到一份资料。$/]]) {
    const fixture = mock([invoke(call('c', 'knowledge_catalog', { course: '物理' })), answer(selector)], listing);
    fixture.options.question = '列一下物理资料。';
    assert.match((await fixture.run()).text, expected);
    assert.equal(fixture.created.length, 0);
  }
});

const verified = text => '上轮引用中仍可核对的原文摘录。\n' + text;

for (const sameRevision of [false, true]) {
  const change = sameRevision ? 'unreported file change' : 'folder disablement';
  void test(`a valid B citation cannot replay uncited A after ${change}`, async () => {
    const marker = 'SYNTHETIC_A_913';
    const excerpt = '交报告';
    const original = marker + '，交报告。[E2]';
    const evidence = [marker, excerpt].map((text, index) => {
      const item = fragment(index + 1);
      item.title = index ? 'B.pdf' : 'A.pdf';
      item.text = text;
      item.source.fileHash += index;
      item.source.documentId += index;
      item.source.contentFingerprint += index;
      item.source.locator.endOffset = text.length;
      return item;
    });
    const first = mock([invoke(search('both')), answer(original, 'E2')], () => ({ data: { count: 2 }, evidence }));
    first.options.knowledge.checkKnowledgeContext = async ({ sources }) => ({
      accessRevision, validCitations: [], sourceTitles: sources.map(source => evidence[source.pageNumber - 1].title),
    });
    const reply = await first.run();
    const shown = JSON.parse(first.turns[1].messages.at(-1).content).evidence;
    assert.deepEqual(shown.map(item => [item.id, item.text]), [['E1', marker], ['E2', excerpt]]);
    assert.doesNotMatch(JSON.stringify(first.turns[0]), /SYNTHETIC_A_913/);
    assert.equal(reply.text, original);
    assert.deepEqual(structuredClone(reply.citations), [{ id: 'E2', title: 'B.pdf', page: 2, citationId: 'citation-2' }]);

    const revision = sameRevision ? accessRevision : 'new-revision';
    const next = mock([invoke(search('more')), answer('交报告。[E1]', 'E1')]);
    next.options.knowledge.knowledgeTool = async request => request.name === 'knowledge_catalog'
      ? { ...catalog, accessRevision: revision }
      : { accessRevision: revision, data: { count: 1 }, evidence: [evidence[1]] };
    const checks = [];
    next.options.knowledge.checkKnowledgeContext = async input => {
      checks.push(structuredClone(input));
      return { accessRevision: revision, validCitations: [{ citationId: 'citation-2', title: 'B.pdf', text: excerpt }],
        sourceTitles: input.sources.map(() => 'B.pdf') };
    };
    next.options.question = '还需要交什么？';
    next.options.history = [{ role: 'user', text: first.options.question }, { role: 'assistant', ...reply }];
    await next.run();
    assert.equal(next.turns.length, 2);
    assert.deepEqual(checks.map(input => input.citationIds), [['citation-2'], ['citation-2']]);
    assert.doesNotMatch(JSON.stringify(next.turns), /SYNTHETIC_A_913|A\.pdf|citation-2/);
    for (const turn of next.turns) {
      // The system instructions contain a static [E2] example. No prior ID belongs in the conversation.
      assert.doesNotMatch(JSON.stringify(turn.messages.slice(1)), /\[E2\]/);
      assert.deepEqual(turn.messages.slice(1, 3), [
        { role: 'user', content: first.options.question },
        { role: 'assistant', content: verified(excerpt) },
      ]);
    }
    assert.equal(next.options.history[1].text, original);
  });
}

void test('rebuild all cited answers from verified excerpts, including partially available sources', async () => {
  const fixture = mock([answer('@count')]);
  const pair = (name, text, citationIds) => [
    { role: 'user', text: name }, { role: 'assistant', text, citations: citationIds.map(citationId => ({ citationId, title: '报告' })), knowledgeRevision: 'before' },
  ];
  fixture.options.history = [
    ...pair('先前问题', '有效的历史回答。[E1]', ['live']),
    ...pair('停用提问', '不再提供的答案。[E2]', ['disabled']),
    ...pair('混合提问', '两份原文交织在同一句里，不能直接转发。[E1][E2]', ['live', 'disabled']),
  ];
  const checks = [];
  fixture.options.knowledge.checkKnowledgeContext = async input => {
    checks.push(structuredClone(input));
    return { accessRevision, validCitations: [{ citationId: 'live', title: '报告', text: '当前可核对的片段。' }], sourceTitles: [] };
  };
  await fixture.run();
  const history = fixture.turns[0].messages.slice(1, -1);
  assert.deepEqual(checks, [{ citationIds: ['live', 'disabled'], sources: [] }]);
  assert.deepEqual(history.filter(m => m.role === 'user').map(m => m.content), ['先前问题', '停用提问', '混合提问']);
  const current = verified('当前可核对的片段。');
  assert.deepEqual(history.map(m => m.content), ['先前问题', current, '停用提问', unavailable, '混合提问', current]);
  assert.doesNotMatch(JSON.stringify(history), /有效的历史回答|不再提供|交织|disabled|live/);
});

void test('recheck same-version history and exclude the unavailable answer while retaining its question', async () => {
  const fixture = mock([answer('@count')]);
  fixture.options.history = [
    { role: 'user', text: '无效问题' }, { role: 'assistant', text: '索引外原文', citations: [{ citationId: 'missing', title: '原资料标题' }], knowledgeRevision: accessRevision },
    { role: 'user', text: '目录统计' }, { role: 'assistant', text: '共一份资料。', knowledgeRevision: accessRevision },
  ];
  fixture.options.knowledge.checkKnowledgeContext = async () => ({ accessRevision, validCitations: [], sourceTitles: [] });
  await fixture.run();
  assert.deepEqual(fixture.turns[0].messages.slice(1, -1).map(m => m.content),
    ['无效问题', unavailable, '目录统计', '共一份资料。']);
  assert.doesNotMatch(JSON.stringify(fixture.turns[0].messages), /索引外原文|missing|原资料标题/);
});

void test('rebuild a multi-step turn from live excerpts and refreshed catalog without replaying old tool arguments', async () => {
  const stale = { ...fragment(1), title: '旧标题', text: '停用的资料' };
  const current = { ...fragment(2), title: '文件标题', text: '仍启用的内容' };
  const after = 'private-revision-2';
  let revision = accessRevision;
  const fixture = mock([
    invoke(search('a')),
    () => { revision = after; return invoke(call('b', 'knowledge_catalog', { keyword: '工具参数复述旧标题' })); },
    invoke(search('c', '新关键词')),
    answer('可引用。[E2][E3]', 'E2', 'E3'),
  ], request => {
    if (request.name === 'knowledge_catalog') return { accessRevision: after, data: { total: 1, searchable: 1, courses: [{ name: '新课程', count: 1 }] }, evidence: [] };
    if (revision === after) return { accessRevision: after, data: { count: 1 }, evidence: [fragment(3)] };
    return { data: { count: 2 }, evidence: [stale, current] };
  });
  fixture.options.knowledge.checkKnowledgeContext = async ({ sources }) => ({
    accessRevision: revision, validCitations: [],
    sourceTitles: sources.map(s => {
      if (s.pageNumber === 1) return revision === after ? null : '旧标题';
      if (s.pageNumber === 2) return revision === after ? '新标题' : '文件标题';
      return '课程报告.pdf';
    }),
  });
  const reply = await fixture.run();
  assert.match(JSON.stringify(fixture.turns[1].messages), /停用的资料/);
  for (const turn of fixture.turns.slice(2)) {
    const sent = JSON.stringify(turn.messages);
    assert.doesNotMatch(sent, /停用的资料|旧标题|文件标题|物理|工具参数复述/);
    assert.match(sent, /仍启用的内容/);
    assert.match(sent, /新课程/);
  }
  assert.deepEqual(fixture.revisions, [accessRevision, accessRevision, after, after]);
  assert.deepEqual(structuredClone(reply.citations.map(c => c.id)), ['E2', 'E3']);
  assert.equal(reply.knowledgeRevision, after);
});

void test('if all folders are disabled, stop locally without sending the earlier excerpt', async () => {
  const fixture = mock([invoke(search('a')), answer('不应发出')], request => request.name === 'knowledge_catalog'
    ? { accessRevision: 'empty', data: { total: 0, searchable: 0 }, evidence: [] }
    : { data: { count: 1 }, evidence: [fragment(2)] });
  fixture.options.knowledge.checkKnowledgeContext = async ({ sources }) => ({
    accessRevision: sources.length ? 'empty' : accessRevision, validCitations: [], sourceTitles: sources.map(() => null),
  });
  const reply = await fixture.run();
  assert.equal(fixture.turns.length, 1);
  assert.match(reply.text, /没有可用资料/);
  assert.equal(fixture.created.length, 0);
});

void test('a change in the gap before dispatch rebuilds once, and provider errors are never replayed', async () => {
  const { KnowledgeContextChangedError } = load(path.resolve(__dirname, '../shared/ai-provider/chat-transport.ts'));
  let revision = accessRevision;
  const fixture = mock([invoke(search('a')), () => {
    revision = 'refreshed';
    throw new KnowledgeContextChangedError();
  }, answer('@count')], request => request.name === 'knowledge_catalog'
    ? { accessRevision: revision, data: { total: 2, searchable: 1 }, evidence: [] }
    : { data: { count: 1 }, evidence: [fragment(2)] });
  fixture.options.knowledge.checkKnowledgeContext = async ({ sources }) => ({
    accessRevision: revision, validCitations: [], sourceTitles: sources.map(() => revision === accessRevision ? '课程报告.pdf' : null),
  });
  const result = await fixture.run();
  assert.equal(result.text, '资料库中有2份资料。');
  assert.deepEqual(fixture.revisions, [accessRevision, accessRevision, 'refreshed']);
  assert.match(JSON.stringify(fixture.turns[1]), /报告应包含结果分析/);
  assert.doesNotMatch(JSON.stringify(fixture.turns[2]), /报告应包含结果分析|物理|课程报告.pdf/);
  const fail = mock([() => { throw Error('资料库已变化，请重新提问。'); }]);
  await assert.rejects(fail.run(), /资料库已变化/);
  assert.equal(fail.turns.length, 1);
  const blocked = mock(Array(3).fill(() => { throw new KnowledgeContextChangedError(); }));
  await assert.rejects(blocked.run(), /资料库已变化/);
  assert.equal(blocked.turns.length, 3);
});

void test('an unavailable check or cancellation during validation cannot dispatch a request', async () => {
  const unavailable = mock([answer('不能发送')]);
  unavailable.options.knowledge.checkKnowledgeContext = async () => { throw Error('本机读取失败'); };
  await assert.rejects(unavailable.run(), /本机读取失败/);
  assert.equal(unavailable.turns.length, 0);
  const cancelled = mock([answer('不能发送')]);
  cancelled.options.knowledge.checkKnowledgeContext = () => new Promise(() => {});
  const pending = cancelled.run();
  await new Promise(resolve => setImmediate(resolve));
  cancelled.controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(cancelled.turns.length, 0);
});

void test('two unrelated folders can be disabled between validation and refresh without dropping an active excerpt', async () => {
  let checks = 0;
  const fixture = mock([invoke(search('a')), answer('原文要求结果分析。[E1]', 'E1')], request => request.name === 'knowledge_catalog'
    ? { accessRevision: 'latest', data: { total: 1, searchable: 1 }, evidence: [] }
    : { data: { count: 1 }, evidence: [fragment(2)] });
  fixture.options.knowledge.checkKnowledgeContext = async ({ sources }) => ({
    accessRevision: [accessRevision, 'middle', 'latest'][checks++],
    validCitations: [], sourceTitles: sources.map(() => '课程报告.pdf'),
  });
  const reply = await fixture.run();
  assert.equal(checks, 3);
  assert.deepEqual(fixture.revisions, [accessRevision, 'latest']);
  assert.equal(reply.citations[0].id, 'E1');
  assert.match(JSON.stringify(fixture.turns[1]), /报告应包含结果分析/);
});

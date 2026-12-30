const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const config = { endpoint: 'https://api.deepseek.com', apiKey: 'fixture-key', model: 'fixture' };
const messages = [{ role: 'system', content: '只输出业务 JSON' }, { role: 'user', content: '课件讲了什么' }];
const tools = [{ name: 'search', description: '检索', parameters: { type: 'object', properties: {} } }];
const command = { id: 'call_1', type: 'function', function: { name: 'search', arguments: '{"query":"测试"}' } };
const answer = JSON.stringify({ answer: '资料摘要 [E1]', citations: ['E1'] });
const result = (content, tool_calls, finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content, tool_calls } }] });
const withResults = ({ calls, content }) => [
  ...messages, { role: 'assistant', content, tool_calls: calls },
  ...calls.map(call => ({ role: 'tool', tool_call_id: call.id, content: '{"evidence":["E1"]}' })),
];

// Connect the real TypeScript adapter and Electron handlers with an in-memory provider.
function fixture({
  web = false,
  knowledge,
  endpoint = config.endpoint,
  setTimeout: customSetTimeout = setTimeout,
  clearTimeout: customClearTimeout = clearTimeout,
} = {}) {
  const effectiveConfig = { ...config, endpoint };
  const handlers = new Map(), sent = [], pending = [], requests = [], cancelled = [];
  const fetch = async (url, options) => {
    const base = effectiveConfig.endpoint.replace(/\/+$/, '');
    assert.equal(url, base.endsWith('/chat/completions') ? base : `${base}/chat/completions`);
    assert.equal(options.headers.Authorization, 'Bearer fixture-key');
    sent.push(JSON.parse(options.body));
    assert.ok(pending.length, 'unexpected extra provider request');
    const next = pending.shift();
    const data = typeof next === 'function' ? await next(options.signal) : next;
    if (data && typeof data === 'object' && typeof data.rawText === 'string') {
      return {
        ok: data.ok ?? true,
        status: data.status ?? 200,
        text: async () => data.rawText,
        json: async () => JSON.parse(data.rawText),
      };
    }
    return { ok: true, text: async () => JSON.stringify(data), json: async () => data };
  };
  const electron = {
    net: { fetch }, app: { requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron
      : knowledge && name === './knowledge-bridge.cjs' ? { registerKnowledgeBridge: () => knowledge } : require(name),
    __dirname, process, Buffer, URL, AbortController, setTimeout: customSetTimeout, clearTimeout: customClearTimeout,
  });
  const event = { sender: {} };
  const desktop = {
    aiChat: async input => {
      requests.push(input);
      // Electron IPC clones values into the receiver's realm.
      return structuredClone(await handlers.get('qishi:ai-chat')(event, structuredClone(input)));
    },
    cancelAiChat: async id => { cancelled.push(id); await handlers.get('qishi:ai-cancel')(event, id); },
  };
  const window = web ? {} : { qishiDesktop: desktop };
  const cache = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name);
    const filename = path.resolve(__dirname, '../shared/ai-provider', name + '.ts');
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const target = {};
    cache.set(name, target);
    vm.compileFunction(
      code,
      ['require', 'exports', 'window', 'fetch', 'setTimeout', 'clearTimeout'],
      { filename },
    )(load, target, window, fetch, customSetTimeout, customClearTimeout);
    return target;
  }
  const model = mode => load('./agent-model').createAgentModel(effectiveConfig, mode);
  return {
    model,
    pending,
    sent,
    requests,
    cancelled,
    desktop,
    config: effectiveConfig,
    requestAiJson: load('./ai-json').requestAiJson,
    requestChatCompletion: load('./chat-transport').requestChatCompletion,
  };
}

for (const web of [false, true]) {
  const platform = web ? 'browser' : 'desktop';

  void test(platform + ': native calls accept null content, keep paired results and disable tools at the final step', async () => {
    const { model, pending, sent, requests } = fixture({ web });
    const invoke = model('native');
    const { signal } = new AbortController();
    const second = { ...command, id: 'call_2' };
    pending.push(result(null, [command, second], 'tool_calls'), result(answer));
    const first = await invoke(messages, tools, signal);
    assert.equal(first.content, '');
    assert.deepEqual(first.calls, [command, second].map(call => ({ id: call.id, ...call.function })));
    const final = await invoke(withResults(first), [], signal);
    assert.deepEqual(final, { content: answer, calls: [] });
    assert.deepEqual(sent[0].tools, [{ type: 'function', function: tools[0] }]);
    assert.equal(sent[0].response_format, undefined);
    assert.equal(sent[0].thinking.type, 'disabled');
    assert.equal(sent[1].tools, undefined);
    assert.deepEqual(sent[1].messages[2].tool_calls, [command, second]);
    assert.deepEqual(sent[1].messages.slice(3).map(m => [m.role, m.tool_call_id]), [['tool', 'call_1'], ['tool', 'call_2']]);
    if (!web) assert.notEqual(requests[0].requestId, requests[1].requestId);
  });

  void test(platform + ': JSON mode sends no native tools, accepts both wrapped and direct final answers', async () => {
    const { model, pending, sent } = fixture({ web });
    const invoke = model('json');
    const { signal } = new AbortController();
    pending.push(result('{"calls":[{"name":"search","arguments":{"query":"测试"}}]}'),
      result(JSON.stringify({ content: answer })), result(answer));
    const first = await invoke(messages, tools, signal);
    assert.equal(first.calls.length, 1);
    assert.equal(first.calls[0].arguments, command.function.arguments);
    assert.equal(sent[0].tools, undefined);
    assert.equal(sent[0].response_format.type, 'json_object');
    assert.match(sent[0].messages[0].content, /search/);
    assert.deepEqual(await invoke(withResults(first), [], signal), { content: answer, calls: [] });
    const history = JSON.parse(sent[1].messages[1].content);
    assert.equal(history.at(-2).calls[0].id, history.at(-1).tool_call_id);
    assert.equal(history.at(-1).content, '{"evidence":["E1"]}');
    assert.deepEqual(await invoke(messages, tools, signal), { content: answer, calls: [] });
  });
}

void test('reject incomplete or malformed calls before executing anything, without fallback', async () => {
  const { model, pending, sent } = fixture();
  const { signal } = new AbortController();
  const native = model('native'), json = model('json');
  pending.push(result(null, [command], 'length'), result(null, [command, command]),
    result(null, [{ ...command, function: { name: 'search', arguments: '{' } }]),
    result('text', [command]), result('{"calls":[{"name":"search","arguments":[]}]}'),
    result('{"calls":[{"name":"search","arguments":{}}]}'), result('{"calls":[],"content":"answer"}'),
    result('示例 {"calls":[{"name":"search","arguments":{}}]}'), result('{"calls":[]}', undefined, 'length'));
  await assert.rejects(native(messages, tools, signal), /完整/);
  await assert.rejects(native(messages, tools, signal), /编号/);
  await assert.rejects(native(messages, tools, signal), /JSON/);
  await assert.rejects(native(messages, [], signal), /最终答案/);
  await assert.rejects(json(messages, tools, signal), /对象/);
  await assert.rejects(json(messages, [], signal), /最终答案/);
  await assert.rejects(json(messages, tools, signal), /同时/);
  await assert.rejects(json(messages, tools, signal), /完整的 JSON/);
  await assert.rejects(json(messages, tools, signal), /完整的 JSON/);
  await assert.rejects(native(Array(31).fill(messages[0]), tools, signal), /消息数量/);
  assert.equal(sent.length, 9);
});

void test('one abort only cancels the current request, including the result round', async () => {
  const { model, pending, requests, cancelled, sent } = fixture();
  const invoke = model('native');
  const controller = new AbortController();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  pending.push(result(null, [command], 'tool_calls'), signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started();
  }));
  const first = await invoke(messages, tools, controller.signal);
  const current = invoke(withResults(first), tools, controller.signal);
  await ready;
  controller.abort();
  await assert.rejects(current, { name: 'AbortError' });
  await assert.rejects(invoke(messages, tools, controller.signal), { name: 'AbortError' });
  assert.deepEqual(cancelled, [requests[1].requestId]);
  assert.equal(sent.length, 2);
});

void test('legacy text calls retain JSON options and reject a tool-only response', async () => {
  const { requestAiJson, pending, sent, desktop } = fixture();
  pending.push(result(answer), result(null, [command], 'tool_calls'));
  assert.equal(await requestAiJson(config, 'question', 'system'), answer);
  assert.deepEqual(sent[0].messages, [{ role: 'system', content: 'system' }, { role: 'user', content: 'question' }]);
  assert.equal(sent[0].max_tokens, 4096);
  assert.equal(sent[0].response_format.type, 'json_object');
  assert.equal(sent[0].tools, undefined);
  await assert.rejects(requestAiJson(config, 'question'), /正文/);
  await assert.rejects(desktop.aiChat({ ...config, messages, tools: [{ type: 'custom' }] }), /工具定义/);
  assert.equal(sent.length, 2);
});

for (const mode of ['native', 'json']) {
  void test(mode + ': check access immediately before sending even when tools are closed', async () => {
    let current = 'local-version-one';
    const knowledge = {
      assertAccessRevision(revision) { if (revision !== current) throw Error('资料库已变化，请重新提问。'); },
    };
    const { model, pending, sent } = fixture({ knowledge });
    const invoke = model(mode);
    const { signal } = new AbortController();
    pending.push(result(answer), result(answer));
    await invoke(messages, tools, signal, current);
    const old = current;
    current = 'local-version-two';
    const history = [...messages, { role: 'assistant', content: '停用前取得的原文' }];
    await assert.rejects(invoke(history, [], signal, old), /资料库已变化/);
    assert.equal(sent.length, 1);
    assert.doesNotMatch(JSON.stringify(sent), /停用前|local-version|knowledgeRevision/);
  });

  void test(mode + ': guarded requests never fall back to an unverified browser fetch', async () => {
    const { model, pending, sent } = fixture({ web: true });
    pending.push(result(answer));
    await assert.rejects(model(mode)(messages, tools, new AbortController().signal, 'local-version'), /资料库/);
    assert.equal(sent.length, 0);
  });
}

void test('browser: relative proxy endpoint with tools (including empty tools) does not throw Invalid URL', async () => {
  const { model, pending, sent, requestChatCompletion, config: relativeConfig } = fixture({ web: true, endpoint: '/api/ai' });
  const invoke = model('native');
  const { signal } = new AbortController();
  pending.push(result(null, [command], 'tool_calls'), result(answer), result(answer));
  const first = await invoke(messages, tools, signal);
  assert.equal(first.calls.length, 1);
  const final = await invoke(withResults(first), [], signal);
  assert.deepEqual(final, { content: answer, calls: [] });
  await requestChatCompletion({ ...relativeConfig, messages, tools: [] }, signal);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0].tools, [{ type: 'function', function: tools[0] }]);
  assert.equal(sent[0].thinking, undefined);
  assert.equal(sent[1].tools, undefined);
  assert.equal(sent[1].thinking, undefined);
  assert.equal(sent[2].tools, undefined);
  assert.equal(sent[2].thinking, undefined);
});

void test('browser: api.deepseek.com sends thinking disabled for both tool and non-tool calls', async () => {
  const { model, pending, sent, requestAiJson, requestChatCompletion } = fixture({ web: true });
  const { signal } = new AbortController();
  pending.push(result(null, [command], 'tool_calls'), result(answer), result(answer));
  await model('native')(messages, tools, signal);
  await requestAiJson(config, 'question', 'system', signal);
  await requestChatCompletion({ ...config, messages }, signal);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0].thinking, { type: 'disabled' });
  assert.deepEqual(sent[1].thinking, { type: 'disabled' });
  assert.deepEqual(sent[2].thinking, { type: 'disabled' });
});

void test('browser: responseFormat json respects responseTokens parity with desktop', async () => {
  const browser = fixture({ web: true });
  const desk = fixture({ web: false });
  browser.pending.push(result(answer), result(answer), result(answer));
  desk.pending.push(result(answer), result(answer), result(answer));
  await browser.requestChatCompletion({ ...config, messages, responseFormat: 'json' });
  await browser.requestChatCompletion({ ...config, messages, responseFormat: 'json', responseTokens: 4096 });
  await browser.requestChatCompletion({ ...config, messages });
  await desk.requestChatCompletion({ ...config, messages, responseFormat: 'json' });
  await desk.requestChatCompletion({ ...config, messages, responseFormat: 'json', responseTokens: 4096 });
  await desk.requestChatCompletion({ ...config, messages });
  assert.equal(browser.sent[0].max_tokens, 1024);
  assert.equal(browser.sent[0].max_tokens, desk.sent[0].max_tokens);
  assert.equal(browser.sent[1].max_tokens, 4096);
  assert.equal(browser.sent[1].max_tokens, desk.sent[1].max_tokens);
  assert.equal(browser.sent[2].max_tokens, 4096);
  assert.equal(browser.sent[2].max_tokens, desk.sent[2].max_tokens);
});

void test('browser: preserves caller AbortSignal.reason on abort', async () => {
  let cleared = 0;
  const fakeSetTimeout = () => 42;
  const fakeClearTimeout = id => {
    if (id === 42) cleared++;
  };
  const { pending, requestChatCompletion } = fixture({
    web: true,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  });

  // 1) Caller abort with string reason preserves reason on both fetch signal and rejection.
  const stringCaller = new AbortController();
  let observedSignal = null;
  let started;
  let ready = new Promise(resolve => { started = resolve; });
  pending.push(signal => new Promise((_resolve, reject) => {
    observedSignal = signal;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started();
  }));
  const stringReq = requestChatCompletion({ ...config, messages }, stringCaller.signal);
  await ready;
  stringCaller.abort('user-cancelled');
  await assert.rejects(stringReq, reason => reason === 'user-cancelled');
  assert.equal(observedSignal.reason, 'user-cancelled');
  assert.equal(cleared, 1);

  // 2) Caller abort with Error reason preserves exact Error instance.
  const errorCaller = new AbortController();
  const customError = new Error('manual stop');
  ready = new Promise(resolve => { started = resolve; });
  pending.push(signal => new Promise((_resolve, reject) => {
    observedSignal = signal;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started();
  }));
  const errorReq = requestChatCompletion({ ...config, messages }, errorCaller.signal);
  await ready;
  errorCaller.abort(customError);
  await assert.rejects(errorReq, err => err === customError);
  assert.equal(observedSignal.reason, customError);
  assert.equal(cleared, 2);
});

void test('browser: internal 180s timer throws explicit timeout error distinct from user abort', async () => {
  let scheduledCallback = null;
  let scheduledDelay = null;
  let cleared = 0;
  const fakeSetTimeout = (fn, ms) => {
    scheduledCallback = fn;
    scheduledDelay = ms;
    return 43;
  };
  const fakeClearTimeout = id => {
    if (id === 43) cleared++;
  };
  const { pending, requestChatCompletion } = fixture({
    web: true,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  });
  const liveCaller = new AbortController();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  pending.push(signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    started();
  }));
  const timedReq = requestChatCompletion({ ...config, messages }, liveCaller.signal);
  await ready;
  assert.equal(scheduledDelay, 180_000);
  scheduledCallback();
  await assert.rejects(
    timedReq,
    err => err instanceof Error && err.name !== 'AbortError' && /生成超时/.test(err.message),
  );
  assert.equal(liveCaller.signal.aborted, false);
  assert.equal(cleared, 1);
});

void test('browser: HTTP 200 HTML response throws clean descriptive error instead of SyntaxError', async () => {
  const { pending, requestChatCompletion, model } = fixture({ web: true });
  const { signal } = new AbortController();
  const html = '<html><body>502 Bad Gateway</body></html>';
  pending.push({ rawText: html }, { rawText: html });
  await assert.rejects(
    requestChatCompletion({ ...config, messages }, signal),
    err => err instanceof Error && !(err instanceof SyntaxError) && /非 JSON/.test(err.message),
  );
  await assert.rejects(
    model('json')(messages, [], signal),
    err => err instanceof Error && !(err instanceof SyntaxError) && /非 JSON/.test(err.message),
  );
});

void test('json mode: stringifies plain-object content and still rejects arrays, null, primitives, and blank strings', async () => {
  const { model, pending } = fixture({ web: true });
  const invoke = model('json');
  const { signal } = new AbortController();
  pending.push(
    result('{"content":{"answer":"ok","citations":[]}}'),
    result('{"content":[]}'),
    result('{"content":null}'),
    result('{"content":"  "}'),
    result('{"content":123}'),
    result('{"content":true}'),
  );
  assert.deepEqual(
    await invoke(messages, [], signal),
    { content: '{"answer":"ok","citations":[]}', calls: [] },
  );
  await assert.rejects(invoke(messages, [], signal), /有效答案/);
  await assert.rejects(invoke(messages, [], signal), /有效答案/);
  await assert.rejects(invoke(messages, [], signal), /有效答案/);
  await assert.rejects(invoke(messages, [], signal), /有效答案/);
  await assert.rejects(invoke(messages, [], signal), /有效答案/);
});

void test('json mode: guards malformed history tool_calls arguments instead of throwing raw SyntaxError', async () => {
  const { model, pending, sent } = fixture({ web: true });
  const invoke = model('json');
  const { signal } = new AbortController();
  pending.push(result(JSON.stringify({ content: answer })));
  const malformedHistory = [
    ...messages,
    { role: 'assistant', content: '', tool_calls: [{ id: 'call_bad', name: 'search', arguments: '{malformed' }] },
    { role: 'tool', tool_call_id: 'call_bad', content: '{"error":"invalid"}' },
  ];
  assert.deepEqual(await invoke(malformedHistory, [], signal), { content: answer, calls: [] });
  const sentHistory = JSON.parse(sent[0].messages[1].content);
  assert.equal(sentHistory.at(-2).calls[0].arguments, '{malformed');
});


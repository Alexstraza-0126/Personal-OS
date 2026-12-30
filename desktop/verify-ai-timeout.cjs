const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const handlers = new Map();
let fetchImpl;
let duration;
let timerCallback;
let cleared = 0;
class SyntheticStore {
  async open() {}
  readState() { return {}; }
}
const electron = {
  app: { getPath: () => 'synthetic-user-data', requestSingleInstanceLock: () => false, quit() {} },
  ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
  net: { fetch: (...args) => fetchImpl(...args) },
  safeStorage: { isEncryptionAvailable: () => false },
};
vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname, 'main.cjs'), 'utf8'), {
  require: (name) => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: SyntheticStore } : require(name),
  __dirname, process, Buffer, URL, AbortController,
  setTimeout: (callback, ms) => { timerCallback = callback; duration = ms; return 1; }, clearTimeout: () => { cleared++; },
});
const config = { endpoint: 'https://api.deepseek.com', model: 'test', apiKey: 'test-key', messages: [{ role: 'user', content: 'test' }] };
const rawLeakPattern = /SyntaxError|TypeError|Unexpected token|Cannot read properties|not valid JSON|not a function/i;
(async () => {
  let payload;
  fetchImpl = async (_target, options) => { payload = JSON.parse(options.body); return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: '成功' } }] }) }; };
  await handlers.get('qishi:ai-chat')(null, config);
  assert.equal(duration, 180000);
  assert.equal(payload.thinking.type, 'disabled');
  assert.equal(payload.max_tokens, 4096);
  const test = await handlers.get('qishi:ai-test')(null, config);
  assert(test.ok);
  assert.equal(payload.thinking.type, 'disabled');
  fetchImpl = async () => { const error = new Error('aborted'); error.name = 'AbortError'; throw error; };
  await assert.rejects(handlers.get('qishi:ai-chat')(null, config), /生成超时/);
  fetchImpl = async () => ({ ok: true, text: async () => '{"choices":[]}' });
  assert.equal((await handlers.get('qishi:ai-test')(null, config)).ok, false);
  assert.equal(cleared, 4);
  const sender = {};
  const requestId = require('node:crypto').randomUUID();
  let signal;
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  fetchImpl = (_target, options) => new Promise((_resolve, reject) => {
    signal = options.signal;
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    started();
  });
  const pending = handlers.get('qishi:ai-chat')({ sender }, { ...config, requestId });
  await ready;
  await handlers.get('qishi:ai-cancel')({ sender: {} }, requestId);
  assert.equal(signal.aborted, false);
  await handlers.get('qishi:ai-cancel')({ sender }, requestId);
  await assert.rejects(pending, (error) => {
    assert.equal(error.name, 'Error');
    assert.match(error.message, /取消/);
    assert.doesNotMatch(error.message, /超时|180/);
    return true;
  });
  assert.equal(signal.aborted, true);
  assert.equal(cleared, 5);

  // Real 180s timer callback still reports timeout (even when fetch rejects with signal.reason).
  let timeoutStarted;
  const timeoutReady = new Promise(resolve => { timeoutStarted = resolve; });
  fetchImpl = (_target, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    timeoutStarted();
  });
  const timeoutId = require('node:crypto').randomUUID();
  const timingOut = handlers.get('qishi:ai-chat')({ sender }, { ...config, requestId: timeoutId });
  await timeoutReady;
  timerCallback();
  await handlers.get('qishi:ai-cancel')({ sender }, timeoutId);
  await assert.rejects(timingOut, (error) => {
    assert.equal(error.name, 'Error');
    assert.match(error.message, /生成超时/);
    assert.doesNotMatch(error.message, /取消/);
    return true;
  });

  // Real 20s timer callback in ai-test reports timeout cleanly even when fetch rejects with signal.reason.
  let testTimeoutStarted;
  const testTimeoutReady = new Promise(resolve => { testTimeoutStarted = resolve; });
  fetchImpl = (_target, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    testTimeoutStarted();
  });
  const pendingTest = handlers.get('qishi:ai-test')(null, config);
  await testTimeoutReady;
  assert.equal(duration, 20000);
  timerCallback();
  const timedOutTest = await pendingTest;
  assert.equal(timedOutTest.ok, false);
  assert.match(timedOutTest.error, /连接超时/);

  // Cancellation before net.fetch starts (during async requestAiConfig lookup) aborts cleanly without network call.
  let earlyFetchCalls = 0;
  fetchImpl = async () => { earlyFetchCalls++; return { ok: true, text: async () => '{"choices":[{"message":{"content":"ok"}}]}' }; };
  const earlyId = require('node:crypto').randomUUID();
  const earlyPending = handlers.get('qishi:ai-chat')({ sender }, { ...config, apiKey: '', requestId: earlyId });
  await handlers.get('qishi:ai-cancel')({ sender }, earlyId);
  await assert.rejects(earlyPending, (error) => {
    assert.equal(error.name, 'Error');
    assert.match(error.message, /取消/);
    assert.doesNotMatch(error.message, /超时|180/);
    return true;
  });
  assert.equal(earlyFetchCalls, 0);

  // HTTP 200 HTML / non-JSON / null / non-object / malformed content never leak raw SyntaxError or TypeError.
  for (const malformedBody of [
    '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>',
    '',
    '{"choices":',
    'null',
    '[]',
    '"plain string"',
    '42',
  ]) {
    fetchImpl = async () => ({ ok: true, text: async () => malformedBody });
    await assert.rejects(handlers.get('qishi:ai-chat')(null, config), (error) => {
      assert.equal(error.name, 'Error');
      assert.doesNotMatch(error.message, rawLeakPattern);
      assert.match(error.message, /响应格式|JSON/);
      return true;
    });
    const testResult = await handlers.get('qishi:ai-test')(null, config);
    assert.equal(testResult.ok, false);
    assert.doesNotMatch(testResult.error, rawLeakPattern);
    assert.match(testResult.error, /响应格式|JSON/);
  }
  for (const badContentBody of [
    JSON.stringify({ choices: [{ message: { content: 123 } }] }),
    JSON.stringify({ choices: 'not-an-array' }),
    JSON.stringify({ choices: [null] }),
  ]) {
    fetchImpl = async () => ({ ok: true, text: async () => badContentBody });
    await assert.rejects(handlers.get('qishi:ai-chat')(null, config), (error) => {
      assert.equal(error.name, 'Error');
      assert.doesNotMatch(error.message, rawLeakPattern);
      assert.match(error.message, /正文/);
      return true;
    });
    const badContentTest = await handlers.get('qishi:ai-test')(null, config);
    assert.equal(badContentTest.ok, false);
    assert.doesNotMatch(badContentTest.error, rawLeakPattern);
    assert.match(badContentTest.error, /正文/);
  }

  // Strict hostname check for DeepSeek: path/query/suffix/userinfo spoofing never triggers DeepSeek rules or thinking params.
  for (const spoofedEndpoint of [
    'https://evil.example/api.deepseek.com',
    'https://evil.example/v1?ref=api.deepseek.com',
    'https://api.deepseek.com.evil.example/v1',
    'https://api.deepseek.com@evil.example/v1',
  ]) {
    payload = undefined;
    fetchImpl = async (_target, options) => {
      payload = JSON.parse(options.body);
      return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: '连接成功' } }] }) };
    };
    const keylessTest = await handlers.get('qishi:ai-test')(null, { endpoint: spoofedEndpoint, model: 'local-model', apiKey: '' });
    assert.equal(keylessTest.ok, true, `spoofed endpoint ${spoofedEndpoint} must not require DeepSeek API key`);
    assert.equal(payload.thinking, undefined, `spoofed endpoint ${spoofedEndpoint} must not receive DeepSeek thinking param in ai-test`);

    payload = undefined;
    await handlers.get('qishi:ai-chat')(null, { endpoint: spoofedEndpoint, model: 'local-model', apiKey: 'k', messages: config.messages });
    assert.equal(payload.thinking, undefined, `spoofed endpoint ${spoofedEndpoint} must not receive DeepSeek thinking param in ai-chat`);
  }

  // Genuine api.deepseek.com still enforces API key in ai-test and sends thinking: { type: 'disabled' }.
  let deepSeekFetchCalls = 0;
  fetchImpl = async (_target, options) => {
    deepSeekFetchCalls++;
    payload = JSON.parse(options.body);
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: '连接成功' } }] }) };
  };
  const missingKeyDeepSeek = await handlers.get('qishi:ai-test')(null, { endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' });
  assert.equal(missingKeyDeepSeek.ok, false);
  assert.match(missingKeyDeepSeek.error, /DeepSeek API Key/);
  assert.equal(deepSeekFetchCalls, 0);

  payload = undefined;
  const realDeepSeek = await handlers.get('qishi:ai-test')(null, { endpoint: 'https://API.DEEPSEEK.COM/v1', model: 'deepseek-chat', apiKey: 'test-key' });
  assert.equal(realDeepSeek.ok, true);
  assert.equal(payload.thinking?.type, 'disabled');
  assert.equal(deepSeekFetchCalls, 1);

  console.log('PASS: cancellation aborts the originating window request and cleans its timeout');
  console.log('PASS: generation timeout, error translation, matching model options, empty-response rejection and timer cleanup');
  console.log('PASS: malformed 200 responses, cancellation vs timeout distinction, and strict DeepSeek hostname checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });

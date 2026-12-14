const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const handlers = new Map();
let fetchImpl;
let duration;
let cleared = 0;
const electron = { app: { requestSingleInstanceLock: () => false, quit() {} }, ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, net: { fetch: (...args) => fetchImpl(...args) } };
vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname, 'main.cjs'), 'utf8'), {
  require: (name) => name === 'electron' ? electron : require(name), __dirname, process, Buffer, URL, AbortController,
  setTimeout: (_callback, ms) => { duration = ms; return 1; }, clearTimeout: () => { cleared++; },
});
const config = { endpoint: 'https://api.deepseek.com', model: 'test', apiKey: 'test-key', messages: [{ role: 'user', content: 'test' }] };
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
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), {name:'AbortError'})), {once:true});
    started();
  });
  const pending = handlers.get('qishi:ai-chat')({sender}, {...config, requestId});
  await ready;
  await handlers.get('qishi:ai-cancel')({sender:{}}, requestId);
  assert.equal(signal.aborted, false);
  await handlers.get('qishi:ai-cancel')({sender}, requestId);
  await assert.rejects(pending);
  assert.equal(signal.aborted, true);
  assert.equal(cleared, 5);
  console.log('PASS: cancellation aborts the originating window request and cleans its timeout');
  console.log('PASS: generation timeout, error translation, matching model options, empty-response rejection and timer cleanup');
})().catch((error) => { console.error(error); process.exitCode = 1; });

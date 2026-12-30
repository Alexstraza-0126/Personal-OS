const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { PersonalOsStore } = require('./personal-os-store.cjs');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'persona-engineering-'));
  const target = path.join(root, 'qishi-state.json');
  const source = await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8');
  const stores = [];
  let request, failUnlink;
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const make = () => {
    const handlers = new Map();
    const electron = { app: { getPath: () => root, requestSingleInstanceLock: () => false, quit() {} }, ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, safeStorage: { isEncryptionAvailable: () => true, encryptString: (value) => Buffer.from(value), decryptString: (value) => value.toString() }, net: { fetch: async (url, options) => { request = { url, ...options }; return { ok: true, text: async () => '{"choices":[{"message":{"content":"ok"}}]}' }; } } };
    const testFs = new Proxy(fs, { get: (object, key) => key === 'unlink' ? async (file) => { if (file === failUnlink) throw new Error('locked source'); return fs.unlink(file); } : object[key] });
    vm.runInNewContext(source, { require: (name) => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : name === 'node:fs/promises' ? testFs : require(name), __dirname, process, Buffer, URL, AbortController, structuredClone, setTimeout, clearTimeout });
    return (name, ...args) => handlers.get('qishi:' + name)(null, ...args);
  };
  try {
    for (const raw of ['null', '[]', '42', '"text"', '{broken']) {
      await fs.writeFile(target, raw);
      const call = make();
      await assert.rejects(call('state:load'), /旧数据|读取失败/);
      assert.equal(await fs.readFile(target, 'utf8'), raw);
    }
    await fs.writeFile(target, '{}');
    let call = make();
    const [firstState, firstModels] = await Promise.all([call('state:load'), call('personal:models')]);
    assert.equal(firstState.courses, undefined);
    assert.equal(firstModels.calendarBlocks.length, 0);
    await assert.rejects(call('state:save', { courses: [], picker: [], materialCollections: [] }), /OWNER_CHANGED.*整个请求未保存/);
    assert.equal((await call('state:load')).courses, undefined, 'mixed patch must not save unrelated fields');
    await call('state:save', { courses: [], materialCollections: [] });
    call = make();
    let state = await call('state:load');
    assert.equal(state.courses.length, 0);
    const revision = state.calendarRevision;
    await call('state:save', { events: [{ id: 'a', title: '计划', date: '2026-09-24', startTime: '10:00', endTime: '11:00', week: 4, day: 4, row: 1 }], expectedCalendarRevision: revision });
    await assert.rejects(call('state:save', { events: [], expectedCalendarRevision: revision }), /日程已在其他操作中变化/);
    await assert.rejects(call('state:save', { events: [{ id: 'bad', date: '2026-09-24', startTime: '11:00', endTime: '10:00' }] }), /时间无效/);
    state = await call('state:load');
    assert.equal(state.events[0].id, 'a');
    assert.equal(await fs.readFile(target, 'utf8'), '{}', 'legacy file is retained as migration source');
    const config = { endpoint: 'https://example.test/v1', model: 'test', apiKey: 'fixture-key' };
    const saved = await call('ai-config:save', config);
    assert.equal(saved.apiKey, ''); assert.equal(saved.hasApiKey, true);
    assert.equal((await call('state:load')).aiConfig.apiKey, '');
    await call('ai-chat', { ...config, apiKey: '', messages: [] });
    assert.equal(request.headers.Authorization, 'Bearer fixture-key');
    await call('ai-chat', { ...config, endpoint: 'https://other.test', apiKey: '', messages: [] });
    assert.equal(request.headers.Authorization, undefined);
    await assert.rejects(call('ai-config:save', { ...config, endpoint: 'api.deepseek.com' }), /完整的/);
    await call('ai-config:clear');
    call = make();
    state = await call('state:load');
    assert.equal(state.aiConfig.endpoint, ''); assert.equal(state.aiConfig.hasApiKey, false);
    const library = [{ id: 'c', name: '资料', tone: 'blue' }];
    await call('material:sync', library);
    const original = path.join(root, 'course-materials', 'c', 'test.txt');
    await fs.writeFile(original, 'test');
    await call('material:sync', library);
    await call('material:mkdir', 'c', '', 'sub');
    failUnlink = original;
    await assert.rejects(call('material:move', original, 'sub'), /locked source/);
    assert.equal(await fs.readFile(original, 'utf8'), 'test');
    assert.equal((await fs.readdir(path.join(root, 'course-materials', 'c', 'sub'))).length, 0);
    failUnlink = undefined;
    await Promise.all([call('material:move', original, 'sub'), call('material:sync', library)]);
    assert.equal((await call('material:sync', library)).materials.length, 1);
    console.log('PASS: invalid legacy protection, SQLite revisions and rollback, secret isolation, failed file move and serialization');
  } finally {
    for (const store of stores) store.close();
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(root).startsWith('persona-engineering-'), 'Unsafe cleanup');
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });

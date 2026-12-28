const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { ButlerRuntime } = load(path.resolve(__dirname, '../modules/assistant/butler/runtime.ts'));
const { scopeButlerMessage } = load(path.resolve(__dirname, '../modules/assistant/chat-message.ts'));

// 7b807e2 has no knowledge of the butler field. Pin the old selection rule here.
// e2e-butler-rollback.cjs additionally runs that actual version in another process.
const legacyHistory = history => history.filter(message => !message.knowledgeSession).slice(-12);
const serialize = value => JSON.parse(JSON.stringify(value));

for (const role of ['knowledge', 'health']) {
  void test('7b807e2 excludes both sides of a ' + role + ' delegation after access is withdrawn', async t => {
    const goal = 'synthetic ' + role;
    const text = 'SYNTHETIC_BUTLER_913';
    const citations = [{ id: 'E1', citationId: 'fixture-source', title: 'Synthetic' }];
    const messages = [{ role: 'user', text: 'ordinary conversation' }];
    let allowed = true;
    const runtime = new ButlerRuntime({
      current: () => true, change: () => {}, message: message => messages.push(message),
      route: async () => [{ type: 'NEW', goal, jobs: [{ id: 'test', role, goal, dependsOn: [] }] }],
      execute: async () => role === 'knowledge'
        ? { result: { type: 'result', text, knowledge: { text, citations } }, scope: { revision: 'fixture' } }
        : { result: { type: 'result', text }, scope: { health: true } },
      valid: async () => allowed, transfer: async () => null,
    });
    t.after(() => runtime.dispose());
    await runtime.send(goal);
    await new Promise(resolve => setImmediate(resolve));
    allowed = false;
    const saved = serialize(messages);
    assert.equal(saved.length, 3);
    assert.equal(saved[1].text, goal);
    assert.ok(saved[2].text.includes(text));
    if (role === 'knowledge') assert.deepEqual(saved[2].citations, citations);
    const appended = [...saved, { role: 'user', text: '你好' }];
    assert.deepEqual(legacyHistory(appended), [saved[0], appended.at(-1)]);
    assert.deepEqual(serialize(appended).map(scopeButlerMessage).slice(0, 3), saved);
  });
}

void test('pre-fix history is isolated on reload without rewriting ordinary or knowledge records', () => {
  const question = { role: 'user', text: 'before', butler: true };
  const answer = { role: 'assistant', text: 'private', butler: true, citations: [{ citationId: 'ref' }] };
  const ordinary = { role: 'assistant', text: 'public' };
  const knowledge = { role: 'user', text: 'other', knowledgeSession: crypto.randomUUID() };
  const result = [question, answer, ordinary, knowledge].map(scopeButlerMessage);
  assert.deepEqual(legacyHistory(result), [ordinary]);
  assert.strictEqual(result[2], ordinary);
  assert.strictEqual(result[3], knowledge);
  assert.strictEqual(scopeButlerMessage(result[0]), result[0]);
  assert.strictEqual(result[1].citations, answer.citations);
  assert.notEqual(result[0].knowledgeSession, knowledge.knowledgeSession);
  assert.equal(result[0].knowledgeTurnId, undefined);
  assert.equal(question.knowledgeSession, undefined);
});

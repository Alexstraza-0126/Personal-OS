const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../lib/character');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loadedModule = { exports: {} };
  modules.set(filename, loadedModule);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, { filename })(loadedModule.exports, (name) => {
    assert(name.startsWith('.'), 'character core must not import runtime/business dependencies');
    const target = path.resolve(path.dirname(filename), name);
    const repo = path.resolve(__dirname, '..');
    const resolved = fs.existsSync(target + '.ts') ? target + '.ts' : path.join(target, 'index.ts');
    const relative = path.relative(repo, resolved).split(path.sep).join('/');
    assert(/^(lib\/character\/|modules\/character\/|application\/composition\/character-)/.test(relative), 'Character dependencies stay within published compatibility paths');
    return loadTs(resolved);
  }, loadedModule);
  return loadedModule.exports;
}
const { CharacterLifeController, createCharacterLifeSource } = loadTs(path.join(root, 'character-controller.ts'));
const { CHARACTER_MOODS } = loadTs(path.join(root, 'types.ts'));
const { CHARACTER_LIFE_EVENT_TYPES } = loadTs(path.join(root, 'character-events.ts'));
const { resolveCharacterVisualState, CHARACTER_REACTION_POLICY } = loadTs(path.join(root, 'character-policy.ts'));
const send = (controller, type, now, requestId) => controller.dispatch({ type, ...(requestId === undefined ? {} : { requestId }) }, now);

test('initial state and every mood have asset-independent visual mappings', () => {
  const controller = new CharacterLifeController();
  assert.equal(controller.getSnapshot().mood, 'neutral');
  assert.equal(controller.getSnapshot().visualState, 'idle');
  assert.equal(controller.getSnapshot().nextUpdateAt, 15000);
  assert.equal(CHARACTER_MOODS.length, 8);
  assert.equal(new Set(CHARACTER_LIFE_EVENT_TYPES).size, 23);
  for (const mood of CHARACTER_MOODS) {
    assert.equal(typeof resolveCharacterVisualState(mood, 'idle'), 'string');
    assert.equal(resolveCharacterVisualState(mood, 'thinking'), 'thinking');
    assert.equal(resolveCharacterVisualState(mood, 'speaking'), 'speaking');
  }
  assert.equal(resolveCharacterVisualState('excited', 'idle'), 'celebrating');
  assert.equal(resolveCharacterVisualState('shy', 'idle'), 'shy');
});

test('click cooldown does not restart the presentation; exact boundary permits replay', () => {
  const controller = new CharacterLifeController();
  const first = send(controller, 'user_clicked_character', 0);
  const blocked = send(controller, 'user_clicked_character', 799);
  assert.equal(blocked.presentationRevision, first.presentationRevision);
  assert.equal(blocked.nextUpdateAt, 2000);
  const replay = send(controller, 'user_clicked_character', 800);
  assert.notEqual(replay.presentationRevision, first.presentationRevision);
  assert.equal(replay.nextUpdateAt, 2800);
  controller.advance(2000); // Old application timer fires after a replay.
  assert.equal(controller.getSnapshot().visualState, 'curious');
  assert.equal(controller.advance(2800).visualState, 'idle');
});

test('middle-priority success replaces click; low-priority suggestion cannot extend it', () => {
  const controller = new CharacterLifeController();
  send(controller, 'user_clicked_character', 0);
  const celebration = send(controller, 'planning_success', 100);
  assert.equal(celebration.mood, 'happy');
  assert.equal(celebration.visualState, 'happy');
  const suppressed = send(controller, 'suggestion_found', 200);
  assert.equal(suppressed.presentationRevision, celebration.presentationRevision);
  assert.equal(suppressed.nextUpdateAt, 4100);
  assert.equal(controller.advance(4100).visualState, 'idle');
  // Rejected lower-priority signals do not consume cooldown.
  assert.equal(send(controller, 'suggestion_found', 4100).mood, 'curious');
});

test('equal-priority reaction replaces current moment and restores at its own deadline', () => {
  const controller = new CharacterLifeController();
  const success = send(controller, 'planning_success', 0);
  const failure = send(controller, 'planning_failed', 100);
  assert.equal(failure.visualState, 'surprised');
  assert.notEqual(failure.presentationRevision, success.presentationRevision);
  assert.equal(controller.advance(1600).visualState, 'surprised');
  assert.equal(controller.advance(1700).visualState, 'idle');
});

test('AI preempts celebration, blocks reactions without queueing and returns to current base', () => {
  const controller = new CharacterLifeController();
  send(controller, 'planning_success', 0);
  const thinking = send(controller, 'ai_thinking_start', 100, 'a');
  assert.equal(thinking.visualState, 'thinking');
  assert.equal(thinking.presentationRevision, null);
  for (const type of ['planning_success', 'planning_failed', 'suggestion_found', 'idle_timeout']) {
    assert.strictEqual(send(controller, type, 200), thinking);
  }
  send(controller, 'user_clicked_character', 250);
  assert.equal(controller.getSnapshot().visualState, 'thinking');
  const speaking = send(controller, 'ai_response_start', 300, 'a');
  assert.equal(speaking.visualState, 'speaking');
  send(controller, 'user_clicked_character', 400);
  assert.equal(controller.advance(2500).visualState, 'idle');
  assert.equal(send(controller, 'suggestion_found', 2500).mood, 'curious');
});

test('overlapping AI requests reject stale response/end/failure events', () => {
  const controller = new CharacterLifeController();
  send(controller, 'ai_thinking_start', 0, 'old');
  const current = send(controller, 'ai_thinking_start', 100, 'new');
  for (const type of ['ai_response_start', 'ai_response_end', 'ai_request_failed']) {
    assert.strictEqual(send(controller, type, 200, 'old'), current);
  }
  assert.strictEqual(send(controller, 'ai_response_end', 300, 'new'), current);
  const speaking = send(controller, 'ai_response_start', 400, 'new');
  assert.equal(speaking.visualState, 'speaking');
  assert.equal(send(controller, 'ai_response_end', 500, 'new').visualState, 'idle');
  const ended = controller.getSnapshot();
  assert.strictEqual(send(controller, 'ai_response_start', 600, 'new'), ended);
});

test('duplicate lifecycle starts do not rewind or extend a response', () => {
  const controller = new CharacterLifeController();
  send(controller, 'ai_thinking_start', 0, 'a');
  const response = send(controller, 'ai_response_start', 100, 'a');
  const duplicateResponse = send(controller, 'ai_response_start', 200, 'a');
  assert.equal(duplicateResponse.nextUpdateAt, response.nextUpdateAt);
  assert.strictEqual(duplicateResponse.transition, response.transition);
  const duplicateStart = send(controller, 'ai_thinking_start', 300, 'a');
  assert.equal(duplicateStart.nextUpdateAt, response.nextUpdateAt);
  assert.equal(duplicateStart.visualState, 'speaking');
  assert.equal(controller.advance(2300).visualState, 'idle');
});

test('old recovery callback cannot finish a new AI response', () => {
  const controller = new CharacterLifeController();
  send(controller, 'ai_thinking_start', 0, 'a');
  send(controller, 'ai_response_start', 100, 'a');
  send(controller, 'ai_thinking_start', 200, 'b');
  send(controller, 'ai_response_start', 300, 'b');
  assert.equal(controller.advance(2300).visualState, 'speaking');
  assert.equal(controller.advance(2500).visualState, 'idle');
});

test('current AI failure leaves busy state and surprise recovers deterministically', () => {
  const controller = new CharacterLifeController();
  send(controller, 'ai_thinking_start', 0, 'a');
  const failed = send(controller, 'ai_request_failed', 100, 'a');
  assert.equal(failed.activity, 'idle');
  assert.equal(failed.mood, 'surprised');
  assert.equal(controller.advance(1700).mood, 'neutral');
});

test('sleep is a base mood; reaction restores it, click and AI wake it', () => {
  const controller = new CharacterLifeController();
  assert.equal(send(controller, 'idle_timeout', 0).visualState, 'idle');
  assert.equal(send(controller, 'idle_timeout', 60000).visualState, 'sleepy');
  send(controller, 'suggestion_found', 60100);
  assert.equal(controller.advance(62100).visualState, 'sleepy');
  assert.equal(send(controller, 'user_clicked_character', 62200).visualState, 'curious');
  assert.equal(controller.advance(64200).visualState, 'idle');
  send(controller, 'idle_timeout', 124200);
  send(controller, 'ai_thinking_start', 124300, 'a');
  send(controller, 'ai_response_start', 124400, 'a');
  assert.equal(controller.advance(126600).visualState, 'idle');
  send(controller, 'idle_timeout', 186600);
  assert.equal(send(controller, 'user_activity_resumed', 186700).visualState, 'idle');
});

test('success and suggestion cooldowns persist after recovery and do not extend deadlines', () => {
  const controller = new CharacterLifeController();
  send(controller, 'planning_success', 0);
  controller.advance(4000);
  const idle = controller.getSnapshot();
  assert.strictEqual(send(controller, 'planning_success', 9999), idle);
  assert.equal(send(controller, 'planning_success', 10000).visualState, 'happy');
  controller.advance(14000);
  send(controller, 'suggestion_found', 15000);
  controller.advance(17000);
  const afterSuggestion = controller.getSnapshot();
  const suppressed = send(controller, 'suggestion_found', 74999);
  assert.equal(suppressed.presentationRevision, null);
  assert.strictEqual(suppressed.transition, afterSuggestion.transition);
  assert.equal(send(controller, 'suggestion_found', 75000).visualState, 'curious');
});

test('invalid clock and unknown events fail before expiry, dispatch or cooldown mutation', () => {
  const controller = new CharacterLifeController();
  const snapshot = send(controller, 'user_clicked_character', 100);
  for (const now of [NaN, Infinity, -1, 99]) {
    assert.throws(() => controller.advance(now), RangeError);
    assert.throws(() => send(controller, 'planning_success', now), RangeError);
    assert.strictEqual(controller.getSnapshot(), snapshot);
  }
  assert.throws(() => send(controller, 'unknown', 2000), TypeError);
  assert.throws(() => send(controller, 'ai_thinking_start', 2000, ''), TypeError);
  assert.throws(() => send(controller, 'ai_thinking_start', 2000), TypeError);
  assert.strictEqual(controller.getSnapshot(), snapshot);
  // Invalid input at 2000 did not advance time or consume success cooldown.
  assert.equal(send(controller, 'planning_success', 200).visualState, 'happy');
});

test('snapshot and source are frozen and source exposes only read and subscribe', () => {
  const controller = new CharacterLifeController();
  const source = createCharacterLifeSource(controller);
  assert.deepEqual(Object.keys(source).sort(), ['getSnapshot', 'subscribe']);
  assert(Object.isFrozen(source));
  assert(Object.isFrozen(source.getSnapshot()));
  let calls = 0;
  const unsubscribe = source.subscribe(() => { calls++; });
  assert.equal(calls, 0);
  send(controller, 'planning_success', 0);
  assert.equal(calls, 1);
  const latest = source.getSnapshot();
  const tick = controller.advance(100);
  assert.equal(tick.remainingDuration, 3900);
  assert.strictEqual(tick.transition, latest.transition);
  assert.equal(calls, 2);
  unsubscribe();
  controller.advance(4000);
  assert.equal(calls, 2);
  assert(Object.isFrozen(CHARACTER_REACTION_POLICY));
  assert(Object.isFrozen(CHARACTER_REACTION_POLICY.planning_success));
});

test('dispose is idempotent and rejects new work without scheduling timers', () => {
  const controller = new CharacterLifeController();
  const source = createCharacterLifeSource(controller);
  let calls = 0;
  source.subscribe(() => { calls++; });
  send(controller, 'planning_success', 0);
  controller.dispose();
  controller.dispose();
  assert.throws(() => controller.advance(1600), /disposed/);
  assert.throws(() => send(controller, 'user_clicked_character', 1700), /disposed/);
  assert.throws(() => source.subscribe(() => {}), /disposed/);
  assert.equal(calls, 1);
});

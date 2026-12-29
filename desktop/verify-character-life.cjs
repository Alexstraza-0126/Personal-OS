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

const { createCharacterSession } = loadTs(
  path.resolve(__dirname, '../modules/character/core/session.ts'),
);

test('user_activity_resumed is a no-op during active thinking, speaking, interacting and moment states', () => {
  const controller = new CharacterLifeController(0);
  const source = createCharacterLifeSource(controller);
  let calls = 0;
  source.subscribe(() => {
    calls++;
  });

  // Thinking state: sleeping === false && idleSince === null
  const thinking = send(controller, 'ai_thinking_start', 100, 'req-1');
  const callsAfterThinking = calls;
  const resumedWhileThinking = send(controller, 'user_activity_resumed', 200);
  assert.strictEqual(resumedWhileThinking, thinking);
  assert.equal(resumedWhileThinking.revision, thinking.revision);
  assert.equal(calls, callsAfterThinking);

  // Speaking state: active timed presentation must not publish on keystrokes/clicks
  const speaking = send(controller, 'ai_response_start', 300, 'req-1');
  const callsAfterSpeaking = calls;
  const resumedSpeakingSameTick = send(controller, 'user_activity_resumed', 300);
  const resumedSpeakingLater = send(controller, 'user_activity_resumed', 450);
  assert.strictEqual(resumedSpeakingSameTick, speaking);
  assert.strictEqual(resumedSpeakingLater, speaking);
  assert.equal(resumedSpeakingLater.revision, speaking.revision);
  assert.equal(calls, callsAfterSpeaking);
  // Scheduled advance() still ticks remainingDuration and finishes speaking cleanly
  const ticked = controller.advance(550);
  assert.equal(ticked.remainingDuration, 1950);
  assert.equal(calls, callsAfterSpeaking + 1);
  assert.equal(controller.advance(2500).visualState, 'idle');

  // Interacting state (typing in input): must not bump revision or notify subscribers
  const listening = send(controller, 'user_interaction_started', 2600);
  const callsAfterInteracting = calls;
  const resumedWhileInteracting = send(controller, 'user_activity_resumed', 2700);
  assert.strictEqual(resumedWhileInteracting, listening);
  assert.equal(resumedWhileInteracting.revision, listening.revision);
  assert.equal(calls, callsAfterInteracting);
  send(controller, 'user_interaction_ended', 2800);

  // Timed reaction moment (happy): sleeping === false && idleSince === null
  const happy = send(controller, 'planning_success', 2900);
  const callsAfterMoment = calls;
  const resumedDuringMoment = send(controller, 'user_activity_resumed', 3000);
  assert.strictEqual(resumedDuringMoment, happy);
  assert.equal(resumedDuringMoment.revision, happy.revision);
  assert.equal(calls, callsAfterMoment);
  assert.equal(controller.advance(6900).visualState, 'idle');
});

test('user_activity_resumed still wakes sleeping and refreshes elapsed idle without duplicate same-tick publishes', () => {
  const controller = new CharacterLifeController(0);
  const source = createCharacterLifeSource(controller);
  let calls = 0;
  source.subscribe(() => {
    calls++;
  });

  // Same-tick idle (idleSince === now) does not publish a duplicate snapshot
  const initial = controller.getSnapshot();
  const sameTickIdle = send(controller, 'user_activity_resumed', 0);
  assert.strictEqual(sameTickIdle, initial);
  assert.equal(sameTickIdle.revision, initial.revision);
  assert.equal(calls, 0);

  // Elapsed idle resets idleSince and advances nextUpdateAt
  const refreshed = send(controller, 'user_activity_resumed', 5000);
  assert.notStrictEqual(refreshed, initial);
  assert.equal(refreshed.revision, initial.revision + 1);
  assert.equal(refreshed.visualState, 'idle');
  assert.equal(refreshed.nextUpdateAt, 20000);
  assert.equal(calls, 1);

  // Immediate duplicate at same timestamp is a no-op
  assert.strictEqual(send(controller, 'user_activity_resumed', 5000), refreshed);
  assert.equal(calls, 1);

  // Sleep deadline shifted to 5000 + 60000 = 65000
  assert.equal(controller.advance(60000).visualState, 'idle');
  const sleepy = controller.advance(65000);
  assert.equal(sleepy.visualState, 'sleepy');
  assert.equal(sleepy.nextUpdateAt, null);

  // Waking from sleeping publishes cleanly
  const callsBeforeWake = calls;
  const awake = send(controller, 'user_activity_resumed', 65500);
  assert.notStrictEqual(awake, sleepy);
  assert.equal(awake.revision, sleepy.revision + 1);
  assert.equal(awake.visualState, 'idle');
  assert.equal(awake.previousVisualState, 'sleepy');
  assert.equal(awake.nextUpdateAt, 80500);
  assert.equal(calls, callsBeforeWake + 1);

  // Waking from sleeping while a temporary reaction is active clears sleeping once, then ignores repeats
  assert.equal(controller.advance(125500).visualState, 'sleepy');
  const curious = send(controller, 'suggestion_found', 125600);
  assert.equal(curious.visualState, 'curious');
  const callsBeforeHiddenWake = calls;
  const wokenDuringMoment = send(controller, 'user_activity_resumed', 125700);
  assert.notStrictEqual(wokenDuringMoment, curious);
  assert.equal(wokenDuringMoment.revision, curious.revision + 1);
  assert.equal(calls, callsBeforeHiddenWake + 1);

  const repeatDuringMoment = send(controller, 'user_activity_resumed', 125800);
  assert.strictEqual(repeatDuringMoment, wokenDuringMoment);
  assert.equal(repeatDuringMoment.revision, wokenDuringMoment.revision);
  assert.equal(calls, callsBeforeHiddenWake + 1);
  assert.equal(controller.advance(127600).visualState, 'idle');
});

test('session recovery timer is not cancelled or recreated by no-op user_activity_resumed during active states', () => {
  let now = 0;
  let serial = 0;
  let scheduleCount = 0;
  let cancelCount = 0;
  const session = createCharacterSession({
    now: () => now,
    schedule: () => {
      scheduleCount++;
      return ++serial;
    },
    cancel: () => {
      cancelCount++;
    },
  });

  // Thinking
  session.emit({ type: 'ai_thinking_start', requestId: 'a' });
  let schedules = scheduleCount;
  let cancels = cancelCount;
  let revision = session.source.getSnapshot().revision;
  now = 50;
  session.emit({ type: 'user_activity_resumed' });
  assert.equal(session.source.getSnapshot().revision, revision);
  assert.equal(scheduleCount, schedules);
  assert.equal(cancelCount, cancels);

  // Speaking
  now = 100;
  session.emit({ type: 'ai_response_start', requestId: 'a' });
  schedules = scheduleCount;
  cancels = cancelCount;
  revision = session.source.getSnapshot().revision;
  now = 150;
  session.emit({ type: 'user_activity_resumed' });
  now = 200;
  session.emit({ type: 'user_activity_resumed' });
  assert.equal(session.source.getSnapshot().revision, revision);
  assert.equal(scheduleCount, schedules);
  assert.equal(cancelCount, cancels);

  // Interacting
  now = 2300;
  session.emit({ type: 'ai_response_end', requestId: 'a' });
  now = 2400;
  session.emit({ type: 'user_interaction_started' });
  schedules = scheduleCount;
  cancels = cancelCount;
  revision = session.source.getSnapshot().revision;
  now = 2450;
  session.emit({ type: 'user_activity_resumed' });
  assert.equal(session.source.getSnapshot().revision, revision);
  assert.equal(scheduleCount, schedules);
  assert.equal(cancelCount, cancels);

  session.dispose();
});

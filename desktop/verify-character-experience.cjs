const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '../lib/character');
const cache = new Map();
function load(filename) {
  if (cache.has(filename)) return cache.get(filename);
  const exports = {};
  cache.set(filename, exports);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInThisContext(`(function(exports, require) {\n${source}\n})`, { filename })(exports, name => {
    if (name.endsWith('.png?url')) return { __esModule: true, default: path.basename(name) };
    assert(name.startsWith('.'), 'experience has no business/runtime dependencies');
    const target = path.resolve(path.dirname(filename), name);
    const repo = path.resolve(__dirname, '..');
    const resolved = fs.existsSync(target + '.ts') ? target + '.ts' : path.join(target, 'index.ts');
    const relative = path.relative(repo, resolved).split(path.sep).join('/');
    assert(/^(lib\/character\/|modules\/character\/|application\/composition\/character-)/.test(relative), 'Character dependencies stay within published compatibility paths');
    return load(resolved);
  });
  return exports;
}
const { createCharacterEventChannel, bindCharacterTimeContext } = load(path.join(root, 'character-events.ts'));
const { bridgeCharacterEvent } = load(path.join(root, 'character-event-bridge.ts'));
const { resolveCharacterTimePeriod } = load(path.join(root, 'character-experience.ts'));
const { resolveCharacterRenderModel, resolveCharacterPresentationFrame } = load(path.join(root, 'presentation/render-model.ts'));
function fixture(initial = 0) {
  let now = initial, id = 0;
  const timers = new Map();
  const clock = { now: () => now,
    schedule: (callback, delay) => { timers.set(++id, { callback, at: now + delay, active: true }); return id; },
    cancel: handle => { timers.get(handle).active = false; },
  };
  const channel = createCharacterEventChannel(clock);
  return { channel, timers,
    emit: (type, requestId) => channel.emit({ type, ...(requestId ? { requestId } : {}) }),
    state: () => channel.source.getSnapshot(), model: () => resolveCharacterRenderModel(channel.source.getSnapshot()),
    advance(time) {
      now = time;
      for (const timer of timers.values()) if (timer.active && timer.at <= now) { timer.active = false; timer.callback(); }
    },
    pending: () => [...timers.values()].filter(timer => timer.active),
  };
}

test('hover idle decorates frozen presentation, leave restores without mood or animation replay', () => {
  const rig = fixture();
  const initial = rig.model(), frame = resolveCharacterPresentationFrame(null, initial);
  rig.emit('user_hover_character');
  const hover = rig.model();
  assert.equal(hover.interactionState, 'hovered');
  assert.equal(hover.attentionLevel, 1);
  assert.equal(hover.mood, 'neutral');
  assert.equal(hover.state, 'idle');
  assert.equal(hover.motionIdentity, initial.motionIdentity);
  assert.equal(hover.visualIdentity, initial.visualIdentity);
  assert.strictEqual(resolveCharacterPresentationFrame(frame, hover), frame);
  rig.emit('user_leave_character');
  assert.equal(rig.model().attentionLevel, 0);
  assert.equal(rig.model().interactionState, 'none');
  assert.equal(rig.model().motionIdentity, initial.motionIdentity);
  assert(Object.isFrozen(rig.state().experience));
  assert.throws(() => { 'use strict'; rig.state().experience.timeContext = 'evening'; }, TypeError);
});

test('hover cannot replace AI/feedback/sleep; click still wakes sleepy to curious', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'a'); rig.emit('user_hover_character');
  assert.equal(rig.model().attentionLevel, 0);
  assert.equal(rig.model().motionPreset, 'thinking');
  rig.emit('planning_success', 'a'); rig.emit('response_start', 'a'); rig.emit('response_end', 'a');
  assert.equal(rig.model().motionPreset, 'happy');
  assert.equal(rig.model().attentionLevel, 0);
  rig.advance(4000); rig.advance(64000);
  assert.equal(rig.model().state, 'sleepy');
  rig.emit('user_hover_character');
  assert.equal(rig.model().state, 'sleepy');
  rig.emit('user_clicked_character');
  assert.equal(rig.model().state, 'curious');
  assert.equal(rig.model().transition.waking, true);
});

test('system_ready plays one idle introduction then restores idle motion', () => {
  const rig = fixture(100);
  rig.emit('system_ready');
  assert.equal(rig.state().mood, 'neutral');
  assert.equal(rig.model().state, 'idle');
  assert.equal(rig.model().motionPreset, 'curious');
  assert.equal(rig.state().nextUpdateAt, 1000);
  const active = rig.state();
  rig.emit('system_ready');
  assert.strictEqual(rig.state(), active);
  rig.advance(999); assert(rig.model().startupActive);
  rig.advance(1000); assert(!rig.model().startupActive);
  assert.equal(rig.model().motionPreset, 'idle');
  const finished = rig.state();
  rig.emit('system_ready'); assert.strictEqual(rig.state(), finished);
});

test('ready during thinking is consumed and never queued; AI also cancels an active welcome', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'a'); rig.emit('system_ready');
  assert.equal(rig.model().motionPreset, 'thinking'); assert(!rig.model().startupActive);
  rig.emit('response_start', 'a'); rig.emit('response_end', 'a'); rig.emit('system_ready');
  assert.equal(rig.model().motionPreset, 'idle');
  const next = fixture();
  next.emit('system_ready'); next.emit('thinking_start', 'a');
  assert(!next.model().startupActive);
  next.advance(900); assert.equal(next.model().motionPreset, 'thinking');
});

test('startup yields to input/hover/click/feedback and does not replay late', () => {
  for (const type of ['user_hover_character', 'input_started', 'user_clicked_character', 'planning_success']) {
    const rig = fixture(); rig.emit('system_ready'); rig.emit(type);
    assert(!rig.model().startupActive, type);
  }
  const typing = fixture(); typing.emit('input_started'); typing.emit('system_ready'); typing.emit('input_ended');
  assert.equal(typing.model().motionPreset, 'idle');
  const late = fixture(); late.advance(10001); late.emit('system_ready');
  assert(!late.model().startupActive);
});

test('evening provides sleepy tendency while mood remains neutral; morning/daytime restore presets', () => {
  const rig = fixture(); rig.emit('evening_period');
  assert.equal(rig.model().timeContext, 'evening');
  assert.equal(rig.model().motionPreset, 'idle-evening');
  assert.equal(rig.model().state, 'idle'); assert.equal(rig.model().mood, 'neutral');
  assert.equal(rig.model().assetKey, 'main-neutral');
  assert.equal(rig.state().nextUpdateAt, 15000, 'time hints cannot alter idle lifecycle');
  rig.emit('morning_period'); assert.equal(rig.model().motionPreset, 'idle-morning');
  rig.emit('daytime_period'); assert.equal(rig.model().motionPreset, 'idle');
});

test('time hints stay below thinking, speaking, success, click and sleepy', () => {
  const rig = fixture(); rig.emit('thinking_start', 'a'); rig.emit('evening_period');
  assert.equal(rig.model().motionPreset, 'thinking');
  rig.emit('planning_success', 'a'); rig.emit('response_start', 'a');
  assert.equal(rig.model().motionPreset, 'speaking');
  rig.emit('response_end', 'a'); assert.equal(rig.model().motionPreset, 'happy');
  rig.advance(4000); assert.equal(rig.model().motionPreset, 'idle-evening');
  rig.emit('user_clicked_character'); assert.equal(rig.model().motionPreset, 'curious');
  rig.advance(6000); rig.advance(66000); rig.emit('morning_period');
  assert.equal(rig.model().motionPreset, 'sleepy');
});

test('thinking exact 10s/30s boundaries change motion only, with no polling after 30s', () => {
  const rig = fixture(100); rig.emit('thinking_start', 'a');
  const transition = rig.state().transition;
  assert.equal(rig.state().nextUpdateAt, 10100);
  rig.advance(10099); assert.equal(rig.model().motionPreset, 'thinking');
  rig.advance(10100); assert.equal(rig.model().motionPreset, 'thinking-waiting');
  const waiting = rig.model();
  rig.advance(20100); assert.equal(rig.model().motionIdentity, waiting.motionIdentity);
  rig.advance(30099); assert.equal(rig.model().thinkingStage, 'waiting');
  rig.advance(30100); assert.equal(rig.model().motionPreset, 'thinking-reassuring');
  assert.equal(rig.model().mood, 'thinking'); assert.strictEqual(rig.state().transition, transition);
  assert.equal(rig.state().nextUpdateAt, null); assert.equal(rig.pending().length, 0);
  rig.advance(120100); assert.equal(rig.model().state, 'thinking');
});

test('reply/failure clear processing stage; duplicate and stale requests cannot rewind it', () => {
  const rig = fixture(); rig.emit('thinking_start', 'a'); rig.advance(10000);
  rig.emit('thinking_start', 'a'); assert.equal(rig.model().thinkingStage, 'waiting');
  rig.emit('thinking_start', 'b'); assert.equal(rig.model().thinkingStage, 'normal');
  rig.emit('response_start', 'a'); assert.equal(rig.model().thinkingStage, 'normal');
  rig.advance(20000); assert.equal(rig.model().thinkingStage, 'waiting');
  rig.emit('response_start', 'b'); assert.equal(rig.model().thinkingStage, 'none');
  rig.emit('response_end', 'b'); assert.equal(rig.model().motionPreset, 'idle');
  rig.emit('thinking_start', 'c'); rig.advance(50000); rig.emit('request_failed', 'c');
  assert.equal(rig.model().thinkingStage, 'none'); assert.equal(rig.model().state, 'surprised');
});

test('canceled processing/welcome timers cannot mutate new requests or disposed owners', () => {
  const rig = fixture(); rig.emit('system_ready'); const welcome = rig.pending()[0];
  rig.emit('thinking_start', 'a'); const waiting = rig.pending()[0];
  rig.emit('thinking_start', 'b'); const current = rig.state();
  welcome.callback(); waiting.callback(); assert.strictEqual(rig.state(), current);
  const pending = rig.pending()[0]; rig.channel.dispose(); pending.callback();
  assert.equal(rig.pending().length, 0);
});

test('local time periods cross 06/12/18 and midnight without frequent polling', () => {
  for (const [hour, context, next] of [[5, 'evening', 6], [6, 'morning', 12], [11, 'morning', 12], [12, 'daytime', 18], [17, 'daytime', 18], [18, 'evening', 30], [23, 'evening', 30]]) {
    const period = resolveCharacterTimePeriod(new Date(2030, 0, 1, hour));
    assert.equal(period.context, context); assert.equal(period.nextInMs, (next - hour) * 3600000);
  }
  assert.equal(resolveCharacterTimePeriod(new Date(2030, 0, 1, 11, 59, 59, 999)).nextInMs, 1);
});

test('time observer deduplicates, refreshes after resume and cleans its timer/listeners', () => {
  const target = new EventTarget(); target.document = new EventTarget(); target.document.visibilityState = 'visible';
  let now = new Date(2030, 0, 1, 11), id = 0;
  const calls = [], timers = new Map();
  const stop = bindCharacterTimeContext({ emit: event => calls.push(event.type) }, target, {
    now: () => now,
    schedule: (callback, delay) => { timers.set(++id, { callback, delay, active: true }); return id; },
    cancel: handle => { timers.get(handle).active = false; },
  });
  assert.deepEqual(calls, ['morning_period']); assert.equal(timers.get(1).delay, 3600000);
  target.dispatchEvent(new Event('focus')); assert.equal(calls.length, 1);
  now = new Date(2030, 0, 1, 18); target.document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(calls, ['morning_period', 'evening_period']);
  now = new Date(2030, 0, 2, 6);
  [...timers.values()].find(timer => timer.active).callback();
  assert.deepEqual(calls, ['morning_period', 'evening_period', 'morning_period']);
  const late = [...timers.values()].find(timer => timer.active); stop();
  late.callback(); target.dispatchEvent(new Event('focus'));
  assert.equal(calls.length, 3); assert(![...timers.values()].some(timer => timer.active));
});

test('all new application signals translate through the existing bridge', () => {
  for (const type of ['user_hover_character', 'user_leave_character', 'system_ready', 'morning_period', 'daytime_period', 'evening_period']) {
    assert.deepEqual(bridgeCharacterEvent({ type }), { type });
  }
});

test('host startup waits for hydration and fires once, then releases its activity bindings', () => {
  const root = path.resolve(__dirname, '..');
  const filename = path.join(root, 'application/composition/use-character.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let host;
  const ref = { current: false }, effects = [], seen = [];
  const rendered = [];
  const fakeSession = { source: {}, dispose: () => { seen.push('dispose'); } };
  const imports = {
    react: {
      useRef: () => ref,
      useState: factory => [host ??= factory()],
      useEffect: fn => effects.push(fn),
      useSyncExternalStore: (_subscribe, snapshot) => { rendered.push(snapshot()); return snapshot(); },
    },
    '../../modules/character': {
      createCharacterSession: () => fakeSession,
      bindCharacterActivity: () => () => seen.push('activity cleaned'),
      bindCharacterTimeContext: () => () => seen.push('clock cleaned'),
      emitCharacterEvent: (_channel, event) => seen.push(event.type),
    },
    './character-reaction': { createCharacterReaction: () => ({}) },
  };
  const context = { exports: {}, window: {}, require: name => imports[name] };
  vm.runInNewContext(code, context, { filename });
  context.exports.useCharacter(false, false);
  const cleanup = effects[0]();
  effects[1]();
  assert.deepEqual(seen, []);
  assert.equal(rendered[0], null);
  effects.length = 0;
  context.exports.useCharacter(true, false);
  effects[1]();
  effects[1]();
  assert.equal(rendered[1], fakeSession.source);
  assert.deepEqual(seen, ['system_ready']);
  cleanup();
  assert.deepEqual(seen, ['system_ready', 'activity cleaned', 'clock cleaned', 'dispose']);
});

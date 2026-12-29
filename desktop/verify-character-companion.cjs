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
    assert(name.startsWith('.'), 'companion has no business/runtime imports');
    const target = path.resolve(path.dirname(filename), name);
    const repo = path.resolve(__dirname, '..');
    const resolved = fs.existsSync(target + '.ts') ? target + '.ts' : path.join(target, 'index.ts');
    const relative = path.relative(repo, resolved).split(path.sep).join('/');
    assert(/^(lib\/character\/|modules\/character\/|application\/composition\/character-)/.test(relative), 'Character dependencies stay within published compatibility paths');
    return load(resolved);
  });
  return exports;
}
const { createCharacterEventChannel } = load(path.join(root, 'character-events.ts'));
const { bridgeCharacterEvent } = load(path.join(root, 'character-event-bridge.ts'));
const { hasCharacterEmpathyCue } = load(path.join(root, 'character-conversation.ts'));
const { resolveCharacterRenderModel, resolveCharacterPresentationFrame } = load(path.join(root, 'presentation/render-model.ts'));
const { CHARACTER_ASSETS } = load(path.join(root, 'presentation/asset-registry.ts'));
function fixture() {
  let now = 0, id = 0;
  const timers = new Map();
  const channel = createCharacterEventChannel({ now: () => now,
    schedule: (callback, delay) => { timers.set(++id, { callback, at: now + delay, active: true }); return id; },
    cancel: handle => { timers.get(handle).active = false; },
  });
  return { channel,
    emit: (type, requestId = 'a') => channel.emit({ type, requestId }),
    receive: (text = '帮我安排明天', requestId = 'a') => channel.emit({ type: 'user_message_received', requestId, text }),
    state: () => channel.source.getSnapshot(), model: () => resolveCharacterRenderModel(channel.source.getSnapshot()),
    advance(time) {
      now = time;
      for (const timer of timers.values()) if (timer.active && timer.at <= now) { timer.active = false; timer.callback(); }
    },
    pending: () => [...timers.values()].filter(timer => timer.active),
  };
}

test('received → listening → processing → answering → idle keeps actual AI state authoritative', () => {
  const rig = fixture(); assert.equal(rig.model().state, 'idle');
  rig.receive(); assert.equal(rig.model().conversationPhase, 'listening');
  assert.equal(rig.state().mood, 'neutral');
  rig.emit('thinking_start');
  assert.equal(rig.state().activity, 'thinking', 'request starts immediately during listening pose');
  assert.equal(rig.model().state, 'listening');
  assert.equal(rig.model().semanticState, 'thinking');
  assert.equal(rig.model().motionPreset, 'conversation-listening');
  rig.advance(359); assert.equal(rig.model().conversationPhase, 'listening');
  rig.advance(360); assert.equal(rig.model().conversationPhase, 'processing');
  assert.equal(rig.model().state, 'thinking');
  rig.emit('response_start'); assert.equal(rig.model().conversationPhase, 'answering');
  assert.equal(rig.model().motionPreset, 'conversation-answering');
  assert.equal(rig.model().state, 'speaking');
  rig.advance(2560); assert.equal(rig.model().state, 'idle');
  assert.equal(rig.model().conversationPhase, 'none');
});

test('fast reply remains available immediately; listening deadline cannot end speaking early', () => {
  const rig = fixture(); rig.receive(); rig.emit('thinking_start');
  rig.advance(10); rig.emit('response_start');
  const listening = rig.model();
  assert.equal(rig.state().activity, 'speaking'); assert.equal(listening.conversationPhase, 'listening');
  rig.advance(260); assert.equal(rig.state().activity, 'speaking');
  assert.equal(rig.model().motionIdentity, listening.motionIdentity, 'countdown cannot replay listening');
  rig.advance(360); assert.equal(rig.model().conversationPhase, 'answering');
  assert.equal(rig.state().remainingDuration, 1850);
  rig.advance(2209); assert.equal(rig.state().activity, 'speaking');
  rig.advance(2210); assert.equal(rig.model().state, 'idle');
});

test('early failure or end cancels pending listening instead of replaying it', () => {
  for (const ending of ['request_failed', 'response_end']) {
    const rig = fixture(); rig.receive('我压力很大'); rig.emit('thinking_start');
    if (ending === 'response_end') rig.emit('response_start');
    rig.emit(ending); rig.advance(360);
    assert.equal(rig.model().conversationPhase, 'none');
    assert.equal(rig.model().empathyActive, false);
    assert.notEqual(rig.state().activity, 'thinking');
  }
});

test('long thinking uses original 10s/30s thresholds without starting from listening expiry', () => {
  const rig = fixture(); rig.receive('我忙不过来'); rig.emit('thinking_start');
  rig.advance(360); assert.equal(rig.model().motionPreset, 'thinking');
  assert.equal(rig.model().assetKey, 'thinking'); assert.equal(rig.model().empathyActive, false);
  rig.advance(9999); assert.equal(rig.model().motionPreset, 'thinking');
  rig.advance(10000); assert.equal(rig.model().motionPreset, 'thinking-waiting');
  rig.advance(30000); assert.equal(rig.model().motionPreset, 'thinking-reassuring');
  assert.equal(rig.state().mood, 'thinking'); assert.equal(rig.pending().length, 0);
  rig.emit('response_start'); assert.equal(rig.model().empathyActive, true);
  assert.equal(rig.model().thinkingStage, 'none');
  rig.emit('response_end'); assert.equal(rig.model().empathyActive, false);
});

test('conversation follows actual visible targets with bounded 200ms gentle transitions', () => {
  const rig = fixture(); let frame = resolveCharacterPresentationFrame(null, rig.model());
  for (const act of [() => rig.receive(), () => { rig.emit('thinking_start'); rig.advance(360); },
    () => rig.emit('response_start'), () => rig.emit('response_end')]) {
    const previous = frame.current;
    act(); frame = resolveCharacterPresentationFrame(frame, rig.model());
    assert.strictEqual(frame.previous, previous);
    assert.equal(frame.transition.durationMs, 200);
    assert.equal(frame.transition.fromAssetKey, previous.assetKey);
  }
  assert.equal(frame.current.state, 'idle');
});

test('click adds attention → curious sequence, preserves cooldown and restores idle', () => {
  const rig = fixture(); rig.emit('user_clicked_character');
  assert.equal(rig.model().interactionSequence, 'attention-curious');
  assert.equal(rig.model().state, 'curious');
  const initial = rig.model();
  rig.advance(500); rig.emit('user_clicked_character');
  assert.equal(rig.model().motionIdentity, initial.motionIdentity);
  rig.advance(2000); assert.equal(rig.model().state, 'idle');
  assert.equal(rig.model().interactionSequence, 'none');
  rig.advance(62000); assert.equal(rig.model().state, 'sleepy');
  rig.emit('user_clicked_character'); assert(rig.model().transition.waking);
  assert.equal(rig.model().interactionSequence, 'attention-curious');
});

test('click decoration cannot replace AI or accepted planning success feedback', () => {
  const rig = fixture(); rig.receive(); rig.emit('thinking_start'); rig.emit('user_clicked_character');
  assert.equal(rig.model().interactionSequence, 'none');
  rig.emit('planning_success'); rig.emit('response_start'); rig.emit('response_end');
  assert.equal(rig.model().motionPreset, 'happy');
  rig.emit('user_clicked_character'); assert.equal(rig.model().motionPreset, 'happy');
  rig.advance(4000); assert.equal(rig.model().state, 'idle');
});

test('explicit stress/confusion/difficulty cues stay local and avoid common neutral/negated phrases', () => {
  for (const text of ['我压力很大', '事情一团乱，不知道怎么安排', '今天做不完了', '我好累', '安排起来很困难']) assert(hasCharacterEmpathyCue(text), text);
  for (const text of ['帮我安排明天复习', '运行压力测试', '计算混乱度', '我没有压力', '我不累', '记录困难关卡的完成时间']) assert(!hasCharacterEmpathyCue(text), text);
  const translated = bridgeCharacterEvent({ type: 'user_message_received', requestId: 'a', text: '我压力很大' });
  assert.deepEqual(translated, { type: 'user_message_received', requestId: 'a', empathy: true });
  assert(!('text' in translated));
});

test('empathy reuses portrait + preset; optional dedicated registry entry replaces fallback', () => {
  const rig = fixture(); rig.receive('我压力很大'); rig.emit('thinking_start');
  const model = rig.model();
  assert(model.empathyActive); assert(model.empathyAssetFallback);
  assert.equal(model.assetKey, 'main-neutral'); assert.equal(model.motionPreset, 'empathy');
  assert.equal(rig.state().mood, 'thinking', 'empathy does not introduce a mood');
  const dedicated = Object.freeze({ ...CHARACTER_ASSETS['main-neutral'], key: 'empathy' });
  const withArtwork = resolveCharacterRenderModel(rig.state(), { registry: { ...CHARACTER_ASSETS, empathy: dedicated } });
  assert.equal(withArtwork.assetKey, 'empathy'); assert.equal(withArtwork.empathyAssetFallback, false);
  assert.equal(withArtwork.motionPreset, 'empathy');
});

test('empathy ends with the request and cannot leak into feedback, idle or the next neutral message', () => {
  const rig = fixture(); rig.receive('我好累'); rig.emit('thinking_start'); rig.advance(360);
  rig.emit('planning_success'); rig.emit('response_start'); assert(rig.model().empathyActive);
  rig.emit('response_end'); assert.equal(rig.model().state, 'happy'); assert(!rig.model().empathyActive);
  rig.advance(4000); assert.equal(rig.state().experience.conversation.empathy, false);
  rig.receive('帮我安排明天', 'b'); rig.emit('thinking_start', 'b');
  assert.equal(rig.model().motionPreset, 'conversation-listening'); assert(!rig.model().empathyActive);
});

test('stale and duplicate conversation events cannot rewind phases or alter a newer request', () => {
  const rig = fixture(); rig.receive(); rig.emit('thinking_start'); rig.advance(200);
  rig.receive(); rig.emit('character_listening');
  rig.advance(360); assert.equal(rig.model().conversationPhase, 'processing');
  rig.emit('character_listening'); assert.equal(rig.model().conversationPhase, 'processing');
  rig.emit('response_start'); rig.emit('character_processing'); assert.equal(rig.model().conversationPhase, 'answering');
  rig.receive('我压力很大', 'b'); rig.emit('thinking_start', 'b');
  rig.emit('character_answering', 'a'); rig.emit('character_processing', 'a'); rig.emit('character_listening', 'a');
  assert.equal(rig.state().experience.conversation.requestId, 'b');
  assert.equal(rig.model().conversationPhase, 'listening');
  rig.advance(720); assert.equal(rig.model().conversationPhase, 'processing');
});

test('legacy AI entry and orphaned presentation signals cannot create a fake request', () => {
  const rig = fixture();
  for (const type of ['character_listening', 'character_processing', 'character_answering']) rig.emit(type);
  assert.equal(rig.model().state, 'idle');
  rig.emit('thinking_start'); assert.equal(rig.model().state, 'thinking');
  assert.equal(rig.model().conversationPhase, 'none');
  rig.emit('response_start'); assert.equal(rig.model().state, 'speaking');
  rig.emit('response_end');
  rig.receive(); rig.advance(360); assert.equal(rig.model().conversationPhase, 'none', 'unstarted request cannot leave a listening pose stuck');
});

test('conversation snapshot is frozen, contains no message text and disposes stale timers', () => {
  const rig = fixture(); rig.receive('我压力很大，敏感日程'); rig.emit('thinking_start');
  const snapshot = rig.state();
  assert(Object.isFrozen(snapshot.experience.conversation));
  assert(!JSON.stringify(snapshot).includes('敏感日程'));
  assert.throws(() => { 'use strict'; snapshot.experience.conversation.empathy = false; }, TypeError);
  const pending = rig.pending()[0]; rig.channel.dispose(); pending.callback();
  assert.strictEqual(rig.state(), snapshot); assert.equal(rig.pending().length, 0);
});

test('new turn interrupting thinking preserves listening → processing → answering and empathy while rejecting stale requests', () => {
  const rig = fixture();
  rig.receive('帮我安排明天', 'a'); rig.emit('thinking_start', 'a');
  rig.advance(360);
  assert.equal(rig.model().conversationPhase, 'processing');
  assert.equal(rig.model().empathyActive, false);

  rig.receive('我压力很大', 'b'); rig.emit('thinking_start', 'b');
  assert.equal(rig.state().activity, 'thinking');
  assert.equal(rig.state().experience.conversation.requestId, 'b');
  assert.equal(rig.model().conversationPhase, 'listening');
  assert.equal(rig.model().state, 'listening');
  assert.equal(rig.model().semanticState, 'thinking');
  assert.equal(rig.model().empathyActive, true);
  assert.equal(rig.model().motionPreset, 'empathy');

  rig.receive('普通消息', 'a');
  rig.emit('thinking_start', 'a');
  rig.emit('character_listening', 'a');
  rig.emit('character_processing', 'a');
  rig.emit('character_answering', 'a');
  rig.emit('response_start', 'a');
  rig.emit('request_failed', 'a');
  assert.equal(rig.state().activity, 'thinking');
  assert.equal(rig.state().experience.conversation.requestId, 'b');
  assert.equal(rig.model().conversationPhase, 'listening');
  assert.equal(rig.model().empathyActive, true);

  rig.advance(719);
  assert.equal(rig.model().conversationPhase, 'listening');
  assert.equal(rig.model().empathyActive, true);
  rig.advance(720);
  assert.equal(rig.model().conversationPhase, 'processing');
  assert.equal(rig.model().state, 'thinking');
  assert.equal(rig.model().empathyActive, false);

  rig.emit('response_start', 'b');
  assert.equal(rig.state().activity, 'speaking');
  assert.equal(rig.model().conversationPhase, 'answering');
  assert.equal(rig.model().empathyActive, true);
  assert.equal(rig.model().motionPreset, 'empathy');
  rig.receive('普通消息', 'a');
  assert.equal(rig.state().experience.conversation.requestId, 'b');
  assert.equal(rig.model().empathyActive, true);

  rig.emit('response_end', 'b');
  assert.equal(rig.model().state, 'idle');
  assert.equal(rig.model().conversationPhase, 'none');
  assert.equal(rig.model().empathyActive, false);
  rig.receive('迟到旧消息', 'a');
  assert.equal(rig.model().conversationPhase, 'none', 'superseded request cannot revive listening after idle');
  rig.receive('新消息', 'c'); rig.emit('thinking_start', 'c');
  rig.receive('已结束旧消息', 'b');
  assert.equal(rig.state().experience.conversation.requestId, 'c');

  const early = fixture();
  early.receive('我好累', 'a'); early.emit('thinking_start', 'a');
  early.advance(100);
  early.receive('帮我安排明天', 'b'); early.emit('thinking_start', 'b');
  assert.equal(early.state().experience.conversation.requestId, 'b');
  assert.equal(early.model().conversationPhase, 'listening');
  assert.equal(early.model().empathyActive, false);
  early.advance(360);
  assert.equal(early.model().conversationPhase, 'listening', 'superseded request listening deadline cannot cut new turn short');
  early.advance(460);
  assert.equal(early.model().conversationPhase, 'processing');
});

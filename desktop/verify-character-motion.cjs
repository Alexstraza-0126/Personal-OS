const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '../lib/character');
const cache = new Map();
const imageFiles = new Map();
function load(filename) {
  if (cache.has(filename)) return cache.get(filename);
  const exports = {};
  cache.set(filename, exports);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInThisContext(`(function(exports, require) {\n${source}\n})`, { filename })(exports, name => {
    if (name.endsWith('.png?url')) {
      const imagePath = path.resolve(path.dirname(filename), name.slice(0, -4));
      assert(fs.existsSync(imagePath), 'every registry import must name an existing asset');
      imageFiles.set(path.basename(imagePath), imagePath);
      return { __esModule: true, default: path.basename(imagePath) };
    }
    assert(name.startsWith('.'), 'motion modules must not import business/runtime dependencies');
    const target = path.resolve(path.dirname(filename), name);
    const repo = path.resolve(__dirname, '..');
    const resolved = fs.existsSync(target + '.ts') ? target + '.ts' : path.join(target, 'index.ts');
    const relative = path.relative(repo, resolved).split(path.sep).join('/');
    assert(/^(lib\/character\/|modules\/character\/|application\/composition\/character-)/.test(relative), 'Character dependencies stay within published compatibility paths');
    return load(resolved);
  });
  return exports;
}
const { CHARACTER_ASSETS, resolveCharacterAsset } = load(path.join(root, 'presentation/asset-registry.ts'));
const { CHARACTER_MOTION_PRESETS, resolveCharacterMotion } = load(path.join(root, 'presentation/motion-presets.ts'));
const { resolveCharacterTransition } = load(path.join(root, 'presentation/transition-resolver.ts'));
const { resolveCharacterRenderModel, resolveCharacterPresentationFrame } = load(path.join(root, 'presentation/render-model.ts'));
const { CharacterLifeController } = load(path.join(root, 'character-controller.ts'));
const emit = (controller, type, now, requestId) => controller.dispatch({ type, ...(requestId ? { requestId } : {}) }, now);
const model = controller => resolveCharacterRenderModel(controller.getSnapshot());

test('asset registry references existing PNGs with correct dimensions; frozen metadata', () => {
  assert(Object.isFrozen(CHARACTER_ASSETS));
  for (const asset of Object.values(CHARACTER_ASSETS)) {
    const bytes = fs.readFileSync(imageFiles.get(asset.url));
    assert.equal(bytes.readUInt32BE(16), asset.width);
    assert.equal(bytes.readUInt32BE(20), asset.height);
    assert(Object.isFrozen(asset));
  }
  assert.equal(resolveCharacterAsset('thinking').key, 'thinking');
  assert.equal(resolveCharacterAsset('neutral').key, 'chat-neutral');
});

test('missing dedicated asset falls back to reusable portrait while preserving motion', () => {
  const controller = new CharacterLifeController();
  emit(controller, 'ai_thinking_start', 0, 'a');
  const fallback = resolveCharacterRenderModel(controller.getSnapshot(), { registry: { 'main-neutral': CHARACTER_ASSETS['main-neutral'] } });
  assert.equal(fallback.assetKey, 'main-neutral');
  assert.equal(fallback.motionPreset, 'thinking');
  assert.equal(fallback.mood, 'thinking');
  assert.equal(fallback.ambientMode, 'off');
  assert.equal(resolveCharacterAsset('sleepy').key, resolveCharacterAsset('idle').key);
  assert.notEqual(resolveCharacterMotion('sleepy').key, resolveCharacterMotion('idle').key);
  assert.throws(() => resolveCharacterAsset('idle', { 'blue-glow': CHARACTER_ASSETS['blue-glow'] }), /portrait fallback/);
});

test('motion presets stay restrained, shareable and immutable', () => {
  assert(Object.isFrozen(CHARACTER_MOTION_PRESETS));
  for (const preset of Object.values(CHARACTER_MOTION_PRESETS)) {
    assert(Object.isFrozen(preset));
    assert(Math.abs(preset.liftPx) <= 4);
    assert(Math.abs(preset.leanDeg) <= .3);
    assert(preset.peakScale >= .998 && preset.peakScale <= 1.008);
  }
  assert(CHARACTER_MOTION_PRESETS.idle.loop);
  assert(CHARACTER_MOTION_PRESETS.sleepy.durationMs > CHARACTER_MOTION_PRESETS.idle.durationMs);
  assert(!CHARACTER_MOTION_PRESETS.celebrating.loop);
});

test('idle animation identity survives revision and remaining-duration changes', () => {
  const controller = new CharacterLifeController();
  const initial = model(controller);
  const frame = resolveCharacterPresentationFrame(null, initial);
  const simulatedTick = resolveCharacterRenderModel(Object.freeze({ ...controller.getSnapshot(), revision: 20, remainingDuration: 250 }));
  assert.equal(initial.motionIdentity, simulatedTick.motionIdentity);
  assert.equal(initial.visualIdentity, simulatedTick.visualIdentity);
  assert.strictEqual(resolveCharacterPresentationFrame(frame, simulatedTick), frame);
  controller.advance(15000);
  const actualIdle = model(controller);
  assert.strictEqual(resolveCharacterPresentationFrame(frame, actualIdle), frame);
});

test('thinking → happy → idle selects previous visible assets and 200ms transitions', () => {
  const controller = new CharacterLifeController();
  let frame = resolveCharacterPresentationFrame(null, model(controller));
  emit(controller, 'ai_thinking_start', 100, 'a');
  frame = resolveCharacterPresentationFrame(frame, model(controller));
  assert.equal(frame.current.assetKey, 'thinking');
  assert.equal(frame.transition.fromAssetKey, 'main-neutral');
  emit(controller, 'planning_success', 200, 'a');
  emit(controller, 'ai_response_end', 300, 'a');
  frame = resolveCharacterPresentationFrame(frame, model(controller));
  assert.equal(frame.current.state, 'happy');
  assert.equal(frame.previous.assetKey, 'thinking');
  assert.equal(frame.current.assetKey, 'interaction');
  assert.equal(frame.transition.durationMs, 200);
  controller.advance(4300);
  frame = resolveCharacterPresentationFrame(frame, model(controller));
  assert.equal(frame.current.state, 'idle');
  assert.equal(frame.previous.assetKey, 'interaction');
  assert.equal(frame.current.assetKey, 'main-neutral');
  assert.equal(frame.transition.currentState, 'idle');
});

test('sleepy click becomes curious with wake transition before acknowledgement', () => {
  const controller = new CharacterLifeController();
  controller.advance(60000);
  const sleeping = resolveCharacterPresentationFrame(null, model(controller));
  emit(controller, 'user_clicked_character', 60000);
  const awake = resolveCharacterPresentationFrame(sleeping, model(controller));
  assert.equal(awake.current.state, 'curious');
  assert.equal(awake.current.motionPreset, 'curious');
  assert.equal(awake.current.remainingDuration, 2000);
  assert(awake.transition.waking);
  assert.equal(awake.transition.fromAssetKey, 'main-neutral');
  assert.equal(controller.getSnapshot().mood, 'curious');
});

test('wake survives UI activity → idle → click without changing Controller rules', () => {
  const controller = new CharacterLifeController();
  controller.advance(60000);
  let frame = resolveCharacterPresentationFrame(null, model(controller));
  emit(controller, 'user_activity_resumed', 60010);
  frame = resolveCharacterPresentationFrame(frame, model(controller));
  assert(frame.transition.waking);
  emit(controller, 'user_clicked_character', 60030);
  frame = resolveCharacterPresentationFrame(frame, model(controller));
  assert(frame.transition.waking);
  assert.equal(frame.current.motionPreset, 'curious');
});

test('transition duration clamps to 120–260ms; initial/reduced motion is instant', () => {
  const input = { previousState: 'idle', currentState: 'thinking', fromAssetKey: 'main-neutral', toAssetKey: 'thinking', startedAt: 100 };
  assert.equal(resolveCharacterTransition(input).durationMs, 200);
  assert.equal(resolveCharacterTransition({ ...input, requestedDurationMs: 1 }).durationMs, 120);
  assert.equal(resolveCharacterTransition({ ...input, requestedDurationMs: 999 }).durationMs, 260);
  assert.equal(resolveCharacterTransition({ ...input, requestedDurationMs: NaN }).durationMs, 200);
  assert.equal(resolveCharacterTransition({ ...input, previousState: null }).durationMs, 0);
  assert.equal(resolveCharacterTransition({ ...input, reducedMotion: true }).durationMs, 0);
});

test('ambient toggle is independent and cannot restart the foreground or change mood', () => {
  const controller = new CharacterLifeController();
  const enabled = model(controller);
  assert.equal(enabled.ambientMode, 'soft');
  const frame = resolveCharacterPresentationFrame(null, enabled);
  const disabled = resolveCharacterRenderModel(controller.getSnapshot(), { ambientEnabled: false });
  assert.equal(disabled.ambientMode, 'off');
  assert.equal(disabled.ambientAsset, null);
  assert.strictEqual(resolveCharacterPresentationFrame(frame, disabled), frame);
  assert.equal(enabled.mood, disabled.mood);
  emit(controller, 'ai_thinking_start', 1, 'a');
  assert.equal(model(controller).ambientMode, 'focused');
});

test('countdown cannot replay a one-shot motion; accepted new reaction can replay', () => {
  const controller = new CharacterLifeController();
  emit(controller, 'user_clicked_character', 0);
  const initial = model(controller);
  const frame = resolveCharacterPresentationFrame(null, initial);
  controller.advance(250);
  assert.strictEqual(resolveCharacterPresentationFrame(frame, model(controller)), frame);
  emit(controller, 'user_clicked_character', 800);
  const replay = model(controller);
  assert.notEqual(replay.motionIdentity, initial.motionIdentity);
  assert.equal(replay.assetKey, initial.assetKey);
  assert.notStrictEqual(resolveCharacterPresentationFrame(frame, replay), frame);
});

test('rapid chained transitions keep only two layers and use the last rendered target', () => {
  const controller = new CharacterLifeController();
  let frame = resolveCharacterPresentationFrame(null, model(controller));
  emit(controller, 'ai_thinking_start', 10, 'a');
  frame = resolveCharacterPresentationFrame(frame, model(controller));
  emit(controller, 'ai_response_start', 20, 'a');
  frame = resolveCharacterPresentationFrame(frame, model(controller));
  assert.equal(frame.previous.state, 'thinking');
  assert.equal(frame.current.state, 'speaking');
  assert(!('previous' in frame.previous));
  assert(Object.isFrozen(frame));
  assert(Object.isFrozen(frame.transition));
});

test('AI priority and planning success priority remain owned by Controller', () => {
  const controller = new CharacterLifeController();
  emit(controller, 'ai_thinking_start', 0, 'a');
  emit(controller, 'user_clicked_character', 100);
  assert.equal(model(controller).motionPreset, 'thinking');
  emit(controller, 'planning_success', 200, 'a');
  assert.equal(model(controller).state, 'thinking');
  emit(controller, 'ai_response_end', 300, 'a');
  emit(controller, 'user_clicked_character', 400);
  assert.equal(model(controller).state, 'happy');
});

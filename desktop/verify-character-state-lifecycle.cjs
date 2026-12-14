const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const cache = new Map();
function load(filename) {
  if (cache.has(filename)) return cache.get(filename);
  const exports = {};
  cache.set(filename, exports);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports, require) {\n${source}\n})`, { filename })(exports, name => {
    assert(name.startsWith('.'), 'state lifecycle has no external runtime dependency');
    const target = path.resolve(path.dirname(filename), name);
    const repo = path.resolve(__dirname, '..');
    const resolved = fs.existsSync(target + '.ts') ? target + '.ts' : path.join(target, 'index.ts');
    const relative = path.relative(repo, resolved).split(path.sep).join('/');
    assert(/^(lib\/character\/|modules\/character\/|application\/composition\/character-)/.test(relative), 'Character dependencies stay within published compatibility paths');
    return load(resolved);
  });
  return exports;
}
const { CharacterLifeController } = load(path.resolve(__dirname, '../lib/character/character-controller.ts'));
const { createCharacterEventChannel, bindCharacterActivity } = load(path.resolve(__dirname, '../lib/character/character-events.ts'));

function fixture() {
  let now = 0;
  let serial = 0;
  const timers = new Map();
  const clock = {
    now: () => now,
    schedule: (callback, delay) => { timers.set(++serial, { callback, at: now + delay, active: true }); return serial; },
    cancel: handle => { timers.get(handle).active = false; },
  };
  const channel = createCharacterEventChannel(clock);
  return {
    channel, clock,
    emit: (type, requestId) => channel.emit({ type, ...(requestId ? { requestId } : {}) }),
    state: () => channel.source.getSnapshot(),
    advance: target => {
      assert(target >= now);
      for (;;) {
        const next = [...timers.values()].filter(timer => timer.active && timer.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.active = false;
        next.callback();
      }
      now = target;
    },
    force: handle => timers.get(handle).callback(),
    latest: () => serial,
    pending: () => [...timers.values()].filter(timer => timer.active).length,
  };
}

test('thinking → happy → idle：AI 未结束不超时，happy 持续4秒', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'a');
  rig.advance(120000);
  assert.equal(rig.state().visualState, 'thinking');
  assert.equal(rig.state().remainingDuration, null);
  assert.equal(rig.pending(), 0);
  rig.emit('planning_success', 'a');
  assert.equal(rig.state().visualState, 'thinking');
  rig.emit('response_end', 'a');
  const happy = rig.state();
  assert.equal(happy.visualState, 'happy');
  assert.equal(happy.previousMood, 'thinking');
  assert.deepEqual(happy.transition, { previousState: 'thinking', currentState: 'happy', startedAt: 120000, durationMs: 300 });
  assert.equal(happy.remainingDuration, 4000);
  rig.advance(123750);
  assert.equal(rig.state().remainingDuration, 250);
  assert.equal(rig.state().visualState, 'happy');
  rig.advance(124000);
  assert.equal(rig.state().visualState, 'idle');
  assert.equal(rig.state().previousMood, 'happy');
  assert.equal(rig.state().transition.previousState, 'happy');
  assert.equal(rig.state().transition.currentState, 'idle');
  assert.equal(rig.state().remainingDuration, null);
  rig.channel.dispose();
});

test('idle → sleepy：短时15秒保持 idle，60秒才进入 sleepy', () => {
  const rig = fixture();
  assert.equal(rig.state().transition, null);
  assert.equal(rig.state().previousMood, null);
  rig.advance(15000);
  assert.equal(rig.state().visualState, 'idle');
  assert.equal(rig.state().transition, null);
  assert.equal(rig.state().nextUpdateAt, 60000);
  rig.advance(59999);
  assert.equal(rig.state().visualState, 'idle');
  rig.advance(60000);
  assert.equal(rig.state().visualState, 'sleepy');
  assert.equal(rig.state().previousMood, 'neutral');
  assert.equal(rig.state().transition.startedAt, 60000);
  assert.equal(rig.pending(), 0);
  rig.channel.dispose();
});

test('点击从 sleepy 恢复 curious，2秒后 idle，重新计算闲置时间', () => {
  const rig = fixture();
  rig.advance(60000);
  rig.emit('user_clicked_character');
  assert.equal(rig.state().visualState, 'curious');
  assert.equal(rig.state().previousMood, 'sleepy');
  assert.equal(rig.state().transition.previousState, 'sleepy');
  assert.equal(rig.state().remainingDuration, 2000);
  rig.advance(62000);
  assert.equal(rig.state().visualState, 'idle');
  rig.advance(121999);
  assert.equal(rig.state().visualState, 'idle');
  rig.advance(122000);
  assert.equal(rig.state().visualState, 'sleepy');
  rig.channel.dispose();
});

test('celebrating 持续5秒，倒计时不改变重播标记或 transition', () => {
  const rig = fixture();
  rig.emit('TaskCompleted');
  const first = rig.state();
  assert.equal(first.remainingDuration, 5000);
  rig.advance(4750);
  assert.equal(rig.state().visualState, 'celebrating');
  assert.equal(rig.state().remainingDuration, 250);
  assert.equal(rig.state().presentationRevision, first.presentationRevision);
  assert.strictEqual(rig.state().transition, first.transition);
  assert.equal(rig.state().previousMood, first.previousMood);
  rig.advance(5000);
  assert.equal(rig.state().visualState, 'idle');
  rig.channel.dispose();
});

test('连续点击重置当前期限，旧恢复回调不解除新 curious', () => {
  const rig = fixture();
  rig.emit('user_clicked_character');
  const oldTimer = rig.latest();
  const oldTransition = rig.state().transition;
  rig.advance(800);
  rig.emit('user_clicked_character');
  const replay = rig.state().presentationRevision;
  assert.strictEqual(rig.state().transition, oldTransition, 'same-state replay is not a new state transition');
  assert.equal(rig.state().nextUpdateAt, 2800);
  rig.force(oldTimer);
  rig.advance(2000);
  assert.equal(rig.state().visualState, 'curious');
  assert.equal(rig.state().presentationRevision, replay);
  rig.advance(2800);
  assert.equal(rig.state().visualState, 'idle');
  rig.channel.dispose();
});

test('活动重置 idle 期限，旧 idle_timeout 无法导致早睡', () => {
  const rig = fixture();
  const oldTimer = rig.latest();
  rig.advance(59000);
  rig.emit('user_activity_resumed');
  rig.force(oldTimer);
  rig.advance(60000);
  rig.emit('idle_timeout');
  assert.equal(rig.state().visualState, 'idle');
  rig.advance(119000);
  assert.equal(rig.state().visualState, 'sleepy');
  rig.channel.dispose();
});

test('AI、输入与短时反馈期间不能进入 sleepy', () => {
  const rig = fixture();
  rig.emit('input_started');
  rig.advance(120000);
  rig.emit('idle_timeout');
  assert.equal(rig.state().visualState, 'listening');
  rig.emit('input_ended');
  rig.advance(179999);
  assert.equal(rig.state().visualState, 'idle');
  rig.emit('thinking_start', 'a');
  rig.advance(300000);
  assert.equal(rig.state().visualState, 'thinking');
  rig.emit('request_failed', 'a');
  rig.advance(301600);
  assert.equal(rig.state().visualState, 'idle');
  rig.advance(361600);
  assert.equal(rig.state().visualState, 'sleepy');
  rig.channel.dispose();
});

test('Snapshot 与嵌套 transition 冻结；拒绝无效时钟，计时更新无负值', () => {
  const controller = new CharacterLifeController(100);
  controller.dispatch({ type: 'planning_success' }, 100);
  const first = controller.getSnapshot();
  assert(Object.isFrozen(first));
  assert(Object.isFrozen(first.transition));
  assert.throws(() => controller.advance(99), RangeError);
  assert.strictEqual(controller.getSnapshot(), first);
  controller.advance(100000);
  assert.equal(controller.getSnapshot().visualState, 'idle');
  assert.equal(controller.getSnapshot().remainingDuration, null);
  assert.equal(controller.getSnapshot().transition.startedAt, 100000, 'late recovery records the observed transition time');
  controller.dispose();
});

test('活动观察器唤醒与节流，只清理自有监听和定时器', () => {
  const rig = fixture();
  const listeners = new Map();
  const documentListeners = new Map();
  const target = {
    performance: { now: rig.clock.now },
    addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: (type, callback) => { assert.strictEqual(listeners.get(type), callback); listeners.delete(type); },
    document: {
      visibilityState: 'visible',
      addEventListener: (type, callback) => documentListeners.set(type, callback),
      removeEventListener: (type, callback) => { assert.strictEqual(documentListeners.get(type), callback); documentListeners.delete(type); },
    },
  };
  const stop = bindCharacterActivity(rig.channel, target);
  rig.advance(60000);
  listeners.get('pointerdown')();
  assert.equal(rig.state().visualState, 'idle');
  listeners.get('pointermove')();
  const first = rig.state();
  rig.advance(60100);
  listeners.get('pointermove')();
  assert.strictEqual(rig.state(), first);
  stop();
  assert.equal(listeners.size, 0);
  assert.equal(documentListeners.size, 0);
  const pending = rig.latest();
  rig.channel.dispose();
  assert.doesNotThrow(() => rig.force(pending));
  assert.equal(rig.pending(), 0);
});

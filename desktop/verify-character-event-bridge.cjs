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
  vm.runInThisContext(`(function(exports, require) {\n${source}\n})`, { filename })(exports, (name) => {
    assert(name.startsWith('.'), 'character bridge has no business runtime imports');
    const target = path.resolve(path.dirname(filename), name);
    const repo = path.resolve(__dirname, '..');
    const resolved = fs.existsSync(target + '.ts') ? target + '.ts' : path.join(target, 'index.ts');
    const relative = path.relative(repo, resolved).split(path.sep).join('/');
    assert(/^(lib\/character\/|modules\/character\/|application\/composition\/character-)/.test(relative), 'Character dependencies stay within published compatibility paths');
    return load(resolved);
  });
  return exports;
}
const { createCharacterEventChannel, emitCharacterEvent } = load(path.resolve(__dirname, '../lib/character/character-events.ts'));
const { bridgeCharacterEvent } = load(path.resolve(__dirname, '../lib/character/character-event-bridge.ts'));

function fixture() {
  let now = 0;
  let id = 0;
  const timers = new Map();
  const clock = {
    now: () => now,
    schedule: (callback, delay) => { timers.set(++id, { callback, at: now + delay, canceled: false }); return id; },
    cancel: (handle) => { timers.get(handle).canceled = true; },
  };
  const channel = createCharacterEventChannel(clock);
  return {
    channel, clock,
    emit: (type, requestId) => emitCharacterEvent(channel, { type, ...(requestId ? { requestId } : {}) }),
    state: () => channel.source.getSnapshot(),
    advance: (time) => {
      now = time;
      for (const [handle, timer] of timers) if (!timer.canceled && timer.at <= now) {
        timers.get(handle).canceled = true; timer.callback();
      }
    },
    force: (handle) => timers.get(handle).callback(),
    pending: () => [...timers.values()].filter((timer) => !timer.canceled).length,
  };
}

test('AI 思考入口通过事件桥得到 thinking', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'a');
  assert.equal(rig.state().visualState, 'thinking');
  assert.equal(rig.state().mood, 'thinking');
  rig.emit('response_start', 'a');
  assert.equal(rig.state().visualState, 'speaking');
  rig.emit('response_end', 'a');
  assert.equal(rig.state().visualState, 'idle');
});

test('规划成功通过事件桥得到 happy，未产生业务保存权限', () => {
  const rig = fixture();
  rig.emit('planning_success');
  assert.equal(rig.state().visualState, 'happy');
  assert.equal(rig.state().mood, 'happy');
  rig.advance(4000);
  assert.equal(rig.state().visualState, 'idle');
});

test('点击角色通过事件桥得到 curious；重复点击受冷却限制', () => {
  const rig = fixture();
  rig.emit('user_clicked_character');
  assert.equal(rig.state().mood, 'curious');
  assert.equal(rig.state().visualState, 'curious');
  const first = rig.state().presentationRevision;
  rig.advance(100);
  rig.emit('user_clicked_character');
  assert.equal(rig.state().presentationRevision, first);
  rig.advance(2000);
  assert.equal(rig.state().visualState, 'idle');
});

test('同一请求规划结果不打断 thinking/speaking，response_end 后 happy', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'a');
  rig.emit('planning_success', 'a');
  assert.equal(rig.state().visualState, 'thinking');
  rig.emit('response_start', 'a');
  assert.equal(rig.state().visualState, 'speaking');
  rig.advance(2200);
  assert.equal(rig.state().visualState, 'happy');
  assert.equal(rig.pending(), 1);
  rig.advance(6200);
  assert.equal(rig.state().visualState, 'idle');
  assert.equal(rig.pending(), 1, 'idle lifecycle remains scheduled');
});

test('旧请求结果/回复/失败不会改变新请求，新请求结束不重播旧成功', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'old');
  rig.emit('planning_success', 'old');
  rig.emit('thinking_start', 'new');
  rig.emit('planning_failed', 'old');
  rig.emit('response_start', 'old');
  rig.emit('request_failed', 'old');
  assert.equal(rig.state().visualState, 'thinking');
  rig.emit('response_start', 'new');
  rig.advance(2200);
  assert.equal(rig.state().visualState, 'idle');
});

test('规划失败与请求异常恢复为 surprised，取消不伪造成功', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'a');
  rig.emit('planning_failed', 'a');
  rig.emit('request_failed', 'a');
  assert.equal(rig.state().visualState, 'surprised');
  rig.advance(1600);
  assert.equal(rig.state().visualState, 'idle');
});

test('suggestion_found 仅产生角色反应，AI 忙碌时不覆盖 thinking', () => {
  const rig = fixture();
  rig.emit('suggestion_found');
  assert.equal(rig.state().visualState, 'curious');
  rig.emit('thinking_start', 'a');
  rig.emit('suggestion_found');
  rig.emit('user_clicked_character');
  assert.equal(rig.state().visualState, 'thinking');
});

test('保留输入 listening 与真实完成 celebrating，恢复至当前基础状态', () => {
  const rig = fixture();
  rig.emit('input_started');
  assert.equal(rig.state().visualState, 'listening');
  rig.emit('TaskCompleted');
  assert.equal(rig.state().visualState, 'celebrating');
  rig.advance(5000);
  assert.equal(rig.state().visualState, 'listening');
  rig.emit('input_ended');
  assert.equal(rig.state().visualState, 'idle');
  for (const type of ['TaskCompleted', 'ScheduleCompleted', 'AiScheduleSaved']) {
    assert.deepEqual(bridgeCharacterEvent({ type }), { type: 'business_completed' });
  }
});

test('旧计时回调不能解除新反馈，dispose 后已排队回调与调用安全', () => {
  const rig = fixture();
  rig.emit('user_clicked_character');
  rig.advance(800);
  rig.emit('user_clicked_character');
  rig.force(1);
  assert.equal(rig.state().visualState, 'curious');
  rig.channel.dispose();
  rig.channel.dispose();
  assert.equal(rig.pending(), 0);
  assert.doesNotThrow(() => rig.force(2));
  assert.equal(rig.channel.emit({ type: 'suggestion_found' }), null);
  assert.doesNotThrow(() => emitCharacterEvent(null, { type: 'suggestion_found' }));
  assert.deepEqual(Object.keys(rig.channel.source).sort(), ['getSnapshot', 'subscribe']);
});

test('AI 回复期间真实保存反馈不会丢失，结束后 celebrating 优先于草案 happy', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'a');
  rig.emit('planning_success', 'a');
  rig.emit('response_start', 'a');
  rig.emit('AiScheduleSaved');
  assert.equal(rig.state().visualState, 'speaking');
  rig.advance(2200);
  assert.equal(rig.state().visualState, 'celebrating');
  rig.advance(7200);
  assert.equal(rig.state().visualState, 'idle');
});

test('AI 思考或回复期间真实保存后请求失败，保留 celebrating 不被 surprised 覆盖', () => {
  const rig = fixture();
  rig.emit('thinking_start', 'a');
  rig.emit('TaskCompleted');
  assert.equal(rig.state().visualState, 'thinking');
  rig.emit('request_failed', 'a');
  assert.equal(rig.state().activity, 'idle');
  assert.equal(rig.state().visualState, 'celebrating');
  assert.equal(rig.state().mood, 'excited');
  assert.equal(rig.state().remainingDuration, 5000);
  rig.advance(4999);
  assert.equal(rig.state().visualState, 'celebrating');
  rig.advance(5000);
  assert.equal(rig.state().visualState, 'idle');

  const speaking = fixture();
  speaking.emit('thinking_start', 'b');
  speaking.emit('planning_success', 'b');
  speaking.emit('response_start', 'b');
  speaking.emit('AiScheduleSaved');
  speaking.emit('request_failed', 'b');
  assert.equal(speaking.state().visualState, 'celebrating');
  assert.equal(speaking.state().remainingDuration, 5000);
  speaking.advance(5000);
  assert.equal(speaking.state().visualState, 'idle');

  const failed = fixture();
  failed.emit('thinking_start', 'c');
  failed.emit('planning_success', 'c');
  failed.emit('request_failed', 'c');
  assert.equal(failed.state().visualState, 'surprised');
  assert.equal(failed.state().mood, 'surprised');
  assert.equal(failed.state().remainingDuration, 1600);
  failed.advance(1599);
  assert.equal(failed.state().visualState, 'surprised');
  failed.advance(1600);
  assert.equal(failed.state().visualState, 'idle');
});

test('Host routes acknowledged actions without sharing chat text or reviving disposed sessions', () => {
  const source = fs.readFileSync(path.join(__dirname, '../app/page.tsx'), 'utf8');
  const root = path.resolve(__dirname, '..');
  const { createCharacterReaction } = load(path.join(root, 'application/composition/character-reaction.ts'));
  const { createCharacterSession } = load(path.join(root, 'modules/character/index.ts'));
  const rig = fixture();
  const calls = [];
  const scoped = createCharacterSession(rig.clock);
  let current = { ...scoped, emit: event => { calls.push(event); return scoped.emit(event); } };
  const reaction = createCharacterReaction(() => current, () => 'a');
  reaction.interact();
  assert.equal(current.source.getSnapshot().visualState, 'curious');
  const reply = reaction.startRequest('最近好累，需要安排');
  assert.deepEqual(calls.at(-2), { type: 'user_message_received', requestId: 'a', empathy: true });
  reply.answer();
  assert.equal(current.source.getSnapshot().visualState, 'speaking');
  const pendingSave = reaction.captureScheduleSave();
  current.dispose();
  current = createCharacterSession(rig.clock);
  reply.failed();
  pendingSave.committed();
  assert.equal(current.source.getSnapshot().visualState, 'idle');
  reaction.suggestionFound();
  assert.equal(current.source.getSnapshot().visualState, 'curious');
  reaction.scheduleCompleted();
  assert.equal(current.source.getSnapshot().visualState, 'celebrating');
  current.dispose();
  rig.channel.dispose();
  assert.equal(rig.pending(), 0);
  assert.match(source, /await persistCore\(\{ scope: 'tasks', patch: \{ tasks: nextTasks \} \}\)[\s\S]*?if \(completed\) characterReaction\.taskCommitted\(\)/);
  assert.match(source, /await persistCore\(\{ scope: 'calendar', patch: \{ events: nextEvents \} \}\)[\s\S]*?if \(updated\.completed\) characterReaction\.scheduleCompleted\(\)/);
  assert.match(source, /if \(savedCount > 0\) feedback\.committed\(\)/);
  assert(!source.includes('.dispatch('));
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(name, globals = {}) {
  const scope = { exports: {}, ...globals };
  const source = fs.readFileSync(path.join(__dirname, '../core', name + '.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, scope);
  return scope.exports;
}

function fixture() {
  let time = 0;
  let nextId = 0;
  const timers = new Map();
  const clock = {
    setTimeout(callback, delay) {
      const id = ++nextId;
      timers.set(id, { callback, at: time + delay, canceled: false, fired: false });
      return id;
    },
    clearTimeout(id) { timers.get(id).canceled = true; },
    advance(ms) {
      time += ms;
      for (const timer of timers.values()) {
        if (!timer.canceled && !timer.fired && timer.at <= time) {
          timer.fired = true;
          timer.callback();
        }
      }
    },
    // Reproduce a callback already queued when its timer was canceled.
    force(id) { timers.get(id).callback(); },
    pending() { return [...timers.values()].filter((timer) => !timer.canceled && !timer.fired).length; },
  };
  const { CharacterController } = load('controller');
  const { createCharacterMomentLifecycle } = load('moment', clock);
  const { reactToBusinessEvent } = load('reactions');
  const controller = new CharacterController();
  const moments = createCharacterMomentLifecycle(controller);
  const start = (type, duration = 100) => moments.startMoment(() => controller.dispatch({ type }), duration);
  return { controller, moments, clock, start, reactToBusinessEvent, CharacterController, createCharacterMomentLifecycle };
}

const checks = [
  ['thinking -> reminding -> thinking; entry snapshot recorded', () => {
    const { controller, start, clock } = fixture();
    controller.dispatch({ type: 'AI_REQUEST_STARTED' });
    const moment = start('REMINDER_TRIGGERED');
    assert.equal(moment.previousSnapshot.state, 'thinking');
    assert.equal(moment.presentationRevision, controller.getSnapshot().presentationRevision);
    assert.equal(controller.getSnapshot().state, 'reminding');
    clock.advance(100);
    assert.equal(controller.getSnapshot().state, 'thinking');
  }],
  ['idle -> celebrating -> idle through the real Reaction Layer', () => {
    const { controller, moments, clock, reactToBusinessEvent } = fixture();
    moments.startMoment(() => reactToBusinessEvent(controller, { type: 'TaskCompleted' }), 100);
    assert.equal(controller.getSnapshot().state, 'celebrating');
    clock.advance(100);
    assert.equal(controller.getSnapshot().state, 'idle');
  }],
  ['consecutive celebrations reject the old timer and old explicit handle', () => {
    const { controller, moments, start, clock } = fixture();
    const first = start('TASK_COMPLETED');
    clock.advance(50);
    const second = start('SCHEDULE_COMPLETED');
    assert.notEqual(first.presentationRevision, second.presentationRevision);
    clock.force(1);
    assert.equal(moments.resolveMoment(first), false);
    assert.equal(moments.cancelMoment(first), false);
    clock.advance(50);
    assert.equal(controller.getSnapshot().state, 'celebrating');
    assert.equal(controller.getSnapshot().presentationRevision, second.presentationRevision);
    clock.advance(50);
    assert.equal(controller.getSnapshot().state, 'idle');
  }],
  ['AI requests and responses during a moment restore the latest base state', () => {
    const { controller, start, clock } = fixture();
    start('TASK_COMPLETED');
    controller.dispatch({ type: 'AI_REQUEST_STARTED' });
    controller.dispatch({ type: 'AI_RESPONSE_READY' });
    assert.equal(controller.getSnapshot().state, 'celebrating');
    clock.advance(100);
    assert.equal(controller.getSnapshot().state, 'speaking');
    start('REMINDER_TRIGGERED');
    controller.dispatch({ type: 'AI_RESPONSE_FINISHED' });
    clock.advance(100);
    assert.equal(controller.getSnapshot().state, 'idle');
  }],
  ['AI request during celebration restores thinking', () => {
    const { controller, start, clock } = fixture();
    start('TASK_COMPLETED');
    controller.dispatch({ type: 'AI_REQUEST_STARTED' });
    clock.advance(100);
    assert.equal(controller.getSnapshot().state, 'thinking');
  }],
  ['dropped lower-priority reaction preserves reminder lifetime', () => {
    const { controller, start, clock } = fixture();
    const reminder = start('REMINDER_TRIGGERED');
    clock.advance(50);
    assert.equal(start('TASK_COMPLETED', 500), null);
    assert.equal(controller.getSnapshot().presentationRevision, reminder.presentationRevision);
    assert.equal(clock.pending(), 1);
    clock.advance(50);
    assert.equal(controller.getSnapshot().state, 'idle');
  }],
  ['accepted higher-priority moment survives the replaced timer', () => {
    const { controller, start, clock } = fixture();
    start('POSITIVE_FEEDBACK_RECEIVED');
    clock.advance(50);
    start('REMINDER_TRIGGERED');
    clock.force(1);
    assert.equal(controller.getSnapshot().state, 'reminding');
    clock.advance(100);
    assert.equal(controller.getSnapshot().state, 'idle');
  }],
  ['external presentation replacement cannot be resolved by this layer', () => {
    const { controller, start, clock } = fixture();
    start('TASK_COMPLETED');
    controller.dispatch({ type: 'REMINDER_TRIGGERED' });
    clock.advance(100);
    assert.equal(controller.getSnapshot().state, 'reminding');
  }],
  ['explicit resolve and cancel release the transient and stop its timer', () => {
    const { controller, moments, start, clock } = fixture();
    const happy = start('POSITIVE_FEEDBACK_RECEIVED');
    assert.equal(moments.resolveMoment(happy), true);
    assert.equal(moments.resolveMoment(happy), false);
    controller.dispatch({ type: 'USER_INTERACTION_STARTED' });
    start('REMINDER_TRIGGERED');
    assert.equal(moments.cancelMoment(), true);
    assert.equal(controller.getSnapshot().state, 'listening');
    assert.equal(clock.pending(), 0);
  }],
  ['dispose prevents queued callbacks from touching a disposed controller', () => {
    const { controller, moments, start, clock } = fixture();
    start('TASK_COMPLETED');
    moments.dispose();
    moments.dispose();
    controller.dispose();
    assert.equal(clock.pending(), 0);
    assert.doesNotThrow(() => clock.force(1));
    assert.throws(() => start('TASK_COMPLETED'), /disposed/);
  }],
  ['invalid duration is rejected before dispatch', () => {
    const { controller, start } = fixture();
    for (const duration of [-1, NaN, Infinity]) assert.throws(() => start('TASK_COMPLETED', duration), /duration/);
    assert.equal(controller.getSnapshot().revision, 0);
  }],
  ['legacy Source remains read-only and unsubscribes without exposing controller mutations', () => {
    const { controller, start, clock } = fixture();
    const { createCharacterSource } = load('source');
    const source = createCharacterSource(controller);
    assert.deepEqual(Object.keys(source).sort(), ['getSnapshot', 'subscribe']);
    let calls = 0;
    const unsubscribe = source.subscribe(() => { calls++; });
    start('TASK_COMPLETED');
    assert.equal(source.getSnapshot().state, 'celebrating');
    assert.equal(calls, 1);
    unsubscribe();
    clock.advance(100);
    assert.equal(source.getSnapshot().state, 'idle');
    assert.equal(calls, 1);
  }],
];

for (const [name, check] of checks) {
  check();
  console.log('PASS: ' + name);
}
console.log(`PASS: ${checks.length} Moment Lifecycle checks; no real timers, AI calls or storage writes`);

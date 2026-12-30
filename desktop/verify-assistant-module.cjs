const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function readFunctions(file) {
  const filename = path.resolve(__dirname, '..', file);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const loaded = {};
  vm.runInNewContext(compiled.outputText, { exports: loaded }, {filename});
  return loaded;
}

test('registered planning facts require read permission and preserve joint reads', async () => {
  const { bindPlanningFacts } = readFunctions('shared/contracts/planning-facts.ts');
  const calendar = { id:'calendar.facts', context:'calendar', permission:'read' };
  const tasks = { id:'tasks.facts', context:'tasks', permission:'read' };
  const calls = [];
  const read = bindPlanningFacts([calendar,tasks], async query => { calls.push(query); return 'facts'; });
  assert.equal(await read({requiredContext:['calendar','tasks'],selectedTaskIds:['t1']}), 'facts');
  assert.equal(calls.length,1);
  assert.throws(() => read({requiredContext:['health'],selectedTaskIds:[]}), /读取范围/);
  assert.throws(() => read({requiredContext:['tasks'],selectedTaskIds:[null]}), /读取范围/);
  assert.throws(() => bindPlanningFacts([calendar,calendar],read), /注册无效/);
  assert.throws(() => bindPlanningFacts([{...calendar,permission:'write'}],read), /注册无效/);
  assert.equal(calls.length,1);
});

test('known task planning shortcut retains explicit constraints and routes ambiguous conditions to interpretation', () => {
  const { needsInterpretation } = readFunctions('modules/assistant/routing.ts');
  const tasks = [{title:'光电子作业'}];
  assert.equal(needsInterpretation('帮我看看这周哪天空','query',false,tasks,false), false);
  assert.equal(needsInterpretation('帮我安排完成光电子作业，大概两小时','plan',false,tasks,false), false);
  assert.equal(needsInterpretation('帮我安排完成光电子作业，如果实验课取消','plan',false,tasks,false), true);
  assert.equal(needsInterpretation('聊聊吧','chat',true,tasks,true), false);
});

test('proposal commands serialize edits, reject duplicate clicks and release after cancellation or retry', async () => {
  const { createProposalCommands } = readFunctions('modules/assistant/proposal-commands.ts');
  const trace = [], commands = createProposalCommands(value => trace.push(value));
  const draft = commands.enqueueEdit(async () => { trace.push('edit'); throw Error('offline'); });
  const attempt = commands.exclusive(async () => { trace.push('apply'); throw Error('write failed'); });
  assert.equal(commands.busy(), true);
  await assert.rejects(commands.exclusive(async () => trace.push('duplicate')), /处理中/);
  await assert.rejects(draft, /offline/);
  await assert.rejects(attempt, /write failed/);
  assert.equal(commands.busy(), false);
  await commands.exclusive(async () => trace.push('retry'));
  await commands.exclusive(async () => trace.push('cancel'));
  assert.deepEqual(trace, [true, 'edit', 'apply', false, true, 'retry', false, true, 'cancel', false]);
});

test('partial receipts reflect actual saved actions and expired drafts cannot be submitted', () => {
  const { checkPendingProposal, checkProposalSelection, savedProposalCount } = readFunctions('modules/assistant/proposal-commands.ts');
  const draft = {status: 'pending', expiresAt: '2030-01-01T00:00:00Z'};
  checkPendingProposal(draft, Date.parse(draft.expiresAt) - 1);
  assert.throws(() => checkPendingProposal(draft, Date.parse(draft.expiresAt)), /已过期/);
  assert.throws(() => checkPendingProposal({...draft, status: 'rejected'}, 0), /已处理/);
  checkProposalSelection(3, [1,2]);
  for (const selection of [[], [-1], [1,1], [3]]) assert.throws(() => checkProposalSelection(3, selection), /选择/);
  assert.equal(savedProposalCount(3, 2), 1);
  assert.equal(savedProposalCount(2, 0), 2);
  assert.throws(() => savedProposalCount(2, 2), /回执/);
});

const moduleCache = new Map();
function loadTsModule(filename) {
  const normalized = path.resolve(filename);
  if (moduleCache.has(normalized)) return moduleCache.get(normalized).exports;
  const mod = { exports: {} };
  moduleCache.set(normalized, mod);
  const compiled = ts.transpileModule(fs.readFileSync(normalized, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const repoRoot = path.resolve(__dirname, '..');
  vm.runInThisContext(`(function(exports, require, module) {\n${compiled}\n})`, { filename: normalized })(
    mod.exports,
    (specifier) => {
      if (specifier.startsWith('@/')) {
        const target = path.resolve(repoRoot, specifier.slice(2));
        if (target.endsWith('.mjs') || target.endsWith('.cjs') || target.endsWith('.js')) return require(target);
        if (fs.existsSync(`${target}.ts`)) return loadTsModule(`${target}.ts`);
        return loadTsModule(path.join(target, 'index.ts'));
      }
      if (!specifier.startsWith('.')) return require(specifier);
      const target = path.resolve(path.dirname(normalized), specifier);
      if (target.endsWith('.mjs') || target.endsWith('.cjs') || target.endsWith('.js')) return require(target);
      if (fs.existsSync(`${target}.ts`)) return loadTsModule(`${target}.ts`);
      return loadTsModule(path.join(target, 'index.ts'));
    },
    mod,
  );
  return mod.exports;
}

const { sendAssistantTurn } = loadTsModule(path.resolve(__dirname, '../modules/assistant/send-turn.ts'));
const { createCharacterReaction } = loadTsModule(path.resolve(__dirname, '../application/composition/character-reaction.ts'));
const { createCharacterSession } = loadTsModule(path.resolve(__dirname, '../modules/character/index.ts'));

function createSendTurnReactionRig(overrides = {}) {
  let now = 0;
  let timerId = 0;
  const timers = new Map();
  const clock = {
    now: () => now,
    schedule: (callback, delay) => {
      const handle = ++timerId;
      timers.set(handle, { callback, at: now + delay, canceled: false });
      return handle;
    },
    cancel: (handle) => {
      const entry = timers.get(handle);
      if (entry) entry.canceled = true;
    },
  };
  const session = createCharacterSession(clock);
  let requestCounter = 0;
  const baseReaction = createCharacterReaction(() => session, () => `req-${++requestCounter}`);
  const feedbackCalls = [];
  const characterReaction = {
    startRequest(text) {
      feedbackCalls.push('startRequest');
      const handle = baseReaction.startRequest(text);
      return {
        answer() { feedbackCalls.push('answer'); handle.answer(); },
        failed() { feedbackCalls.push('failed'); handle.failed(); },
        planPrepared() { feedbackCalls.push('planPrepared'); handle.planPrepared(); },
        planFailed() { feedbackCalls.push('planFailed'); handle.planFailed(); },
      };
    },
  };

  const state = {
    chatInput: '',
    chatBusy: false,
    proposalBusy: false,
    chatMessages: [],
    aiSchedulingTaskId: null,
    taskCapture: null,
    taskCaptureError: 'stale-capture-error',
    pendingTaskAction: null,
    taskActionError: 'stale-action-error',
    batchActions: [],
    pendingProposalId: null,
    ...overrides,
  };
  const setter = (key) => (update) => {
    state[key] = typeof update === 'function' ? update(state[key]) : update;
  };
  const ports = {
    chatInput: state.chatInput,
    chatBusy: state.chatBusy,
    proposalBusy: state.proposalBusy,
    chatMessages: state.chatMessages,
    setChatMessages: setter('chatMessages'),
    setChatInput: setter('chatInput'),
    setChatBusy: setter('chatBusy'),
    characterReaction,
    providerRequest: { current: null },
    setCanCancelProvider() {},
    planningDialogue: { current: null },
    aiReady: false,
    planningContextStart: { current: 0 },
    appendChatMessage: (setMessages, message) => setMessages((current) => [...current, message]),
    studyTasks: [],
    saveQueue: { current: Promise.resolve() },
    calendarRevision: { current: 1 },
    readCaptureTasks: async () => [],
    getAiScheduleSnapshot: () => ({ courses: [], events: [] }),
    annotations: [],
    taskCourses: [],
    taskReferenceUnclear: { current: false },
    capturedTaskId: { current: null },
    aiSchedulingTaskId: state.aiSchedulingTaskId,
    taskCapture: state.taskCapture,
    pendingTaskAction: state.pendingTaskAction,
    batchActions: state.batchActions,
    setAiSchedulingTaskId: setter('aiSchedulingTaskId'),
    setPendingTaskAction: setter('pendingTaskAction'),
    acknowledgeCapturedTask() {},
    setTaskCapture: setter('taskCapture'),
    setTaskCaptureError: setter('taskCaptureError'),
    setTaskActionError: setter('taskActionError'),
    rejectBatch: async () => true,
    stageActions: async () => undefined,
    performTaskAction: async () => undefined,
    hydrated: true,
    saveError: '',
    saveGeneration: { current: 1 },
    setPlanningCanContinue() {},
    retireProposal: async () => {
      state.batchActions = [];
      state.pendingProposalId = null;
    },
    setProposalError() {},
    aiNeedsKey: false,
    showNotice() {},
    getAgentContext: () => null,
    requestJson: async () => { throw new Error('unexpected provider call'); },
    readDetail: async () => 'standard',
    refreshAgenda: async () => undefined,
    ...overrides,
  };

  function advance(ms) {
    const target = now + ms;
    while (true) {
      let nextHandle = null;
      let nextTimer = null;
      for (const [handle, timer] of timers) {
        if (timer.canceled || timer.at > target) continue;
        if (!nextTimer || timer.at < nextTimer.at) {
          nextHandle = handle;
          nextTimer = timer;
        }
      }
      if (!nextTimer) break;
      now = nextTimer.at;
      timers.get(nextHandle).canceled = true;
      nextTimer.callback();
    }
    now = target;
  }

  return {
    state,
    ports,
    session,
    baseReaction,
    feedbackCalls,
    snapshot: () => session.source.getSnapshot(),
    advance,
    dispose: () => session.dispose(),
  };
}

const syntheticTask = {
  id: 'task-synth-1',
  title: '示例实验报告',
  status: 'inbox',
  priority: 'medium',
  dueAt: '2026-10-25T12:00:00+08:00',
  estimatedMinutes: 60,
  remainingMinutes: 60,
  source: 'manual',
  revision: 1,
};

const syntheticTaskCapture = {
  draft: {
    title: '示例实验报告',
    dueAt: '2026-10-25T12:00:00+08:00',
    priority: 'medium',
    estimatedMinutes: 60,
    source: 'ai',
  },
  similar: [],
};

test('sendAssistantTurn early-return reply paths call feedback.answer() and transition character thinking -> speaking -> idle', async (t) => {
  const cases = [
    {
      name: 'cancel pendingTaskAction',
      text: '取消本次操作',
      overrides: {
        pendingTaskAction: { kind: 'complete', input: '把示例实验报告完成了', candidates: [syntheticTask] },
      },
      expectedReply: '已取消本次任务操作。',
      assertState: (state) => {
        assert.equal(state.pendingTaskAction, null);
        assert.equal(state.taskActionError, '');
      },
    },
    {
      name: 'cancel pendingTaskAction when aiReady is true',
      text: '取消',
      overrides: {
        aiReady: true,
        pendingTaskAction: { kind: 'complete', input: '把示例实验报告完成了', candidates: [syntheticTask] },
      },
      expectedReply: '已取消本次任务操作。',
      assertState: (state) => {
        assert.equal(state.pendingTaskAction, null);
        assert.equal(state.taskActionError, '');
      },
    },
    {
      name: 'cancel taskCapture',
      text: '取消登记',
      overrides: {
        taskCapture: syntheticTaskCapture,
      },
      expectedReply: '已取消本次任务登记，没有新增任务。',
      assertState: (state) => {
        assert.equal(state.taskCapture, null);
        assert.equal(state.taskCaptureError, '');
      },
    },
    {
      name: 'schedule unconfirmed taskCapture',
      text: '帮我安排这项任务',
      overrides: {
        taskCapture: syntheticTaskCapture,
      },
      expectedReply: '请先确认任务登记，再继续为这项任务排期。',
      assertState: (state) => {
        assert.equal(state.taskCapture, syntheticTaskCapture);
      },
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const rig = createSendTurnReactionRig(scenario.overrides);
      try {
        await sendAssistantTurn(rig.ports, scenario.text);
        assert.equal(rig.state.chatBusy, false, `${scenario.name}: chatBusy resets`);
        assert.equal(rig.state.chatMessages.at(-1)?.role, 'assistant', `${scenario.name}: assistant message appended`);
        assert.equal(rig.state.chatMessages.at(-1)?.text, scenario.expectedReply, `${scenario.name}: reply text`);
        scenario.assertState(rig.state);
        assert.deepEqual(rig.feedbackCalls, ['startRequest', 'answer'], `${scenario.name}: feedback.answer() called`);
        assert.equal(rig.snapshot().activity, 'speaking', `${scenario.name}: transitions from thinking to speaking`);
        assert.equal(rig.snapshot().visualState, 'speaking', `${scenario.name}: visualState is speaking`);

        // Business completion arriving while speaking should celebrate once speaking finishes (not stay deferred forever).
        rig.baseReaction.taskCommitted();
        rig.advance(2200);
        assert.equal(rig.snapshot().activity, 'idle', `${scenario.name}: speaking completes to idle`);
        assert.equal(rig.snapshot().visualState, 'celebrating', `${scenario.name}: deferred business_completed celebrates`);

        // After celebration ends, character returns to idle and can later enter sleepy idle state.
        rig.advance(5000);
        assert.equal(rig.snapshot().activity, 'idle', `${scenario.name}: idle after celebration`);
        assert.equal(rig.snapshot().visualState, 'idle', `${scenario.name}: visualState idle after celebration`);
        rig.advance(60000);
        assert.equal(rig.snapshot().visualState, 'sleepy', `${scenario.name}: idle sleep is not suppressed`);
      } finally {
        rig.dispose();
      }
    });
  }
});

test('sendAssistantTurn error path still calls feedback.failed() and recovers character to idle', async () => {
  const rig = createSendTurnReactionRig({
    taskReferenceUnclear: { current: true },
  });
  try {
    await sendAssistantTurn(rig.ports, '帮我安排这项任务');
    assert.equal(rig.state.chatBusy, false);
    assert.deepEqual(rig.feedbackCalls, ['startRequest', 'failed']);
    assert.equal(rig.snapshot().activity, 'idle');
    assert.equal(rig.snapshot().visualState, 'surprised');
    rig.advance(1600);
    assert.equal(rig.snapshot().visualState, 'idle');
  } finally {
    rig.dispose();
  }
});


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
    proposalLock: { current: false },
    draftQueue: { current: Promise.resolve() },
    pendingProposalId: state.pendingProposalId,
    setBatchActions: setter('batchActions'),
    setPendingProposalId: setter('pendingProposalId'),
    setProposalTaskDraft() {},
    setProposalOverlaps() {},
    pendingProposalBasis: { current: undefined },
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

for (const accepted of [false, true]) {
  test(`focus ${accepted ? 'selection' : 'offer'} stays local in interpretation and chat after memory is disabled`, async () => {
    const { runPlanningAgent } = loadTsModule(path.resolve(__dirname, '../modules/assistant/planning/index.ts'));
    const at = '2026-10-20T10:00:00+08:00';
    const meta = { source: 'desktop', capturedAt: at, calendarRevision: 1, complete: true };
    const task = { ...syntheticTask, estimatedMinutes: null, remainingMinutes: null, dueAt: null };
    const basis = { generation: 'memory_gen', revision: 3, preferenceId: 'focus_id' };
    const options = { now: () => at, dialogue: null, askForMissingDuration: true,
      readFocusPreference: async () => ({ minutes: 45, basis }),
      readContext: async () => ({
        calendar: { ...meta, courses: [], events: [], annotations: [] },
        tasks: { ...meta, format: 'records', tasks: [task], calendarBlocks: [] },
      }) };
    const offer = await runPlanningAgent('帮我安排明天示例实验报告', options);
    assert.deepEqual(offer.dialogue.offeredFocus.basis, basis);
    const round = accepted ? await runPlanningAgent('采用专注时长', { ...options, dialogue: offer.dialogue }) : offer;
    if (accepted) assert.deepEqual(round.dialogue.selectedFocus.basis, basis);
    const requests = [];
    const rig = createSendTurnReactionRig({
      aiReady: true, planningDialogue: { current: round.dialogue },
      chatMessages: [{ role: 'assistant', text: offer.reply }, ...(accepted ? [{ role: 'assistant', text: round.reply }] : [])],
      readFocusPreference: async () => null,
      batchActions: round.input?.actions ?? [], pendingProposalBasis: { current: round.basis },
      requestJson: async (prompt, system) => {
        requests.push({ prompt, system });
        return JSON.stringify({ kind: 'reply', text: '请说明时长', intent: 'chat', reply: '请说明时长', actions: [] });
      },
    });
    try {
      await sendAssistantTurn(rig.ports, '帮我安排下周三读论文');
      await sendAssistantTurn(rig.ports, '你好');
      // Restored chat and the stored card have no in-memory PlanningDialogue.
      rig.ports.planningDialogue.current = null;
      rig.ports.pendingProposalBasis.current = undefined;
      await sendAssistantTurn(rig.ports, '帮我安排下周三读论文');
      assert.equal(requests.length, 3);
      assert.deepEqual(JSON.parse(requests[2].prompt).proposal, []);
      const facts = JSON.parse(requests[0].prompt);
      assert.equal(facts.dialogue.goal, offer.dialogue.goal);
      assert.deepEqual(facts.dialogue.timeframe, offer.dialogue.timeframe);
      for (const { prompt, system } of requests) {
        assert.doesNotMatch(prompt + system, /offeredFocus|selectedFocus|preferenceId|memory_gen|focus_id|generation|revision|45 分钟/);
      }
      assert.deepEqual(facts.proposal, []);
      assert.equal(facts.dialogue.effectiveDurationMinutes, undefined);
      assert.equal(facts.dialogue.draft, undefined);
    } finally { rig.dispose(); }
  });
}

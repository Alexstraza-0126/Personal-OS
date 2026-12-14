/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const cache = new Map();
function loadTs(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} };
  cache.set(filename, loaded);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${code}\n})`, {
    filename,
  })(
    loaded.exports,
    (name) => {
      if (!name.startsWith('.')) return require(name);
      const target = path.resolve(path.dirname(filename), name);
      return path.extname(target) ? require(target) : loadTs(`${target}.ts`);
    },
    loaded,
  );
  return loaded.exports;
}
const { runPlanningAgent, createDesktopContextReader } = loadTs(
  path.join(__dirname, '../lib/agent/index.ts'),
);
const { taskMatchesFilter, readTaskBoardFilter } = loadTs(
  path.join(__dirname, '../components/tasks/task-board-filter.ts'),
);
const { readConversationResponse, parseConversationJson } = loadTs(
  path.join(__dirname, '../lib/conversation-response.ts'),
);
const { parseConversationResult } = loadTs(
  path.join(__dirname, '../lib/ai-conversation.ts'),
);
const clock = '2026-10-19T10:14:37+08:00';
const task = {
  id: 't4',
  title: '作业，周六交',
  status: 'inbox',
  estimatedMinutes: null,
  remainingMinutes: null,
  dueAt: null,
  source: '示例课程28',
  revision: 1,
};
function data(extra = {}, at = clock) {
  const meta = {
    source: 'desktop',
    capturedAt: at,
    calendarRevision: 7,
    complete: true,
  };
  return {
    calendar: {
      ...meta,
      courses: [],
      events: [],
      annotations: [],
      ...extra.calendar,
    },
    tasks: {
      ...meta,
      format: 'records',
      tasks: [task],
      calendarBlocks: [],
      ...extra.tasks,
    },
  };
}
const options = (extra = {}) => ({
  now: () => clock,
  dialogue: null,
  selectedTaskIds: ['t4'],
  readContext: async () => data(),
  ...extra,
});
const goal =
  '请结合我后续的课程和个人日程，为这项任务安排一个合适的完成时间，并生成一项待确认日程：作业，周六交。来源：示例课程28。补充信息：无。';
function candidate(result) {
  assert.equal(result.status, 'proposal', JSON.stringify(result));
  return result;
}
void test('unfinished includes legacy pending and active but hides done/cancelled without mutating records', () => {
  const states = [
    'inbox',
    'ready',
    'scheduled',
    'blocked',
    'in_progress',
    'done',
    'cancelled',
  ];
  assert.deepEqual(
    states.filter((status) => taskMatchesFilter({ status }, 'unfinished')),
    states.slice(0, 5),
  );
  assert.deepEqual(
    states.filter((status) => taskMatchesFilter({ status }, 'done')),
    ['done'],
  );
  assert.equal(
    states.filter((status) => taskMatchesFilter({ status }, 'all')).length,
    7,
  );
});
void test('missing/corrupt filter preferences default to unfinished and explicit choices survive decoding', () => {
  for (const value of [null, '', 'old', '{}'])
    assert.equal(readTaskBoardFilter(value), 'unfinished');
  for (const value of ['unfinished', 'all', 'pending', 'active', 'done'])
    assert.equal(readTaskBoardFilter(value), value);
});
void test('exact board prompt then now retains task, course, deadline and creates no independent request', async () => {
  const first = candidate(await runPlanningAgent(goal, options()));
  assert.equal(first.input.taskId, 't4');
  assert.equal(first.dialogue.goal, goal);
  assert.equal(first.dialogue.dueAt, '2026-10-24T15:59:59.000Z');
  assert.match(first.reply, /1 小时默认/);
  const second = candidate(
    await runPlanningAgent(
      '就现在',
      options({ dialogue: first.dialogue, hasPendingProposal: true }),
    ),
  );
  assert.equal(second.input.taskId, 't4');
  assert.equal(second.input.actions[0].title, task.title);
  assert.equal(second.input.actions[0].startTime, '10:15');
  assert.equal(second.input.actions[0].endTime, '11:15');
  assert.equal(second.dialogue.dueAt, first.dialogue.dueAt);
  assert.equal(second.dialogue.preferNow, true);
});
void test('a legacy clarification state also resumes on now instead of falling through to provider JSON', async () => {
  const first = await runPlanningAgent(goal, options());
  const saved = {
    ...first.dialogue,
    durationMinutes: null,
    timeframe: null,
    dailyWindow: null,
  };
  const next = candidate(
    await runPlanningAgent('就现在', options({ dialogue: saved })),
  );
  assert.equal(next.input.taskId, 't4');
  assert.equal(next.input.actions[0].date, '2026-10-19');
});
void test('tomorrow, duration and Saturday morning patch only their fields across several turns', async () => {
  let result = candidate(await runPlanningAgent(goal, options()));
  result = candidate(
    await runPlanningAgent('明天', options({ dialogue: result.dialogue })),
  );
  assert.equal(result.input.actions[0].date, '2026-10-20');
  result = candidate(
    await runPlanningAgent(
      '一个半小时',
      options({ dialogue: result.dialogue }),
    ),
  );
  assert.equal(result.input.actions[0].date, '2026-10-20');
  assert.equal(result.dialogue.durationMinutes, 90);
  result = candidate(
    await runPlanningAgent('周六上午', options({ dialogue: result.dialogue })),
  );
  assert.equal(result.input.actions[0].date, '2026-10-24');
  assert.equal(result.input.actions[0].startTime, '08:00');
  assert.equal(result.input.actions[0].endTime, '09:30');
  assert.equal(result.dialogue.goal, goal);
  assert.deepEqual(result.dialogue.selectedTaskIds, ['t4']);
});
void test('relative dates and now use Shanghai at a UTC-day boundary and advance past the real minute', async () => {
  const at = '2026-10-18T16:00:31Z';
  const opts = options({
    now: () => at,
    readContext: async () => data({}, at),
  });
  const first = candidate(await runPlanningAgent(goal, opts));
  const next = candidate(
    await runPlanningAgent('就现在', { ...opts, dialogue: first.dialogue }),
  );
  assert.equal(next.input.actions[0].date, '2026-10-19');
  assert.equal(next.input.actions[0].startTime, '00:01');
});
void test('explicit date ranges retain their end date through duration follow-ups', async () => {
  const first = candidate(await runPlanningAgent(goal, options()));
  const ranged = candidate(
    await runPlanningAgent(
      '2026-10-21到2026-10-23',
      options({ dialogue: first.dialogue }),
    ),
  );
  assert.deepEqual(ranged.dialogue.timeframe, {
    startDate: '2026-10-21',
    endDate: '2026-10-23',
  });
  const changed = candidate(
    await runPlanningAgent('两小时', options({ dialogue: ranged.dialogue })),
  );
  assert.deepEqual(changed.dialogue.timeframe, ranged.dialogue.timeframe);
});
void test('canonical date plus numeric clock range does not misread the clock as a month-day date', async () => {
  const result = candidate(
    await runPlanningAgent(
      '帮我安排明天半导体物理作业60分钟，09:00-12:00',
      options(),
    ),
  );
  assert.equal(result.input.actions[0].date, '2026-10-20');
  assert.equal(result.input.actions[0].startTime, '09:00');
  assert.equal(result.input.actions[0].endTime, '10:00');
});
void test('ambiguous dates and durations ask one question and do not select an arbitrary alternative', async () => {
  const first = candidate(await runPlanningAgent(goal, options()));
  for (const text of ['明天或后天', '一小时或两小时']) {
    const result = await runPlanningAgent(
      text,
      options({ dialogue: first.dialogue }),
    );
    assert.equal(result.status, 'clarification');
    assert.equal('input' in result, false);
    assert.equal(result.dialogue.goal, first.dialogue.goal);
  }
});
void test('recorded task duration takes precedence over the disclosed quick-form default', async () => {
  const result = candidate(
    await runPlanningAgent(
      goal,
      options({
        readContext: async () =>
          data({
            tasks: {
              tasks: [{ ...task, remainingMinutes: 35, estimatedMinutes: 60 }],
            },
          }),
      }),
    ),
  );
  assert.equal(result.input.actions[0].endTime, '10:50');
  assert.doesNotMatch(result.reply, /1 小时默认/);
});
void test('conversational defaults retain saved Memory windows while now remains an explicit user override', async () => {
  const memoryClock = new Date(clock).toISOString();
  const memoryRuntime = loadTs(
    path.join(__dirname, '../lib/memory/context/index.ts'),
  );
  const memory = memoryRuntime.readMemoryContext(
    {
      schemaVersion: 1,
      generation: 'generation_1',
      revision: 5,
      enabled: true,
      memories: [
        {
          id: 'memory_0',
          category: 'schedule_preference',
          key: 'preferred_planning_window',
          value: {
            startTime: '19:00',
            endTime: '21:00',
            timeZone: 'Asia/Shanghai',
          },
          source: 'user_confirmed',
          enabled: true,
          createdAt: memoryClock,
          updatedAt: memoryClock,
        },
      ],
    },
    { intent: 'schedule_planning', now: memoryClock },
  );
  const first = candidate(
    await runPlanningAgent(
      goal,
      options({ readMemoryContext: async () => memory }),
    ),
  );
  assert.equal(first.input.actions[0].startTime, '19:00');
  assert.equal(first.basis.memory.revision, 5);
  const explicitNow = candidate(
    await runPlanningAgent(
      '就现在',
      options({
        dialogue: first.dialogue,
        readMemoryContext: async () => {
          throw new Error('explicit now must not be overridden');
        },
      }),
    ),
  );
  assert.equal(explicitNow.input.actions[0].startTime, '10:15');
});
void test('course and personal event block now and nearest available time is explained', async () => {
  const busy = data({
    calendar: {
      courses: [
        {
          id: 'c',
          name: '示例课程28',
          day: 1,
          row: 2,
          time: '10:00–11:00',
          activeWeeks: [8],
        },
      ],
      events: [
        {
          id: 'e',
          title: '组会',
          date: '2026-10-19',
          startTime: '11:00',
          endTime: '12:00',
        },
      ],
    },
  });
  const first = candidate(
    await runPlanningAgent(goal, options({ readContext: async () => busy })),
  );
  const result = candidate(
    await runPlanningAgent(
      '就现在',
      options({ dialogue: first.dialogue, readContext: async () => busy }),
    ),
  );
  assert.equal(result.input.actions[0].startTime, '12:00');
  assert.equal(result.input.actions[0].endTime, '13:00');
  assert.match(result.reply, /避开课程和已有安排/);
});
void test('nearest now search can cross a fully occupied current day while staying before deadline', async () => {
  const busy = data({
    calendar: {
      events: [
        {
          id: 'e',
          title: '全天占用',
          date: '2026-10-19',
          endDate: '2026-10-20',
          startTime: '00:00',
          endTime: '00:00',
        },
      ],
    },
  });
  const first = candidate(
    await runPlanningAgent(goal, options({ readContext: async () => busy })),
  );
  const result = candidate(
    await runPlanningAgent(
      '就现在',
      options({ dialogue: first.dialogue, readContext: async () => busy }),
    ),
  );
  assert.equal(result.input.actions[0].date, '2026-10-20');
  assert.equal(result.input.actions[0].startTime, '00:00');
});
void test('existing earlier deadline wins and impossible selected dates yield no proposal', async () => {
  const first = await runPlanningAgent(
    goal,
    options({
      readContext: async () =>
        data({
          tasks: { tasks: [{ ...task, dueAt: '2026-10-19T03:00:00Z' }] },
        }),
    }),
  );
  assert.equal(first.status, 'no_solution');
  assert.equal('input' in first, false);
});
void test('invalid duration stays unresolved until corrected and never silently falls back to an hour', async () => {
  const first = candidate(await runPlanningAgent(goal, options()));
  const bad = await runPlanningAgent(
    '改成-1小时',
    options({ dialogue: first.dialogue }),
  );
  assert.equal(bad.status, 'clarification');
  assert.equal('input' in bad, false);
  const still = await runPlanningAgent(
    '就现在',
    options({ dialogue: bad.dialogue }),
  );
  assert.equal(still.status, 'clarification');
  const fixed = candidate(
    await runPlanningAgent('一小时', options({ dialogue: still.dialogue })),
  );
  assert.equal(fixed.dialogue.dueAt, first.dialogue.dueAt);
});
void test('read failure retains updated user requirements and bounded manual retry recalculates fresh', async () => {
  const first = candidate(await runPlanningAgent(goal, options()));
  const failed = await runPlanningAgent(
    '明天',
    options({
      dialogue: first.dialogue,
      readContext: async () => {
        throw new Error('offline');
      },
    }),
  );
  assert.equal(failed.status, 'error');
  assert.equal(failed.dialogue.timeframe.startDate, '2026-10-20');
  const retried = candidate(
    await runPlanningAgent('重试', options({ dialogue: failed.dialogue })),
  );
  assert.equal(retried.input.actions[0].date, '2026-10-20');
  assert.equal(retried.input.taskId, 't4');
});
void test('general chat does not mutate or execute a pending request and explicit cancellation writes nothing', async () => {
  const first = candidate(await runPlanningAgent(goal, options()));
  assert.deepEqual(
    await runPlanningAgent('谢谢', options({ dialogue: first.dialogue })),
    { handled: false },
  );
  const cancelled = await runPlanningAgent(
    '先不安排',
    options({ dialogue: first.dialogue }),
  );
  assert.equal(cancelled.dialogue, null);
  assert.equal('input' in cancelled, false);
});
void test('missing planning context asks for a goal without a provider or context read', async () => {
  const result = await runPlanningAgent(
    '就现在',
    options({
      selectedTaskIds: [],
      readContext: async () => {
        throw new Error('unexpected');
      },
    }),
  );
  assert.equal(result.status, 'clarification');
  assert.match(result.reply, /哪项任务/);
});
void test('complete JSON wrappers recover locally but incomplete, multiple and invalid-schema responses never become actions', () => {
  const body = JSON.stringify({
    intent: 'plan',
    reply: '核对',
    actions: [
      {
        type: 'upsert',
        title: '作业',
        date: '2026-10-20',
        startTime: '14:00',
        endTime: '15:00',
      },
    ],
  });
  for (const wrapped of [
    body,
    '```json\n' + body + '\n```',
    '请核对：\n' + body + '\n以上是草案。',
  ])
    assert.equal(
      parseConversationResult(wrapped, [], [], '2026-10-19').actions.length,
      1,
    );
  for (const invalid of [
    body.slice(0, -2),
    body + body,
    '没有JSON',
    '```json {} ```',
    JSON.stringify({
      intent: 'chat',
      reply: '已安排',
      actions: [{ type: 'upsert', title: 'x' }],
    }),
  ])
    assert.throws(() => parseConversationResult(invalid, [], [], '2026-10-19'));
});
void test('finish reason truncation, empty or nontext transport is rejected without completing a partial object', () => {
  const body = '{"intent":"chat","reply":"你好","actions":[]}';
  assert.equal(
    readConversationResponse({
      choices: [{ message: { content: body }, finish_reason: 'stop' }],
    }),
    body,
  );
  for (const payload of [
    {},
    { choices: [{ message: { content: body }, finish_reason: 'length' }] },
    { choices: [{ message: { content: [] } }] },
    { choices: [{ message: { content: '' } }] },
  ])
    assert.throws(() => readConversationResponse(payload), /原任务|原要求/);
  assert.throws(() => parseConversationJson('{"actions":['), /完整/);
});
void test('model output cannot invent overlap acceptance or unsupported calendar actions', () => {
  for (const action of [
    { type: 'delete_course', title: 'x' },
    { type: 'upsert', title: 'x', allowOverlap: true },
  ])
    assert.throws(() =>
      parseConversationResult(
        JSON.stringify({ intent: 'plan', reply: 'x', actions: [action] }),
        [],
        [],
        '2026-10-19',
      ),
    );
});
void test('dialogue proposals remain unpersisted until explicit confirmation; cancel and retry preserve stable task identity', async () => {
  const output = path.resolve(__dirname, '../work/task-t4/unit');
  fs.mkdirSync(output, { recursive: true });
  const root = fs.mkdtempSync(path.join(output, 'fixture-')),
    database = path.join(root, 'state.sqlite');
  const legacy = path.join(root, 'legacy.json');
  fs.writeFileSync(
    legacy,
    JSON.stringify({
      tasks: [{ ...task, note: '', createdAt: clock }],
      events: [],
      courses: [],
    }),
  );
  const store = await new PersonalOsStore(database).open(legacy, {});
  try {
    const readContext = createDesktopContextReader(
      {
        loadState: async () => store.readState(),
        getPersonalModels: async () => store.listModels(),
      },
      () => clock,
    );
    const before = store.readState(),
      initial = candidate(
        await runPlanningAgent(goal, options({ readContext })),
      );
    assert.deepEqual(store.readState(), before);
    const cancelled = store.createProposal(
      initial.input.actions,
      initial.input.taskId,
      new Date(clock),
    );
    store.rejectProposal(cancelled.id);
    assert.deepEqual(store.readState(), before);
    const result = candidate(
      await runPlanningAgent(
        '就现在',
        options({ readContext, dialogue: initial.dialogue }),
      ),
    );
    const proposal = store.createProposal(
      result.input.actions,
      result.input.taskId,
      new Date(clock),
    );
    const saved = store.applyProposal(proposal.id, new Date(clock));
    assert.equal(saved.events.length, 1);
    assert.equal(saved.tasks.length, 1);
    assert.equal(saved.events[0].taskId, task.id);
    assert.throws(
      () => store.applyProposal(proposal.id, new Date(clock)),
      /已处理/,
    );
    assert.equal(store.readState().events.length, 1);
  } finally {
    store.close();
    assert.equal(path.dirname(path.resolve(root)), output);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const calendarDomain = require('../modules/calendar/domain.mjs');
const { interval, normalizeActions } = calendarDomain;

function loadTsModule(relativePath, overrides = {}) {
  const cache = new Map();

  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const loaded = { exports: {} };
    cache.set(filename, loaded);
    const source = fs.readFileSync(filename, 'utf8');
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;

    const customRequire = (specifier) => {
      if (Object.hasOwn(overrides, specifier)) return overrides[specifier];
      if (specifier.endsWith('.css')) return {};
      if (specifier.startsWith('@/')) {
        return load(path.resolve(__dirname, '..', `${specifier.slice(2)}.ts`));
      }
      if (!specifier.startsWith('.')) return require(specifier);
      const resolved = path.resolve(path.dirname(filename), specifier);
      if (resolved.endsWith('.mjs') || resolved.endsWith('.cjs')) {
        return require(resolved);
      }
      if (fs.existsSync(`${resolved}.ts`)) return load(`${resolved}.ts`);
      if (fs.existsSync(`${resolved}.tsx`)) return load(`${resolved}.tsx`);
      return require(resolved);
    };

    vm.runInThisContext(`(function(exports,require,module){${output}\n})`, {
      filename,
    })(loaded.exports, customRequire, loaded);
    return loaded.exports;
  }

  return load(path.resolve(__dirname, '..', relativePath));
}

const { shiftProposalActions, summarizeProposalDraft } = loadTsModule(
  'modules/assistant/proposal-transform.ts',
);

const assistantIndex = loadTsModule('modules/assistant/index.ts', {
  './routing': { needsInterpretation: () => false },
  './send-turn': { sendAssistantTurn: async () => {} },
  './agent/knowledge-agent': { runKnowledgeAgent: async () => ({}) },
});

function createElement(type, props, key) {
  return { type, props: props || {}, key };
}

function createPlanProposalCardsHarness() {
  const states = [];
  const refs = [];
  let stateCursor = 0;
  let refCursor = 0;

  const reactStub = {
    useState(initial) {
      const slot = stateCursor++;
      if (slot >= states.length) {
        states.push(typeof initial === 'function' ? initial() : initial);
      }
      const setState = (next) => {
        states[slot] =
          typeof next === 'function' ? next(states[slot]) : next;
      };
      return [states[slot], setState];
    },
    useEffect() {},
    useRef(initial) {
      const slot = refCursor++;
      if (slot >= refs.length) refs.push({ current: initial });
      return refs[slot];
    },
  };

  const jsxRuntimeStub = {
    jsx: createElement,
    jsxs: createElement,
    Fragment: Symbol('Fragment'),
  };

  const { PlanProposalCards } = loadTsModule(
    'modules/assistant/plan-proposal-cards.tsx',
    {
      react: reactStub,
      'react/jsx-runtime': jsxRuntimeStub,
    },
  );

  return {
    render(props) {
      stateCursor = 0;
      refCursor = 0;
      return PlanProposalCards(props);
    },
  };
}

function textContent(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (typeof node === 'object' && node.props) {
    return textContent(node.props.children);
  }
  return '';
}

function findElements(node, predicate, acc = []) {
  if (node == null || typeof node === 'boolean') return acc;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, acc);
    return acc;
  }
  if (typeof node === 'object' && 'type' in node) {
    if (predicate(node)) acc.push(node);
    if (node.props && 'children' in node.props) {
      findElements(node.props.children, predicate, acc);
    }
  }
  return acc;
}

test('assistant public index exports shiftProposalActions and summarizeProposalDraft', () => {
  assert.equal(typeof assistantIndex.shiftProposalActions, 'function');
  assert.equal(typeof assistantIndex.summarizeProposalDraft, 'function');
});

test('day shifts move selected upsert actions cleanly across month, year, and leap-year boundaries', () => {
  const actions = Object.freeze([
    Object.freeze({
      type: 'upsert',
      kind: 'event',
      id: 'evt-1',
      title: '年末复盘',
      date: '2026-12-31',
      endDate: '2026-12-31',
      startTime: '14:00',
      endTime: '15:30',
      note: '保留备注',
      category: 'study',
      isRest: false,
      taskId: 'task-9',
    }),
    Object.freeze({
      type: 'upsert',
      kind: 'event',
      title: '闰年测试',
      date: '2028-02-28',
      endDate: '2028-02-28',
      startTime: '09:00',
      endTime: '10:00',
    }),
  ]);

  const forward = shiftProposalActions(actions, [0, 1], { days: 1 });
  assert.deepEqual(forward.shiftedIndices, [0, 1]);
  assert.deepEqual(forward.skippedIndices, []);
  assert.equal(forward.actions[0].date, '2027-01-01');
  assert.equal(forward.actions[0].endDate, '2027-01-01');
  assert.equal(forward.actions[0].startTime, '14:00');
  assert.equal(forward.actions[0].endTime, '15:30');
  assert.equal(forward.actions[0].id, 'evt-1');
  assert.equal(forward.actions[0].title, '年末复盘');
  assert.equal(forward.actions[0].note, '保留备注');
  assert.equal(forward.actions[0].category, 'study');
  assert.equal(forward.actions[0].isRest, false);
  assert.equal(forward.actions[0].taskId, 'task-9');

  assert.equal(forward.actions[1].date, '2028-02-29');
  assert.equal(forward.actions[1].endDate, '2028-02-29');

  const backward = shiftProposalActions(forward.actions, [0, 1], { days: -1 });
  assert.equal(backward.actions[0].date, '2026-12-31');
  assert.equal(backward.actions[1].date, '2028-02-28');
  assert.equal(actions[0].date, '2026-12-31');
});

test('minute shifts handle forward and backward midnight rollovers while preserving exact duration', () => {
  const actions = [
    {
      type: 'upsert',
      kind: 'event',
      title: '晚间冲刺',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '23:15',
      endTime: '23:55',
    },
    {
      type: 'upsert',
      kind: 'event',
      title: '零点收尾',
      date: '2026-10-19',
      startTime: '23:00',
      endTime: '00:00',
    },
    {
      type: 'upsert',
      kind: 'event',
      title: '凌晨记录',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '00:15',
      endTime: '01:00',
    },
  ];

  const plus30 = shiftProposalActions(actions, [0, 1], { minutes: 30 });
  assert.deepEqual(plus30.shiftedIndices, [0, 1]);
  assert.deepEqual(plus30.skippedIndices, []);
  assert.deepEqual(
    {
      date: plus30.actions[0].date,
      endDate: plus30.actions[0].endDate,
      startTime: plus30.actions[0].startTime,
      endTime: plus30.actions[0].endTime,
    },
    {
      date: '2026-10-19',
      endDate: '2026-10-20',
      startTime: '23:45',
      endTime: '00:25',
    },
  );
  assert.equal(
    interval(plus30.actions[0]).end - interval(plus30.actions[0]).start,
    40 * 60_000,
  );
  assert.deepEqual(
    {
      date: plus30.actions[1].date,
      endDate: plus30.actions[1].endDate,
      startTime: plus30.actions[1].startTime,
      endTime: plus30.actions[1].endTime,
    },
    {
      date: '2026-10-19',
      endDate: '2026-10-20',
      startTime: '23:30',
      endTime: '00:30',
    },
  );
  assert.equal(
    interval(plus30.actions[1]).end - interval(plus30.actions[1]).start,
    60 * 60_000,
  );

  // Shifting another +30m rolls startTime cleanly into the next day
  const plus60 = shiftProposalActions(plus30.actions, [0], { minutes: 30 });
  assert.equal(plus60.actions[0].date, '2026-10-20');
  assert.equal(plus60.actions[0].endDate, '2026-10-20');
  assert.equal(plus60.actions[0].startTime, '00:15');
  assert.equal(plus60.actions[0].endTime, '00:55');

  // Shifting backward rolls across midnight into the previous day
  const minus30 = shiftProposalActions(actions, [1, 2], { minutes: -30 });
  assert.equal(minus30.actions[1].date, '2026-10-19');
  assert.equal(minus30.actions[1].endDate, '2026-10-19');
  assert.equal(minus30.actions[1].startTime, '22:30');
  assert.equal(minus30.actions[1].endTime, '23:30');

  assert.equal(minus30.actions[2].date, '2026-10-18');
  assert.equal(minus30.actions[2].endDate, '2026-10-19');
  assert.equal(minus30.actions[2].startTime, '23:45');
  assert.equal(minus30.actions[2].endTime, '00:30');
  assert.equal(
    interval(minus30.actions[2]).end - interval(minus30.actions[2]).start,
    45 * 60_000,
  );

  // Shifted actions stay compatible with calendar domain normalization
  assert.equal(normalizeActions(plus30.actions).length, 3);
});

test('cross-day travel actions preserve exact multi-day duration on day, minute, and combined shifts', () => {
  const travel = {
    type: 'upsert',
    kind: 'travel',
    id: 'trip-1',
    title: '跨城出差',
    date: '2026-10-30',
    endDate: '2026-11-02',
    startTime: '20:00',
    endTime: '09:30',
    note: '高铁往返',
  };
  const originalDuration = interval(travel).end - interval(travel).start;
  assert.equal(originalDuration, 3690 * 60_000);

  const combined = shiftProposalActions([travel], [0], {
    days: 2,
    minutes: 300,
  });
  assert.deepEqual(combined.shiftedIndices, [0]);
  assert.deepEqual(combined.skippedIndices, []);
  const shifted = combined.actions[0];
  assert.equal(shifted.kind, 'travel');
  assert.equal(shifted.id, 'trip-1');
  assert.equal(shifted.note, '高铁往返');
  assert.equal(shifted.date, '2026-11-02');
  assert.equal(shifted.startTime, '01:00');
  assert.equal(shifted.endDate, '2026-11-04');
  assert.equal(shifted.endTime, '14:30');
  assert.equal(interval(shifted).end - interval(shifted).start, originalDuration);
});

test('incomplete or invalid selected cards are left untouched and reported in skippedIndices', () => {
  const actions = [
    {
      type: 'upsert',
      title: '缺开始时间',
      date: '2026-10-19',
      startTime: '',
      endTime: '10:00',
    },
    {
      type: 'upsert',
      title: 'undefined开始时间不应触发默认时段',
      date: '2026-10-19',
      endTime: '10:00',
    },
    {
      type: 'upsert',
      kind: 'travel',
      title: '跨日缺少结束日期',
      date: '2026-10-19',
      endDate: '',
      startTime: '09:00',
      endTime: '18:00',
    },
    {
      type: 'upsert',
      title: '结束早于开始',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '15:00',
      endTime: '14:00',
    },
    {
      type: 'upsert',
      title: '非法日期',
      date: '2026-02-30',
      startTime: '09:00',
      endTime: '10:00',
    },
    {
      type: 'upsert',
      title: '完整有效项',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '14:00',
      endTime: '15:00',
    },
  ];

  const result = shiftProposalActions(actions, [0, 1, 2, 3, 4, 5], {
    minutes: 30,
  });
  assert.deepEqual(result.shiftedIndices, [5]);
  assert.deepEqual(result.skippedIndices, [0, 1, 2, 3, 4]);
  for (let i = 0; i < 5; i += 1) {
    assert.deepEqual(result.actions[i], actions[i]);
  }
  assert.equal(result.actions[5].startTime, '14:30');
  assert.equal(result.actions[5].endTime, '15:30');
});

test('holiday actions shift dates only on explicit day deltas and ignore minute shifts cleanly', () => {
  const actions = [
    {
      type: 'holiday',
      title: '国庆假期',
      date: '2026-10-01',
      endDate: '2026-10-03',
      startTime: '',
      endTime: '',
      courseIds: ['math-1'],
      note: '不出席课程',
    },
    {
      type: 'holiday',
      title: '单日标注无endDate',
      date: '2026-10-05',
      startTime: '',
      endTime: '',
    },
    {
      type: 'remove_holiday',
      id: 'hol-1',
      title: '撤销旧假期',
      date: '',
      endDate: '',
      startTime: '',
      endTime: '',
    },
    {
      type: 'upsert',
      title: '普通复习',
      date: '2026-10-01',
      endDate: '2026-10-01',
      startTime: '10:00',
      endTime: '11:00',
    },
  ];

  // Minute-only shift: upsert shifts, holidays & remove_holiday stay untouched and uncorrupted
  const minuteOnly = shiftProposalActions(actions, [0, 1, 2, 3], {
    minutes: 30,
  });
  assert.deepEqual(minuteOnly.shiftedIndices, [3]);
  assert.deepEqual(minuteOnly.skippedIndices, [0, 1, 2]);
  assert.deepEqual(minuteOnly.actions[0], actions[0]);
  assert.deepEqual(minuteOnly.actions[1], actions[1]);
  assert.deepEqual(minuteOnly.actions[2], actions[2]);
  assert.equal(minuteOnly.actions[3].startTime, '10:30');

  // Day shift (even combined with minutes): holidays shift date/endDate by days only, ignore minutes
  const withDays = shiftProposalActions(actions, [0, 1, 2, 3], {
    days: 2,
    minutes: 30,
  });
  assert.deepEqual(withDays.shiftedIndices, [0, 1, 3]);
  assert.deepEqual(withDays.skippedIndices, [2]);
  assert.equal(withDays.actions[0].date, '2026-10-03');
  assert.equal(withDays.actions[0].endDate, '2026-10-05');
  assert.equal(withDays.actions[0].startTime, '');
  assert.equal(withDays.actions[0].endTime, '');
  assert.deepEqual(withDays.actions[0].courseIds, ['math-1']);
  assert.equal(withDays.actions[1].date, '2026-10-07');
  assert.equal('endDate' in withDays.actions[1], false);
  assert.equal(withDays.actions[3].date, '2026-10-03');
  assert.equal(withDays.actions[3].startTime, '10:30');

  // Invalid holiday (endDate < date) is skipped untouched
  const badHoliday = [
    {
      type: 'holiday',
      title: '倒挂假期',
      date: '2026-10-05',
      endDate: '2026-10-02',
      startTime: '',
      endTime: '',
    },
  ];
  const badResult = shiftProposalActions(badHoliday, [0], { days: 1 });
  assert.deepEqual(badResult.shiftedIndices, []);
  assert.deepEqual(badResult.skippedIndices, [0]);
  assert.deepEqual(badResult.actions[0], badHoliday[0]);
});

test('unselected actions remain verbatim and input arrays/objects are never mutated', () => {
  const untouched = Object.freeze({
    type: 'upsert',
    title: '未选中项',
    date: '2026-10-19',
    endDate: '2026-10-19',
    startTime: '08:00',
    endTime: '09:00',
  });
  const unselectedIncomplete = Object.freeze({
    type: 'upsert',
    title: '未选中待补充项',
    date: '',
    startTime: '',
    endTime: '',
  });
  const selected = Object.freeze({
    type: 'upsert',
    title: '选中项',
    date: '2026-10-19',
    endDate: '2026-10-19',
    startTime: '14:00',
    endTime: '15:00',
  });
  const actions = Object.freeze([untouched, selected, unselectedIncomplete]);

  const result = shiftProposalActions(actions, [1, 1, -1, 99], { days: 1 });
  assert.notEqual(result.actions, actions);
  assert.equal(result.actions[0], untouched);
  assert.equal(result.actions[2], unselectedIncomplete);
  assert.deepEqual(result.shiftedIndices, [1]);
  assert.deepEqual(result.skippedIndices, []);
  assert.equal(result.actions[1].date, '2026-10-20');
  assert.equal(selected.date, '2026-10-19');
});

test('invalid deltas and malformed inputs are strictly rejected while zero delta is a valid no-op', () => {
  const sample = [
    {
      type: 'upsert',
      title: '测试',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '09:00',
      endTime: '10:00',
    },
  ];

  for (const invalidDelta of [
    null,
    undefined,
    'invalid',
    [],
    { days: 366 },
    { days: -366 },
    { days: 1.5 },
    { days: Number.NaN },
    { days: Number.POSITIVE_INFINITY },
    { days: '1' },
    { days: null },
    { minutes: 1441 },
    { minutes: -1441 },
    { minutes: 0.5 },
    { minutes: Number.NaN },
    { minutes: Number.NEGATIVE_INFINITY },
    { minutes: '30' },
    { minutes: null },
  ]) {
    assert.throws(
      () => shiftProposalActions(sample, [0], invalidDelta),
      /平移/,
      `expected rejection for ${JSON.stringify(invalidDelta)}`,
    );
  }

  assert.throws(() => shiftProposalActions('not-array', [0], { days: 1 }));
  assert.throws(() => shiftProposalActions(sample, null, { days: 1 }));

  // Boundary values are accepted
  const maxDay = shiftProposalActions(sample, [0], { days: 365 });
  assert.equal(maxDay.actions[0].date, '2027-10-19');
  const minDay = shiftProposalActions(sample, [0], { days: -365 });
  assert.equal(minDay.actions[0].date, '2025-10-19');
  const maxMin = shiftProposalActions(sample, [0], { minutes: 1440 });
  assert.equal(maxMin.actions[0].date, '2026-10-20');
  const minMin = shiftProposalActions(sample, [0], { minutes: -1440 });
  assert.equal(minMin.actions[0].date, '2026-10-18');

  // Zero delta is a valid no-op
  const noop = shiftProposalActions(sample, [0], { days: 0, minutes: 0 });
  assert.deepEqual(noop.shiftedIndices, []);
  assert.deepEqual(noop.skippedIndices, []);
  assert.deepEqual(noop.actions, sample);
});

test('summarizeProposalDraft computes per-day load totals, splits cross-day events, and excludes rest/holiday/unselected cards', () => {
  const actions = [
    {
      type: 'upsert',
      title: '线性代数复习',
      date: '2026-10-20',
      endDate: '2026-10-20',
      startTime: '09:00',
      endTime: '10:30',
    },
    {
      type: 'upsert',
      title: '跨夜实验',
      date: '2026-10-19',
      endDate: '2026-10-20',
      startTime: '23:00',
      endTime: '01:00',
    },
    {
      type: 'upsert',
      title: '午休',
      date: '2026-10-20',
      endDate: '2026-10-20',
      startTime: '09:30',
      endTime: '10:00',
      isRest: true,
    },
    {
      type: 'holiday',
      title: '假期',
      date: '2026-10-20',
      endDate: '2026-10-21',
      startTime: '',
      endTime: '',
    },
    {
      type: 'upsert',
      title: '未选中的安排',
      date: '2026-10-20',
      endDate: '2026-10-20',
      startTime: '09:00',
      endTime: '11:00',
    },
    {
      type: 'upsert',
      title: '待补充卡片',
      date: '2026-10-20',
      startTime: '',
      endTime: '',
    },
    {
      type: 'upsert',
      title: '零点结束不计入次日',
      date: '2026-10-21',
      startTime: '23:00',
      endTime: '00:00',
    },
  ];

  const summary = summarizeProposalDraft(actions, [0, 1, 2, 3, 5, 6]);
  assert.equal(summary.totalMinutes, 90 + 120 + 60);
  assert.deepEqual(summary.perDay, [
    { date: '2026-10-19', minutes: 60, count: 1 },
    { date: '2026-10-20', minutes: 150, count: 2 },
    { date: '2026-10-21', minutes: 60, count: 1 },
  ]);
  assert.equal(
    summary.perDay.reduce((sum, item) => sum + item.minutes, 0),
    summary.totalMinutes,
  );
  // Rest card overlapping with index 0 and unselected index 4 must NOT trigger overlap
  assert.deepEqual(summary.overlaps, []);

  // Empty selection returns zeroed summary
  assert.deepEqual(summarizeProposalDraft(actions, []), {
    totalMinutes: 0,
    perDay: [],
    overlaps: [],
  });
});

test('summarizeProposalDraft detects pairwise intra-proposal overlaps accurately and ignores touching endpoints', () => {
  const actions = [
    {
      type: 'upsert',
      title: '组会',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '14:00',
      endTime: '15:00',
    },
    {
      type: 'upsert',
      title: '论文讨论',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '14:30',
      endTime: '15:30',
    },
    {
      type: 'upsert',
      title: '紧邻后续',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '15:30',
      endTime: '16:30',
    },
    {
      type: 'upsert',
      title: '跨夜值班',
      date: '2026-10-19',
      endDate: '2026-10-20',
      startTime: '23:00',
      endTime: '01:00',
    },
    {
      type: 'upsert',
      title: '凌晨核对',
      date: '2026-10-20',
      endDate: '2026-10-20',
      startTime: '00:30',
      endTime: '01:30',
    },
    {
      type: 'upsert',
      title: '同步评审',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '14:45',
      endTime: '15:15',
    },
  ];

  const summary = summarizeProposalDraft(actions, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(summary.overlaps, [
    {
      leftIndex: 0,
      rightIndex: 1,
      leftTitle: '组会',
      rightTitle: '论文讨论',
      date: '2026-10-19',
      overlapMinutes: 30,
    },
    {
      leftIndex: 0,
      rightIndex: 5,
      leftTitle: '组会',
      rightTitle: '同步评审',
      date: '2026-10-19',
      overlapMinutes: 15,
    },
    {
      leftIndex: 1,
      rightIndex: 5,
      leftTitle: '论文讨论',
      rightTitle: '同步评审',
      date: '2026-10-19',
      overlapMinutes: 30,
    },
    {
      leftIndex: 3,
      rightIndex: 4,
      leftTitle: '跨夜值班',
      rightTitle: '凌晨核对',
      date: '2026-10-20',
      overlapMinutes: 30,
    },
  ]);
});

test('PlanProposalCards renders load/overlap summary, dismisses overlaps before onChange on shift/undo, never auto-confirms, and clears undo on external change', () => {
  const harness = createPlanProposalCardsHarness();
  let actions = [
    {
      type: 'upsert',
      kind: 'event',
      title: '组会',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '14:00',
      endTime: '15:00',
      note: '',
    },
    {
      type: 'upsert',
      kind: 'event',
      title: '讨论',
      date: '2026-10-19',
      endDate: '2026-10-19',
      startTime: '14:30',
      endTime: '15:30',
      note: '',
    },
  ];
  const callLog = [];
  let confirmCalls = 0;

  const renderCurrent = (overrides = {}) =>
    harness.render({
      actions,
      courses: [],
      busy: false,
      overlaps: {
        proposalId: 'p-1',
        baseRevision: 1,
        selectionKey: 'sel-1',
        conflicts: [],
      },
      onDismissOverlaps: () => callLog.push('dismissOverlaps'),
      onChange: (next) => {
        callLog.push('onChange');
        actions = next;
      },
      onConfirm: async () => {
        confirmCalls += 1;
      },
      onCancel: () => {},
      ...overrides,
    });

  let tree = renderCurrent();
  const fullText = textContent(tree);
  assert.match(fullText, /已选负荷：2 小时/);
  assert.match(fullText, /草案内部时间重叠（1 处）/);
  assert.match(fullText, /组会/);
  assert.match(fullText, /讨论/);

  const buttons = (root) =>
    findElements(root, (el) => el.type === 'button').reduce((map, btn) => {
      map.set(textContent(btn).trim(), btn);
      return map;
    }, new Map());

  let btnMap = buttons(tree);
  assert.equal(btnMap.get('撤销上次平移').props.disabled, true);
  assert.equal(btnMap.get('+1天').props.disabled, false);

  // Trigger +1天 batch shift
  btnMap.get('+1天').props.onClick();
  assert.deepEqual(callLog, ['dismissOverlaps', 'onChange']);
  assert.equal(confirmCalls, 0);
  assert.equal(actions[0].date, '2026-10-20');
  assert.equal(actions[1].date, '2026-10-20');

  // Re-render after shift: 1-step undo is now enabled
  tree = renderCurrent({ overlaps: null });
  btnMap = buttons(tree);
  assert.equal(btnMap.get('撤销上次平移').props.disabled, false);

  // Trigger undo: must dismiss overlaps BEFORE onChange and never auto-confirm
  callLog.length = 0;
  btnMap.get('撤销上次平移').props.onClick();
  assert.deepEqual(callLog, ['dismissOverlaps', 'onChange']);
  assert.equal(confirmCalls, 0);
  assert.equal(actions[0].date, '2026-10-19');
  assert.equal(actions[1].date, '2026-10-19');

  // After 1-step undo, undo button is disabled again
  tree = renderCurrent({ overlaps: null });
  btnMap = buttons(tree);
  assert.equal(btnMap.get('撤销上次平移').props.disabled, true);

  // Unchecking card 1 shifts only card 0 and leaves card 1 untouched
  const checkboxes = findElements(
    tree,
    (el) => el.type === 'input' && el.props.type === 'checkbox',
  );
  assert.equal(checkboxes.length, 2);
  checkboxes[1].props.onChange({ target: { checked: false } });
  tree = renderCurrent({ overlaps: null });
  btnMap = buttons(tree);
  callLog.length = 0;
  btnMap.get('+30分').props.onClick();
  assert.deepEqual(callLog, ['dismissOverlaps', 'onChange']);
  assert.equal(actions[0].startTime, '14:30');
  assert.equal(actions[1].startTime, '14:30');
  tree = renderCurrent({ overlaps: null });
  assert.equal(buttons(tree).get('撤销上次平移').props.disabled, false);

  // Manual field edit invalidates undo snapshot
  const titleInputs = findElements(
    tree,
    (el) => el.type === 'input' && !el.props.type,
  );
  titleInputs[0].props.onChange({ target: { value: '手动改名' } });
  tree = renderCurrent({ overlaps: null });
  assert.equal(buttons(tree).get('撤销上次平移').props.disabled, true);

  // Shift again, then externally change proposal length/content -> undo must clear/disable
  buttons(tree).get('+30分').props.onClick();
  assert.equal(actions[0].startTime, '15:00');
  tree = renderCurrent({ overlaps: null });
  assert.equal(buttons(tree).get('撤销上次平移').props.disabled, false);

  // Busy or invalidated proposal locks all batch shift and undo buttons
  const busyBtns = buttons(renderCurrent({ overlaps: null, busy: true }));
  for (const label of ['-1天', '+1天', '-30分', '+30分', '撤销上次平移']) {
    assert.equal(busyBtns.get(label).props.disabled, true);
  }
  const invalidBtns = buttons(
    renderCurrent({ overlaps: null, error: '日程已变化，请重新规划' }),
  );
  for (const label of ['-1天', '+1天', '-30分', '+30分', '撤销上次平移']) {
    assert.equal(invalidBtns.get(label).props.disabled, true);
  }

  actions = [
    {
      type: 'upsert',
      kind: 'event',
      title: '外部新草案',
      date: '2026-10-22',
      endDate: '2026-10-22',
      startTime: '10:00',
      endTime: '11:00',
      note: '',
    },
  ];
  tree = renderCurrent({ overlaps: null });
  assert.equal(buttons(tree).get('撤销上次平移').props.disabled, true);

  // Holiday-only selection disables minute shift buttons while keeping day shift buttons active
  actions = [
    {
      type: 'holiday',
      title: '假期',
      date: '2026-10-25',
      endDate: '2026-10-26',
      startTime: '',
      endTime: '',
      note: '',
    },
  ];
  tree = renderCurrent({ overlaps: null });
  btnMap = buttons(tree);
  assert.equal(btnMap.get('+1天').props.disabled, false);
  assert.equal(btnMap.get('-1天').props.disabled, false);
  assert.equal(btnMap.get('+30分').props.disabled, true);
  assert.equal(btnMap.get('-30分').props.disabled, true);
  assert.equal(confirmCalls, 0);
});

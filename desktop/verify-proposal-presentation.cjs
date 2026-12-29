/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { test } = require('node:test');
const scope = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../modules/assistant/proposal-presentation.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, scope);
const { proposalFeedback } = scope.exports;

test('Calendar and Task version errors use the same replan state with a specific cause', () => {
  for (const [error, cause] of [['日程已变化，请重新规划', '日程'], ['日程已变化，请重新生成草案', '日程'],
    ['任务已变化或已有安排，请重新规划', '任务'], ['待安排任务已不存在，请重新生成草案', '任务']]) {
    const result = proposalFeedback(error);
    assert.equal(result.invalid, true); assert.equal(result.title, '需要重新规划');
    assert.match(result.message, new RegExp(cause)); assert.match(result.message, /已失效/);
    assert.match(result.hint, /取消此草案/);
  }
});
test('Memory changes and missing/corrupt evidence invalidate the draft without exposing IPC internals', () => {
  for (const error of ['Memory 偏好已修改、删除或关闭，请重新规划', '草案 Memory 依据缺失，请重新规划',
    '草案 Memory 校验记录无效，请重新规划，未重置旧记录', "Error invoking remote method 'qishi:personal:proposal:apply': Error: 草案 Memory 依据不一致，请重新规划"]) {
    const result = proposalFeedback(error);
    assert.equal(result.invalid, true); assert.match(result.message, /确认保存的偏好/);
    assert.doesNotMatch(result.message, /qishi:|IPC|revision/);
  }
});
test('expiry and lost business evidence require replanning', () => {
  for (const error of ['草案已过期，请重新生成', '草案不存在或已处理', '草案校验依据缺失，请重新规划', '草案版本已变化，请重新规划']) {
    assert.equal(proposalFeedback(error).invalid, true);
  }
});
test('storage failures and editable field errors remain retryable and keep the actual cause', () => {
  for (const error of ['保存失败，请重试', '当前修改尚未保存，请先处理保存提示', '安排超出任务截止时间，请重新规划', '取消草案失败', '请补充开始时间']) {
    const result = proposalFeedback(error);
    assert.equal(result.invalid, false); assert.equal(result.title, '暂未保存'); assert.equal(result.message, error);
  }
});
test('no validation error does not invent a validity decision or an alert', () => {
  assert.equal(proposalFeedback(''), null);
});
test('an active dialogue explains regeneration without requiring the whole request again', () => {
  const result = proposalFeedback('草案已失效，请重新生成', true);
  assert.equal(result.invalid, true);
  assert.match(result.hint, /原任务和要求已保留/);
  assert.doesNotMatch(result.hint, /重新发送规划请求/);
});

const { interval } = require('./calendar-domain.mjs');
const transpiledCache = new Map();

function transpileTs(filename) {
  let code = transpiledCache.get(filename);
  if (!code) {
    code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    transpiledCache.set(filename, code);
  }
  return code;
}

function createPlanProposalHarness() {
  const states = [];
  const refs = [];
  let effects = [];
  let stateCursor = 0;
  let refCursor = 0;
  let dirtyDuringRender = false;
  let rendering = false;

  const reactStub = {
    useState(initial) {
      const index = stateCursor++;
      if (index >= states.length) {
        states.push(typeof initial === 'function' ? initial() : initial);
      }
      const setState = (next) => {
        const current = states[index];
        const value = typeof next === 'function' ? next(current) : next;
        if (!Object.is(current, value)) {
          states[index] = value;
          if (rendering) dirtyDuringRender = true;
        }
      };
      return [states[index], setState];
    },
    useRef(initial) {
      const index = refCursor++;
      if (index >= refs.length) refs.push({ current: initial });
      return refs[index];
    },
    useEffect(fn) {
      effects.push(fn);
    },
  };

  const jsxRuntimeStub = {
    Fragment: Symbol.for('react.fragment'),
    jsx: (type, props, key) => ({ type, props: props || {}, key }),
    jsxs: (type, props, key) => ({ type, props: props || {}, key }),
  };

  const modules = new Map();
  function loadTs(filename) {
    if (modules.has(filename)) return modules.get(filename).exports;
    const loadedModule = { exports: {} };
    modules.set(filename, loadedModule);
    const code = transpileTs(filename);
    vm.runInThisContext(`(function(exports, require, module) {\n${code}\n})`, {
      filename,
    })(
      loadedModule.exports,
      (name) => {
        if (name === 'react') return reactStub;
        if (name === 'react/jsx-runtime') return jsxRuntimeStub;
        if (!name.startsWith('.')) return require(name);
        const resolved = path.resolve(path.dirname(filename), name);
        if (/\.tsx?$/.test(resolved)) return loadTs(resolved);
        if (path.extname(resolved)) return require(resolved);
        return loadTs(fs.existsSync(`${resolved}.ts`) ? `${resolved}.ts` : `${resolved}.tsx`);
      },
      loadedModule,
    );
    return loadedModule.exports;
  }

  const { PlanProposalCards } = loadTs(
    path.join(__dirname, '../modules/assistant/plan-proposal-cards.tsx'),
  );

  function render(props) {
    let tree;
    let passes = 0;
    do {
      if (++passes > 20) throw new Error('Too many re-renders in PlanProposalCards');
      stateCursor = 0;
      refCursor = 0;
      effects = [];
      dirtyDuringRender = false;
      rendering = true;
      try {
        tree = PlanProposalCards(props);
      } finally {
        rendering = false;
      }
    } while (dirtyDuringRender);
    for (const effect of effects) effect();
    return tree;
  }

  return { render };
}

function findNodes(node, predicate, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && 'children' in node.props) {
    findNodes(node.props.children, predicate, out);
  }
  return out;
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && node.props && 'children' in node.props) {
    return textOf(node.props.children);
  }
  return '';
}

function actionItem(title, overrides = {}) {
  return {
    type: 'upsert',
    kind: 'event',
    title,
    date: '2026-10-11',
    endDate: '2026-10-11',
    startTime: '09:00',
    endTime: '10:00',
    note: '',
    ...overrides,
  };
}

test('partial confirmation of [A(checked), B(unchecked), C(unchecked)] keeps B and C unchecked', async () => {
  const harness = createPlanProposalHarness();
  let actions = [
    actionItem('事项A', { startTime: '09:00', endTime: '10:00' }),
    actionItem(' 事项B ', { startTime: '10:30', endTime: '11:30', endDate: undefined }),
    actionItem('事项C', { startTime: '14:00', endTime: '15:00' }),
  ];
  let confirmed = null;
  const renderCurrent = () =>
    harness.render({
      actions,
      courses: [],
      busy: false,
      onChange: (next) => {
        actions = next;
      },
      onCancel: () => {},
      onConfirm: async (indices) => {
        confirmed = indices;
        // Simulate desktop IPC returning freshly cloned, normalized remainingActions.
        actions = actions
          .filter((_, i) => !indices.includes(i))
          .map((item) => ({
            ...item,
            title: item.title.trim(),
            endDate: item.endDate || '',
          }));
      },
    });

  let tree = renderCurrent();
  let checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  assert.equal(checkboxes.length, 3);
  assert.deepEqual(
    checkboxes.map((c) => c.props.checked),
    [true, true, true],
  );

  // Uncheck B (index 1) and C (index 2).
  checkboxes[1].props.onChange({ target: { checked: false } });
  tree = renderCurrent();
  checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  checkboxes[2].props.onChange({ target: { checked: false } });
  tree = renderCurrent();
  checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  assert.deepEqual(
    checkboxes.map((c) => c.props.checked),
    [true, false, false],
  );

  // Confirm A (index 0).
  const confirmButton = findNodes(
    tree,
    (n) => n.type === 'button' && textOf(n).includes('确认'),
  )[0];
  assert.equal(textOf(confirmButton), '确认 1 项');
  await confirmButton.props.onClick();
  assert.deepEqual(confirmed, [0]);

  // Re-render mounted PlanProposalCards with remaining [B, C].
  tree = renderCurrent();
  checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  assert.equal(checkboxes.length, 2);
  assert.deepEqual(
    checkboxes.map((c) => c.props.checked),
    [false, false],
    'B and C must remain unchecked after partial confirmation of A',
  );
  const nextConfirmButton = findNodes(
    tree,
    (n) => n.type === 'button' && textOf(n).includes('确认'),
  )[0];
  assert.equal(textOf(nextConfirmButton), '确认 0 项');
  assert.equal(nextConfirmButton.props.disabled, true);
});

test('partial confirmation with duplicate identical cards keeps the unchecked copy unchecked and resets on brand-new proposal', async () => {
  const harness = createPlanProposalHarness();
  let actions = [
    actionItem('复习', { startTime: '09:00', endTime: '10:00' }),
    actionItem('复习', { startTime: '09:00', endTime: '10:00' }),
    actionItem('整理笔记', { startTime: '14:00', endTime: '15:00' }),
  ];
  const renderCurrent = () =>
    harness.render({
      actions,
      courses: [],
      busy: false,
      onChange: (next) => {
        actions = next;
      },
      onCancel: () => {},
      onConfirm: async (indices) => {
        actions = actions
          .filter((_, i) => !indices.includes(i))
          .map((item) => ({ ...item }));
      },
    });

  let tree = renderCurrent();
  let checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  checkboxes[1].props.onChange({ target: { checked: false } });
  tree = renderCurrent();

  const confirmButton = findNodes(
    tree,
    (n) => n.type === 'button' && textOf(n).includes('确认'),
  )[0];
  assert.equal(textOf(confirmButton), '确认 2 项');
  await confirmButton.props.onClick();

  tree = renderCurrent();
  checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  assert.equal(checkboxes.length, 1);
  assert.equal(checkboxes[0].props.checked, false);

  // Replacing with a brand-new proposal while still mounted must reset selection cleanly.
  actions = [
    actionItem('全新任务1', { date: '2026-10-15', endDate: '2026-10-15' }),
    actionItem('全新任务2', { date: '2026-10-16', endDate: '2026-10-16' }),
  ];
  tree = renderCurrent();
  checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  assert.deepEqual(
    checkboxes.map((c) => c.props.checked),
    [true, true],
  );
});

test('removing card 0 preserves card 2 unchecked flag and editing an unchecked card keeps it unchecked', () => {
  const harness = createPlanProposalHarness();
  let actions = [
    actionItem('事项A', { startTime: '09:00', endTime: '10:00' }),
    actionItem('事项B', { startTime: '10:30', endTime: '11:30' }),
    actionItem('事项C', { startTime: '14:00', endTime: '15:00' }),
  ];
  const renderCurrent = () =>
    harness.render({
      actions,
      courses: [],
      busy: false,
      onChange: (next) => {
        actions = next;
      },
      onCancel: () => {},
      onConfirm: async () => {},
    });

  let tree = renderCurrent();
  let checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  checkboxes[2].props.onChange({ target: { checked: false } });
  tree = renderCurrent();

  const removeButtons = findNodes(
    tree,
    (n) => n.type === 'button' && textOf(n) === '移除草案',
  );
  assert.equal(removeButtons.length, 3);
  removeButtons[0].props.onClick();

  tree = renderCurrent();
  assert.deepEqual(
    actions.map((item) => item.title),
    ['事项B', '事项C'],
  );
  checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  assert.deepEqual(
    checkboxes.map((c) => c.props.checked),
    [true, false],
    'removing card 0 must keep card 1 checked and preserve card 2 unchecked flag at index 1',
  );

  // Editing title on unchecked card C (now index 1) must not flip it back to checked.
  const titleInputs = findNodes(
    tree,
    (n) => n.type === 'input' && n.props.maxLength === 120,
  );
  titleInputs[1].props.onChange({ target: { value: '事项C-改名' } });
  tree = renderCurrent();
  checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  assert.deepEqual(
    checkboxes.map((c) => c.props.checked),
    [true, false],
  );
});

test('editing start date forward and backward syncs single-day and midnight endDate while preserving multi-day endDate', () => {
  const harness = createPlanProposalHarness();
  let actions = [
    actionItem('单日复习', {
      date: '2026-10-11',
      endDate: '2026-10-11',
      startTime: '09:00',
      endTime: '10:00',
    }),
    actionItem('跨午夜复习', {
      date: '2026-10-11',
      endDate: '2026-10-12',
      startTime: '23:00',
      endTime: '00:00',
    }),
    actionItem('多日出差', {
      kind: 'travel',
      date: '2026-10-01',
      endDate: '2026-10-05',
      startTime: '08:00',
      endTime: '18:00',
    }),
    actionItem('缺返程日行程', {
      kind: 'travel',
      date: '2026-10-01',
      endDate: '',
      startTime: '08:00',
      endTime: '18:00',
    }),
  ];
  const renderCurrent = () =>
    harness.render({
      actions,
      courses: [],
      busy: false,
      onChange: (next) => {
        actions = next;
      },
      onCancel: () => {},
      onConfirm: async () => {},
    });

  const startDateInput = (tree, cardIndex) => {
    const cards = findNodes(tree, (n) => n.type === 'article');
    const dateInputs = findNodes(
      cards[cardIndex],
      (n) => n.type === 'input' && n.props.type === 'date',
    );
    return dateInputs[0];
  };

  // 1. Single-day proposal edited forward: endDate must move forward so interval() stays valid.
  let tree = renderCurrent();
  startDateInput(tree, 0).props.onChange({ target: { value: '2026-10-15' } });
  assert.equal(actions[0].date, '2026-10-15');
  assert.equal(actions[0].endDate, '2026-10-15');
  assert.equal(interval(actions[0]).end - interval(actions[0]).start, 3600000);

  // 2. Single-day proposal edited backward: must remain a 1-hour single-day event, not multi-day.
  tree = renderCurrent();
  startDateInput(tree, 0).props.onChange({ target: { value: '2026-10-09' } });
  assert.equal(actions[0].date, '2026-10-09');
  assert.equal(actions[0].endDate, '2026-10-09');
  assert.equal(interval(actions[0]).end - interval(actions[0]).start, 3600000);

  // 3. Midnight-ending proposal (23:00-00:00) edited forward & backward keeps next-day endDate.
  tree = renderCurrent();
  startDateInput(tree, 1).props.onChange({ target: { value: '2026-10-15' } });
  assert.equal(actions[1].date, '2026-10-15');
  assert.equal(actions[1].endDate, '2026-10-16');
  assert.equal(interval(actions[1]).end - interval(actions[1]).start, 3600000);

  tree = renderCurrent();
  startDateInput(tree, 1).props.onChange({ target: { value: '2026-10-09' } });
  assert.equal(actions[1].date, '2026-10-09');
  assert.equal(actions[1].endDate, '2026-10-10');
  assert.equal(interval(actions[1]).end - interval(actions[1]).start, 3600000);

  // 4. Multi-day travel proposal preserves explicit multi-day endDate.
  tree = renderCurrent();
  startDateInput(tree, 2).props.onChange({ target: { value: '2026-10-02' } });
  assert.equal(actions[2].date, '2026-10-02');
  assert.equal(actions[2].endDate, '2026-10-05');

  // 5. Travel proposal with missing endDate keeps endDate empty (does not fabricate return date).
  tree = renderCurrent();
  startDateInput(tree, 3).props.onChange({ target: { value: '2026-10-02' } });
  assert.equal(actions[3].date, '2026-10-02');
  assert.equal(actions[3].endDate, '');
});

test('proposal-card-state pure helpers handle removal, subsequence reconciliation, holidays, and date edge cases', () => {
  const statePath = path.join(__dirname, '../modules/assistant/proposal-card-state.ts');
  const loaded = { exports: {} };
  vm.runInThisContext(`(function(exports, require, module) {\n${transpileTs(statePath)}\n})`, {
    filename: statePath,
  })(
    loaded.exports,
    (name) => (name.startsWith('.') ? require(path.resolve(path.dirname(statePath), name)) : require(name)),
    loaded,
  );
  const {
    removeActionAt,
    reconcileSelection,
    updateProposalStartDate,
  } = loaded.exports;

  const a = actionItem('A', { startTime: '09:00', endTime: '10:00' });
  const b = actionItem('B', { startTime: '10:30', endTime: '11:30' });
  const c = actionItem('C', { startTime: '14:00', endTime: '15:00' });
  const x = actionItem('X', { date: '2026-10-20', endDate: '2026-10-20' });
  const y = actionItem('Y', { date: '2026-10-21', endDate: '2026-10-21' });

  // removeActionAt shifts indices above removal down and keeps lower indices intact.
  const removedFirst = removeActionAt([a, b, c], { 2: false }, 0);
  assert.deepEqual(removedFirst.actions.map((item) => item.title), ['B', 'C']);
  assert.deepEqual(removedFirst.selection, { 1: false });

  const removedMiddle = removeActionAt([a, b, c], { 0: false, 2: false }, 1);
  assert.deepEqual(removedMiddle.actions.map((item) => item.title), ['A', 'C']);
  assert.deepEqual(removedMiddle.selection, { 0: false, 1: false });

  const removedOutOfBounds = removeActionAt([a, b], { 1: false }, 9);
  assert.deepEqual(removedOutOfBounds.actions.map((item) => item.title), ['A', 'B']);
  assert.deepEqual(removedOutOfBounds.selection, { 1: false });

  // reconcileSelection without confirmedIndices prefers preserving unchecked duplicates.
  assert.deepEqual(reconcileSelection([a, a, b], [a, b], { 1: false }), { 0: false });
  assert.deepEqual(reconcileSelection([a, a, b], [a, b], { 0: false }), { 0: false });
  // Appending a holiday keeps existing unchecked flags.
  const holiday = {
    type: 'holiday',
    title: '国庆假期',
    date: '2026-10-01',
    endDate: '2026-10-07',
    startTime: '',
    endTime: '',
  };
  assert.deepEqual(reconcileSelection([a, b], [a, b, holiday], { 1: false }), { 1: false });
  // Brand-new proposals reset cleanly regardless of length.
  assert.deepEqual(reconcileSelection([a, b], [x], { 1: false }), {});
  assert.deepEqual(reconcileSelection([a, b], [x, y], { 1: false }), {});
  assert.deepEqual(reconcileSelection([a, b], [x, y, holiday], { 1: false }), {});

  // updateProposalStartDate covers implicit single-day, midnight rollover, clearing, and holidays.
  const implicitSingle = actionItem('隐式单日', { endDate: undefined });
  assert.equal(updateProposalStartDate(implicitSingle, '2026-10-14').endDate, '2026-10-14');

  const implicitMidnight = actionItem('隐式跨午夜', {
    date: '2026-10-11',
    endDate: '',
    startTime: '23:00',
    endTime: '00:00',
  });
  assert.equal(updateProposalStartDate(implicitMidnight, '2026-10-14').endDate, '2026-10-15');
  assert.equal(updateProposalStartDate(implicitMidnight, '').endDate, '');

  const clearedSingle = updateProposalStartDate(a, '');
  assert.equal(clearedSingle.date, '');
  assert.equal(clearedSingle.endDate, '');
  assert.equal(updateProposalStartDate(clearedSingle, '2026-10-18').endDate, '2026-10-18');

  const singleHoliday = { ...holiday, date: '2026-10-11', endDate: '2026-10-11' };
  assert.equal(updateProposalStartDate(singleHoliday, '2026-10-13').endDate, '2026-10-13');
  assert.equal(updateProposalStartDate(holiday, '2026-10-02').endDate, '2026-10-07');
  assert.equal(updateProposalStartDate({ ...holiday, endDate: '' }, '2026-10-02').endDate, '');
});

test('overlap preview retry and card keys remain stable when partial confirm succeeds after editing start date', async () => {
  const harness = createPlanProposalHarness();
  let actions = [
    actionItem('事项A', { date: '2026-10-11', endDate: '2026-10-11' }),
    actionItem('事项B', { date: '2026-10-12', endDate: '2026-10-12' }),
  ];
  let blockFirstConfirm = true;
  const renderCurrent = () =>
    harness.render({
      actions,
      courses: [],
      busy: false,
      onChange: (next) => {
        actions = next;
      },
      onCancel: () => {},
      onConfirm: async (indices) => {
        if (blockFirstConfirm) {
          blockFirstConfirm = false;
          return;
        }
        actions = actions.filter((_, i) => !indices.includes(i)).map((item) => ({ ...item }));
      },
    });

  let tree = renderCurrent();
  const initialCardKeys = findNodes(tree, (n) => n.type === 'article').map((n) => n.key);
  let checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  checkboxes[1].props.onChange({ target: { checked: false } });
  tree = renderCurrent();

  // First confirm hits overlap review without changing actions.
  let confirmButton = findNodes(
    tree,
    (n) => n.type === 'button' && textOf(n).includes('确认'),
  )[0];
  await confirmButton.props.onClick();
  tree = renderCurrent();

  // User edits card 0 start date to resolve overlap, then confirms again.
  const cards = findNodes(tree, (n) => n.type === 'article');
  const card0StartDate = findNodes(cards[0], (n) => n.type === 'input' && n.props.type === 'date')[0];
  card0StartDate.props.onChange({ target: { value: '2026-10-15' } });
  assert.equal(actions[0].date, '2026-10-15');
  assert.equal(actions[0].endDate, '2026-10-15');
  tree = renderCurrent();

  confirmButton = findNodes(
    tree,
    (n) => n.type === 'button' && textOf(n).includes('确认'),
  )[0];
  await confirmButton.props.onClick();
  tree = renderCurrent();

  const remainingCards = findNodes(tree, (n) => n.type === 'article');
  assert.equal(remainingCards.length, 1);
  assert.equal(remainingCards[0].key, initialCardKeys[1], 'remaining card B keeps its original React key');
  checkboxes = findNodes(tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  assert.equal(checkboxes[0].props.checked, false, 'remaining card B stays unchecked after retry confirm');
});

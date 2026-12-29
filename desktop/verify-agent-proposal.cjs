/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { normalizeActions, missingFields, planChanges } = require('./calendar-domain.mjs');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loadedModule = { exports: {} };
  modules.set(filename, loadedModule);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, { filename })(loadedModule.exports, (name) => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    if (/\.tsx?$/.test(resolved)) return loadTs(resolved);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loadedModule);
  return loadedModule.exports;
}
const { createPlanningRequest, composePlanningContext, planRequest, prepareProposalInput } = loadTs(path.join(__dirname, '../lib/agent/index.ts'));
const now = '2026-10-10T10:00:00+08:00';
const date = '2026-10-11';
const meta = { source: 'desktop', capturedAt: now, calendarRevision: 7, complete: true };
const task = (extra = {}) => ({ id: 'task1', title: '半导体物理复习', status: 'inbox', estimatedMinutes: 60, remainingMinutes: 45,
  dueAt: null, source: 'manual', revision: 3, ...extra });
const event = (startTime, endTime, extra = {}) => ({ id: 'meeting', title: '会议', date, startTime, endTime, ...extra });
function snapshots(extra = {}) {
  return { calendar: { ...meta, courses: [], events: [], annotations: [], ...extra.calendar },
    tasks: { ...meta, format: 'records', tasks: [task()], calendarBlocks: [], ...extra.tasks } };
}
function candidate({ selected = false, durationMinutes = 60, dailyWindow = { startTime: '09:00', endTime: '12:00' }, data = snapshots() } = {}) {
  const req = createPlanningRequest('帮我安排明天复习半导体物理', { now, constraints: {
    durationMinutes, dailyWindow, selectedTaskIds: selected ? ['task1'] : [],
  } });
  const result = planRequest(req, composePlanningContext(req, data), { now });
  assert.equal(result.status, 'candidate');
  return result.plan;
}
const adapt = (plan = candidate(), data = snapshots(), extra = {}) => prepareProposalInput(plan, { now: () => now, readContext: async () => data, ...extra });
function ready(result) { assert.equal(result.status, 'ready'); return result.input; }
function refused(result, reason) {
  assert.equal(result.status, 'replan_required');
  assert.equal(result.reason, reason);
  assert.equal('input' in result, false);
  assert.equal('actions' in result, false);
}

test('actual Planner candidate maps to a complete existing Proposal input after one fresh read', async () => {
  let reads = 0;
  const plan = candidate();
  const input = ready(await adapt(plan, snapshots(), { readContext: async (query) => {
    reads++;
    assert.deepEqual(query, { range: plan.timeframe, requiredContext: ['calendar'], selectedTaskIds: [] });
    assert(Object.isFrozen(query) && Object.isFrozen(query.range));
    return snapshots();
  } }));
  assert.equal(reads, 1);
  assert.deepEqual(input, { actions: [{ type: 'upsert', kind: 'event', title: plan.goal, date, endDate: date,
    startTime: '09:00', endTime: '10:00', note: plan.slots[0].reason }], taskId: null, expectedRevision: 7 });
  assert.deepEqual(missingFields(input.actions[0]), []);
  assert.deepEqual(normalizeActions(input.actions), input.actions);
  for (const forbidden of ['id', 'taskId', 'baseRevision', 'confidence', 'fixed', 'completed']) assert.equal(forbidden in input.actions[0], false);
});

test('selected Task maps title and separate taskId with independent task revision', async () => {
  let query;
  const plan = candidate({ selected: true });
  const result = await adapt(plan, snapshots(), { readContext: async (value) => { query = value; return snapshots(); } });
  assert.deepEqual(query.requiredContext, ['calendar', 'tasks']);
  assert.deepEqual(query.selectedTaskIds, ['task1']);
  assert.equal(ready(result).taskId, 'task1');
  assert.equal(result.input.actions[0].title, task().title);
  assert.equal(result.validation.taskRevision, 3);
  assert.equal(result.validation.calendarRevision, 7);
});

test('ordinary candidate does not access unrelated Task data', async () => {
  const data = { calendar: snapshots().calendar, get tasks() { throw new Error('forbidden'); } };
  ready(await adapt(candidate(), data));
});

test('any Calendar version change requires replanning, including non-overlapping changes', async () => {
  const data = snapshots({ calendar: { calendarRevision: 8 } });
  refused(await adapt(candidate(), data), 'calendar_changed');
});

test('Task revision change with unchanged Calendar version requires replanning', async () => {
  refused(await adapt(candidate({ selected: true }), snapshots({ tasks: { tasks: [task({ revision: 4 })] } })), 'task_changed');
});

test('deleted Task never becomes an ordinary unbound event', async () => {
  refused(await adapt(candidate({ selected: true }), snapshots({ tasks: { tasks: [] } })), 'task_deleted');
});

test('blocked, completed, cancelled and zero remaining tasks are rejected even with matching revision', async () => {
  for (const extra of [{ status: 'blocked' }, { status: 'done' }, { status: 'cancelled' }, { remainingMinutes: 0 }]) {
    refused(await adapt(candidate({ selected: true }), snapshots({ tasks: { tasks: [task(extra)] } })), 'task_unavailable');
  }
});

test('new Task linkage outside the candidate date range prevents duplicate scheduling', async () => {
  refused(await adapt(candidate({ selected: true }), snapshots({ tasks: { calendarBlocks: [{ id: 'outside', taskId: 'task1' }] } })), 'task_already_scheduled');
});

test('fresh event taskId association also prevents duplicate scheduling', async () => {
  refused(await adapt(candidate({ selected: true }), snapshots({ calendar: { events: [event('11:00', '12:00', { taskId: 'task1' })] } })), 'task_already_scheduled');
});

test('Task-derived duration must still match the current fact', async () => {
  const req = createPlanningRequest('帮我安排明天复习', { now, constraints: {
    selectedTaskIds: ['task1'], dailyWindow: { startTime: '09:00', endTime: '12:00' },
  } });
  const result = planRequest(req, composePlanningContext(req, snapshots()), { now });
  assert.equal(result.status, 'candidate');
  assert.equal(result.plan.durationSource, 'task_remaining');
  refused(await adapt(result.plan, snapshots({ tasks: { tasks: [task({ remainingMinutes: 30 })] } })), 'task_changed');
});

test('fresh Task deadline cannot precede the candidate end', async () => {
  refused(await adapt(candidate({ selected: true }), snapshots({ tasks: { tasks: [task({ dueAt: `${date}T09:59:59+08:00` })] } })), 'deadline_changed');
  ready(await adapt(candidate({ selected: true }), snapshots({ tasks: { tasks: [task({ dueAt: `${date}T10:00:00+08:00` })] } })));
});

test('fresh time conflict prevents conversion even if a reader supplies an unchanged revision', async () => {
  refused(await adapt(candidate(), snapshots({ calendar: { events: [event('09:30', '10:30')] } })), 'time_conflict');
});

test('adjacent half-open boundaries and completed records do not create a false conflict', async () => {
  ready(await adapt(candidate(), snapshots({ calendar: { events: [event('10:00', '11:00')] } })));
  ready(await adapt(candidate(), snapshots({ calendar: { events: [event('09:00', '10:00', { completed: true })] } })));
});

test('cross-day occupancy and explicit holiday attendance follow the existing Calendar adapter', async () => {
  refused(await adapt(candidate(), snapshots({ calendar: { events: [event('23:00', '09:30', { date: '2026-10-10', endDate: date })] } })), 'time_conflict');
  const course = { id: 'course1', day: 7, activeWeeks: [6], time: '09:00–10:00', name: '课程' };
  const calendar = { courses: [course] };
  refused(await adapt(candidate(), snapshots({ calendar })), 'time_conflict');
  const holiday = { id: 'holiday', kind: 'holiday', title: '假期', date, endDate: date, courseIds: ['course1'], courseRefs: [],
    note: '', source: 'user_confirmed', status: 'active', createdAt: now, updatedAt: now };
  ready(await adapt(candidate(), snapshots({ calendar: { ...calendar, annotations: [holiday] } })));
});

test('clock is checked after the awaited read, rejecting a newly elapsed slot', async () => {
  let clock = now;
  refused(await adapt(candidate(), snapshots(), { now: () => clock, readContext: async () => {
    clock = `${date}T09:00:00+08:00`;
    return snapshots({ calendar: { capturedAt: clock } });
  } }), 'time_elapsed');
});

test('valid next-midnight endDate is preserved and passes existing domain validation', async () => {
  const plan = candidate({ dailyWindow: { startTime: '23:00', endTime: '00:00' } });
  const input = ready(await adapt(plan));
  assert.equal(input.actions[0].endDate, '2026-10-12');
  assert.equal(input.actions[0].endTime, '00:00');
  assert.equal(planChanges(input.actions, { events: [], courses: [], annotations: [] }, new Date(now), () => 'fixture').changes.length, 1);
});

test('malformed or multi-slot candidates cannot generate partial Proposal input', async () => {
  const original = candidate();
  for (const change of [
    (p) => { p.slots = []; },
    (p) => { p.slots.push({ ...p.slots[0] }); },
    (p) => { p.slots[0].durationMinutes = 61; },
    (p) => { p.slots[0].startAt = `${date}T08:00:00+08:00`; },
    (p) => { p.timeframe.endDate = '2026-10-10'; },
    (p) => { p.slots[0].date = '2026-02-30'; },
    (p) => { p.basis.calendarRevision = -1; },
  ]) {
    const plan = structuredClone(original); change(plan);
    let reads = 0;
    const result = await adapt(plan, snapshots(), { readContext: async () => { reads++; return snapshots(); } });
    assert.equal(result.status, 'invalid_candidate');
    assert.equal('input' in result, false);
    assert.equal(reads, 0);
  }
});

test('reader failure or incomplete data never falls back to empty Context', async () => {
  for (const readContext of [async () => { throw new Error('private database detail'); }, async () => ({}),
    async () => snapshots({ calendar: { complete: false } }), async () => snapshots({ calendar: { events: undefined } })]) {
    const result = await adapt(candidate(), snapshots(), { readContext });
    assert.equal(result.status, 'context_unavailable');
    assert.equal('input' in result, false);
    assert.equal(JSON.stringify(result).includes('private database detail'), false);
  }
});

test('stale, future or inconsistent snapshots are rejected before conversion', async () => {
  for (const data of [snapshots({ calendar: { capturedAt: '2026-10-10T09:59:59+08:00' } }),
    snapshots({ calendar: { capturedAt: '2026-10-10T10:00:01+08:00' } }),
    snapshots({ tasks: { calendarRevision: 8 } }), snapshots({ tasks: { capturedAt: '2026-10-10T10:00:01+08:00' } })]) {
    assert.equal((await adapt(candidate({ selected: true }), data)).status, 'context_unavailable');
  }
});

test('preview or unknown entity revisions cannot produce an executable Proposal input', async () => {
  const previewMeta = { source: 'local-preview', calendarRevision: null };
  const preview = snapshots({ calendar: previewMeta, tasks: previewMeta });
  refused(await adapt(candidate({ data: preview }), preview), 'version_unavailable');
  const legacy = snapshots({ tasks: { format: 'legacy', tasks: [{ id: 'task1', title: '复习', status: 'inbox', source: 'manual' }] } });
  refused(await adapt(candidate({ selected: true, data: legacy }), legacy), 'version_unavailable');
});

test('long goals require a reviewed short title rather than silent truncation', async () => {
  const plan = structuredClone(candidate()); plan.goal = '复习'.repeat(65);
  assert.equal((await adapt(plan)).status, 'invalid_candidate');
  assert.equal(ready(await adapt(plan, snapshots(), { title: ' 半导体复习 ' })).actions[0].title, '半导体复习');
  assert.equal(plan.goal.length, 130);
});

test('inputs remain mutable and unchanged, output is independent and frozen', async () => {
  const plan = structuredClone(candidate()), data = snapshots();
  const before = JSON.stringify({ plan, data });
  const result = await adapt(plan, data);
  ready(result);
  assert.equal(JSON.stringify({ plan, data }), before);
  assert.equal(Object.isFrozen(plan), false);
  assert.equal(Object.isFrozen(data.calendar.events), false);
  assert(Object.isFrozen(result) && Object.isFrozen(result.input.actions[0]));
  data.calendar.events.push(event('09:00', '10:00'));
  assert.equal(result.input.actions[0].startTime, '09:00');
});

test('caller edits during the async read cannot change a validated candidate', async () => {
  const plan = structuredClone(candidate());
  const input = ready(await adapt(plan, snapshots(), { readContext: async () => {
    plan.slots[0].startTime = '15:00'; plan.goal = 'changed'; plan.taskId = 'unexpected';
    return snapshots();
  } }));
  assert.equal(input.actions[0].startTime, '09:00');
  assert.notEqual(input.actions[0].title, 'changed');
  assert.equal(input.taskId, null);
});

test('adapter input renders as confirmable in the unchanged PlanProposalCards', async () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { PlanProposalCards } = loadTs(path.join(__dirname, '../modules/assistant/plan-proposal-cards.tsx'));
  const input = ready(await adapt());
  let confirmations = 0;
  const html = renderToStaticMarkup(React.createElement(PlanProposalCards, { actions: input.actions, courses: [], busy: false,
    onChange: () => {}, onCancel: () => {}, onConfirm: async () => { confirmations++; } }));
  assert.match(html, /待确认安排/);
  assert.match(html, /可确认/);
  assert.match(html, /确认 1 项/);
  assert.match(html, /value="09:00"/);
  assert.equal(confirmations, 0);
});

test('isolated store creates pending draft only; existing explicit confirmation saves and links the Task', async (t) => {
  const { PersonalOsStore } = require('./personal-os-store.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-agent-proposal-'));
  const store = new PersonalOsStore(path.join(root, 'test.sqlite'));
  t.after(() => {
    store.close();
    for (const name of fs.readdirSync(root)) fs.unlinkSync(path.join(root, name));
    fs.rmdirSync(root);
  });
  await store.open(path.join(root, 'missing-legacy.json'), { courses: [] });
  store.savePatch({ tasks: [task()] });
  const models = store.listModels();
  const data = snapshots({ calendar: { calendarRevision: models.revision }, tasks: {
    calendarRevision: models.revision, tasks: models.tasks, calendarBlocks: models.calendarBlocks,
  } });
  const plan = candidate({ selected: true, data });
  const stateBefore = JSON.stringify(store.readState());
  const result = await adapt(plan, data);
  const input = ready(result);
  assert.equal(JSON.stringify(store.readState()), stateBefore);
  assert.equal(store.listProposals().length, 0, 'adapter itself creates no draft');
  assert.equal(input.expectedRevision, store.getRevision());
  const proposal = store.createProposal(input.actions, input.taskId, new Date(now));
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.baseRevision, input.expectedRevision);
  assert.equal(store.readState().events.length, 0);
  assert.equal(store.listModels().tasks[0].status, 'inbox');
  const applied = store.applyProposal(proposal.id, new Date(now), [0]);
  assert.equal(applied.changes.length, 1);
  assert.equal(store.readState().events[0].taskId, 'task1');
  assert.equal(store.getProposal(proposal.id).status, 'applied');
});

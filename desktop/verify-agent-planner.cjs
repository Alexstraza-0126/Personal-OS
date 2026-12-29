/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const domain = require('./calendar-domain.mjs');
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const loaded = { exports: {} };
  modules.set(filename, loaded);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, { filename })(loaded.exports, (name) => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loaded);
  return loaded.exports;
}
const { createPlanningRequest, composePlanningContext, planRequest } = loadTs(path.join(__dirname, '../lib/agent/index.ts'));
const { selectEarliestSlot } = loadTs(path.join(__dirname, '../lib/agent/planner/slot-selector.ts'));
const now = '2026-10-10T10:00:00+08:00';
const date = '2026-10-11';
const meta = { source: 'desktop', capturedAt: now, calendarRevision: 7, complete: true };
const event = (id, startTime, endTime, extra = {}) => ({ id, title: id, date, startTime, endTime, ...extra });
const task = (extra = {}) => ({ id: 'task1', title: '半导体物理复习', status: 'inbox', estimatedMinutes: null, remainingMinutes: null, dueAt: null, source: 'manual', revision: 3, ...extra });
const request = (extra = {}) => createPlanningRequest('帮我安排明天复习半导体物理', { now, constraints: {
  durationMinutes: 60, dailyWindow: { startTime: '09:00', endTime: '12:00' }, ...extra,
} });
function context(req, events = [], tasks = [], extra = {}) {
  return composePlanningContext(req, {
    calendar: { ...meta, courses: [], events, annotations: [], ...extra.calendar },
    tasks: { ...meta, format: 'records', tasks, calendarBlocks: [], ...extra.tasks },
  });
}
const run = (req, ctx, clock = now) => planRequest(req, ctx, { now: clock });
const slot = (result) => { assert.equal(result.status, 'candidate'); return result.plan.slots[0]; };

test('ordinary plan chooses earliest continuous fit and only the requested duration', () => {
  const req = request();
  const result = run(req, context(req, [event('meeting', '09:00', '09:30')]));
  assert.equal(slot(result).startTime, '09:30');
  assert.equal(slot(result).endTime, '10:30');
  assert.equal(slot(result).durationMinutes, 60);
  assert.equal(result.plan.taskId, null);
  assert.equal(result.plan.goal, req.userGoal);
  assert.equal(result.plan.confidence.level, 'high');
  assert.equal(result.plan.basis.calendarRevision, 7);
  assert.equal(result.plan.strategy, 'earliest_contiguous_fit');
  assert.match(slot(result).reason, /最早/);
});

test('single selected task uses remaining minutes before estimated minutes', () => {
  const req = request({ durationMinutes: undefined, selectedTaskIds: ['task1'] });
  assert.equal(req.needsClarification, true);
  const result = run(req, context(req, [], [task({ remainingMinutes: 45, estimatedMinutes: 90 })]));
  assert.equal(slot(result).durationMinutes, 45);
  assert.equal(result.plan.taskId, 'task1');
  assert.equal(result.plan.durationSource, 'task_remaining');
  assert.equal(result.plan.basis.taskRevision, 3);
  assert.equal(result.plan.confidence.level, 'limited');
  assert.equal(req.needsClarification, true, 'request itself is not changed by resolving a fact');
});

test('estimate is a fallback and explicit request duration takes precedence', () => {
  const missing = request({ durationMinutes: undefined, selectedTaskIds: ['task1'] });
  const estimated = run(missing, context(missing, [], [task({ estimatedMinutes: 90 })]));
  assert.equal(slot(estimated).durationMinutes, 90);
  assert.equal(estimated.plan.durationSource, 'task_estimate');
  const explicit = request({ durationMinutes: 30, selectedTaskIds: ['task1'] });
  const result = run(explicit, context(explicit, [], [task({ remainingMinutes: 90 })]));
  assert.equal(slot(result).durationMinutes, 30);
  assert.equal(result.plan.durationSource, 'request');
});

test('missing duration returns clarification for both ordinary goals and tasks with unknown duration', () => {
  const generic = request({ durationMinutes: undefined });
  assert.equal(run(generic, { calendar: null, tasks: null }).status, 'clarification_required');
  const selected = request({ durationMinutes: undefined, selectedTaskIds: ['task1'] });
  const result = run(selected, context(selected, [], [task()]));
  assert.equal(result.status, 'clarification_required');
  assert.equal(result.questions[0].field, 'durationMinutes');
  assert.equal('plan' in result, false);
});

test('invalid/ambiguous duration is never silently replaced by a task estimate', () => {
  const req = createPlanningRequest('安排明天复习30分钟或60分钟，09:00-12:00', { now, constraints: { selectedTaskIds: ['task1'] } });
  const result = run(req, context(req, [], [task({ remainingMinutes: 45 })]));
  assert.equal(result.status, 'clarification_required');
  assert(result.questions.some((item) => item.reason === 'ambiguous'));
});

test('zero remaining work is not interpreted as unknown or automatically completed', () => {
  const req = request({ selectedTaskIds: ['task1'] });
  const ctx = context(req, [], [task({ remainingMinutes: 0, estimatedMinutes: 60 })]);
  const result = run(req, ctx);
  assert.equal(result.status, 'clarification_required');
  assert.equal(result.questions[0].reason, 'zero_remaining');
  assert.equal(ctx.tasks.tasks[0].status, 'inbox');
});

test('full occupancy returns no_free_window', () => {
  const req = request();
  const result = run(req, context(req, [event('busy', '09:00', '12:00')]));
  assert.equal(result.status, 'no_solution');
  assert.equal(result.reason, 'no_free_window');
  assert.equal(result.availableMinutes, 0);
});

test('short gaps are not combined even when their sum is enough', () => {
  const req = request();
  const result = run(req, context(req, [event('a', '09:30', '10:00'), event('b', '10:30', '11:00'), event('c', '11:30', '12:00')]));
  assert.equal(result.status, 'no_solution');
  assert.equal(result.reason, 'insufficient_contiguous_time');
  assert.equal(result.availableMinutes, 90);
  assert.equal(result.longestWindowMinutes, 30);
});

test('cross-day occupied intervals clip the next day correctly', () => {
  const req = request();
  const result = run(req, context(req, [event('trip', '23:00', '09:30', { date: '2026-10-10', endDate: date, kind: 'travel' })]));
  assert.equal(slot(result).startTime, '09:30');
  assert.equal(slot(result).date, date);
});

test('multi-day request finds a later day and never combines separate daily windows', () => {
  const req = createPlanningRequest('安排复习', { now, timeframe: { startDate: date, endDate: '2026-10-12' }, constraints: { durationMinutes: 60, dailyWindow: { startTime: '09:00', endTime: '10:00' } } });
  assert.equal(slot(run(req, context(req, [event('full', '09:00', '10:00')]))).date, '2026-10-12');
  const long = { ...req, constraints: { ...req.constraints, durationMinutes: 90 } };
  const result = run(long, context(long));
  assert.equal(result.reason, 'insufficient_contiguous_time');
  assert.equal(result.availableMinutes, 120);
});

test('candidate ending at midnight has next-day endDate and correct UTC timestamps', () => {
  const req = request({ dailyWindow: { startTime: '23:00', endTime: '00:00' } });
  const candidate = slot(run(req, context(req)));
  assert.equal(candidate.endDate, '2026-10-12');
  assert.equal(candidate.endTime, '00:00');
  assert.equal(candidate.startAt, '2026-10-11T15:00:00.000Z');
  assert.equal(candidate.endAt, '2026-10-11T16:00:00.000Z');
});

test('task deadlines are enforced including exact boundary and sub-minute rounding', () => {
  const req = request({ selectedTaskIds: ['task1'] });
  assert.equal(slot(run(req, context(req, [], [task({ dueAt: '2026-10-11T10:00:00+08:00' })]))).endTime, '10:00');
  const early = run(req, context(req, [], [task({ dueAt: '2026-10-11T09:59:59+08:00' })]));
  assert.equal(early.reason, 'deadline_unreachable');
  assert.equal(early.longestWindowMinutes, 59);
  const past = run(req, context(req, [], [task({ dueAt: now })]));
  assert.equal(past.reason, 'deadline_unreachable');
});

test('missing goals, dates and windows return questions without reading Context', () => {
  const unreadable = new Proxy({}, { get() { throw new Error('must not read'); } });
  const req = request();
  assert.equal(run({ ...req, userGoal: '' }, unreadable).questions[0].field, 'goal');
  const unknownDate = createPlanningRequest('安排下周复习', { now });
  assert.equal(run(unknownDate, unreadable).status, 'clarification_required');
  assert.equal(run(request({ dailyWindow: undefined }), unreadable).status, 'clarification_required');
});

test('only explicitly selected existing task ID is linked; title matching never binds one', () => {
  const req = request();
  assert.equal(run(req, context(req, [], [task()])).plan.taskId, null);
  const selected = request({ selectedTaskIds: ['task1'] });
  const completeButMissing = context(req);
  const result = run(selected, completeButMissing);
  assert.equal(result.questions[0].reason, 'task_unavailable');
});

test('multiple task selection and unavailable tasks require clarification', () => {
  const multiple = request({ selectedTaskIds: ['task1', 'task2'] });
  assert.equal(run(multiple, { calendar: null, tasks: null }).questions[0].reason, 'multiple_tasks');
  const req = request({ selectedTaskIds: ['task1'] });
  const base = context(req, [], [task()]);
  for (const status of ['blocked', 'done', 'cancelled']) {
    const ctx = { ...base, tasks: { ...base.tasks, tasks: [{ ...base.tasks.tasks[0], status }] } };
    assert.equal(run(req, ctx).questions[0].reason, 'task_unavailable');
  }
});

test('existing task associations block duplicate scheduling including legacy hints', () => {
  const req = request({ selectedTaskIds: ['task1'] });
  const linked = context(req, [], [task()], { tasks: { calendarBlocks: [{ id: 'outside-range', taskId: 'task1' }] } });
  assert.equal(run(req, linked).questions[0].reason, 'already_scheduled');
  const legacy = context(req, [], [], { tasks: { format: 'legacy', tasks: [{ id: 'task1', title: '复习', status: 'scheduled', source: 'manual', scheduledEventId: 'old' }] } });
  assert.equal(run(req, legacy).questions[0].reason, 'already_scheduled');
  const viaEvent = context(req, [event('linked', '11:00', '12:00', { taskId: 'task1' })], [task()]);
  assert.equal(run(req, viaEvent).questions[0].reason, 'already_scheduled');
});

test('preview and legacy unknown revisions lower confidence instead of inventing authority', () => {
  const req = request({ selectedTaskIds: ['task1'] });
  const metadata = { source: 'local-preview', calendarRevision: null };
  const ctx = context(req, [], [], { calendar: metadata, tasks: { ...metadata, format: 'legacy', tasks: [{ id: 'task1', title: '复习', status: 'inbox', source: 'manual' }] } });
  const result = run(req, ctx);
  assert.equal(result.status, 'candidate');
  assert.equal(result.plan.confidence.level, 'limited');
  assert.equal(result.plan.basis.taskRevision, null);
  assert.equal(result.plan.basis.calendarRevision, null);
  assert.equal(result.plan.confidence.limitations.length, 2);
});

test('non-planning intents cannot read context or silently become schedules', () => {
  const unreadable = new Proxy({}, { get() { throw new Error('must not read'); } });
  for (const text of ['你好', '整理待办']) assert.equal(run(createPlanningRequest(text, { now }), unreadable).status, 'unsupported');
  assert.equal(run(createPlanningRequest('未知目标', { now }), unreadable).status, 'clarification_required');
});

test('incomplete, out-of-range, mismatched or malformed Context never produces a candidate', () => {
  const req = request();
  const ctx = context(req);
  for (const changed of [
    { ...ctx, calendar: null },
    { ...ctx, calendar: { ...ctx.calendar, complete: false } },
    { ...ctx, calendar: { ...ctx.calendar, range: { startDate: '2026-10-12', endDate: '2026-10-12' } } },
    { ...ctx, tasks: { ...ctx.tasks, calendarRevision: 8 } },
    { ...ctx, tasks: { ...ctx.tasks, complete: false, truncated: true } },
    { ...ctx, calendar: { ...ctx.calendar, events: [{ id: 'bad', date, startTime: '10:00', endTime: '09:00' }] } },
  ]) { const result = run(req, changed); assert.equal(result.status, 'invalid_input'); assert.equal(result.reason, 'context'); }
  assert.equal(run(req, ctx, '2026-10-10T10:00:00').reason, 'clock');
  assert.equal(run(req, ctx, '2026-10-09T10:00:00+08:00').reason, 'context');
  assert.equal(run({ ...req, requiredContext: ['calendar', 'tasks', 'diet'] }, ctx).reason, 'request');
});

test('current time moves earliest candidate forward and past ranges yield no windows', () => {
  const req = request();
  const ctx = context(req);
  assert.equal(slot(run(req, ctx, '2026-10-11T09:00:00+08:00')).startTime, '09:01');
  assert.equal(run(req, ctx, '2026-10-12T00:00:00+08:00').reason, 'no_free_window');
});

test('candidate obeys existing domain conflicts, fixed course protection and completed-event rules', () => {
  const req = createPlanningRequest('安排复习', { now, timeframe: { startDate: '2026-10-12', endDate: '2026-10-12' }, constraints: { durationMinutes: 45, dailyWindow: { startTime: '08:00', endTime: '12:00' } } });
  const course = { id: 'c1', name: '课程', day: 1, row: 1, time: '08:30–10:05', activeWeeks: [7] };
  const events = [event('completed', '10:05', '11:00', { date: '2026-10-12', completed: true })];
  const ctx = context(req, events, [], { calendar: { courses: [course] } });
  const result = run(req, ctx);
  const chosen = slot(result);
  assert.equal(chosen.startTime, '10:05');
  const action = { type: 'upsert', title: '仅供领域测试', date: chosen.date, endDate: chosen.endDate, startTime: chosen.startTime, endTime: chosen.endTime };
  assert.doesNotThrow(() => domain.planChanges([action], { courses: [course], events, annotations: [] }, new Date(now), () => 'test-only'));
});

test('same frozen inputs yield identical candidates and no Proposal or mutations', () => {
  const req = request({ selectedTaskIds: ['task1'] });
  const ctx = context(req, [], [task()]);
  const before = JSON.stringify({ req, ctx });
  const a = run(req, ctx), b = run(req, ctx);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify({ req, ctx }), before);
  assert(Object.isFrozen(a.plan));
  assert(Object.isFrozen(a.plan.slots[0]));
  assert(Object.isFrozen(a.plan.confidence.limitations));
  for (const key of ['id', 'proposalId', 'actions', 'applied', 'saved']) assert.equal(key in a.plan, false);
  assert.notEqual(a.plan.timeframe, ctx.calendar.range);
  assert.equal(ctx.tasks.tasks[0].status, 'inbox');
});

test('sub-minute notBefore aligns upward to whole minutes and stays strictly >= notBefore', () => {
  const req = request();
  const ctx = context(req);
  for (const notBefore of ['2026-10-11T09:00:30+08:00', '2026-10-11T09:00:00.001+08:00']) {
    const chosen = slot(planRequest(req, ctx, { now, notBefore }));
    assert.equal(chosen.startTime, '09:01');
    assert.equal(chosen.endTime, '10:01');
    assert.equal(chosen.durationMinutes, 60);
    assert(Date.parse(chosen.startAt) >= Date.parse(notBefore));
    assert.equal(Date.parse(chosen.startAt) % 60000, 0);
    assert.equal(Date.parse(chosen.endAt) % 60000, 0);
  }
  const exact = slot(planRequest(req, ctx, { now, notBefore: '2026-10-11T09:30:00+08:00' }));
  assert.equal(exact.startTime, '09:30');
  assert.equal(exact.endTime, '10:30');
});

test('sub-minute excludedSlots align conservatively on both start and end boundaries', () => {
  const req = request();
  const ctx = context(req);
  const afterEnd = { startAt: '2026-10-11T09:00:00+08:00', endAt: '2026-10-11T10:00:15+08:00' };
  const chosenAfter = slot(planRequest(req, ctx, { now, excludedSlots: [afterEnd] }));
  assert.equal(chosenAfter.startTime, '10:01');
  assert.equal(chosenAfter.endTime, '11:01');
  assert(Date.parse(chosenAfter.startAt) >= Date.parse(afterEnd.endAt));
  assert.equal(Date.parse(chosenAfter.startAt) % 60000, 0);
  assert.equal(Date.parse(chosenAfter.endAt) % 60000, 0);

  const beforeStart = { startAt: '2026-10-11T10:00:30+08:00', endAt: '2026-10-11T11:00:00+08:00' };
  const chosenBefore = slot(planRequest(req, ctx, { now, excludedSlots: [beforeStart] }));
  assert.equal(chosenBefore.startTime, '09:00');
  assert.equal(chosenBefore.endTime, '10:00');
  assert(Date.parse(chosenBefore.endAt) <= Date.parse(beforeStart.startAt));
  assert.equal(Date.parse(chosenBefore.endAt) % 60000, 0);

  const bothEdges = { startAt: '2026-10-11T09:59:45+08:00', endAt: '2026-10-11T10:30:15+08:00' };
  const skippedLeft = slot(planRequest(req, ctx, { now, excludedSlots: [bothEdges] }));
  assert.equal(skippedLeft.startTime, '10:31');
  assert.equal(skippedLeft.endTime, '11:31');
  assert(Date.parse(skippedLeft.startAt) >= Date.parse(bothEdges.endAt));

  const sliver = [
    { startAt: '2026-10-11T09:00:00+08:00', endAt: '2026-10-11T09:30:20+08:00' },
    { startAt: '2026-10-11T09:30:40+08:00', endAt: '2026-10-11T10:00:10+08:00' },
  ];
  const pastSliver = slot(planRequest(req, ctx, { now, excludedSlots: sliver }));
  assert.equal(pastSliver.startTime, '10:01');
  assert.equal(pastSliver.endTime, '11:01');
});

test('rounding-induced short intervals advance to the next slot or return valid no_solution', () => {
  const req = request();
  const withSecondGap = context(req, [event('mid', '10:00', '10:30')]);
  const advanced = slot(planRequest(req, withSecondGap, { now, notBefore: '2026-10-11T09:00:30+08:00' }));
  assert.equal(advanced.startTime, '10:30');
  assert.equal(advanced.endTime, '11:30');

  const shrunkBelowDuration = slot(planRequest(req, context(req), {
    now,
    notBefore: '2026-10-11T09:00:30+08:00',
    excludedSlots: [{ startAt: '2026-10-11T10:00:45+08:00', endAt: '2026-10-11T10:30:00+08:00' }],
  }));
  assert.equal(shrunkBelowDuration.startTime, '10:30');
  assert.equal(shrunkBelowDuration.endTime, '11:30');

  const tightReq = request({ dailyWindow: { startTime: '09:00', endTime: '10:00' } });
  const tightCtx = context(tightReq);
  const shortByNotBefore = planRequest(tightReq, tightCtx, { now, notBefore: '2026-10-11T09:00:01+08:00' });
  assert.equal(shortByNotBefore.status, 'no_solution');
  assert.equal(shortByNotBefore.reason, 'insufficient_contiguous_time');
  assert.equal(shortByNotBefore.availableMinutes, 59);
  assert.equal(shortByNotBefore.longestWindowMinutes, 59);

  const shortByExcludedStart = planRequest(req, context(req), {
    now,
    excludedSlots: [{ startAt: '2026-10-11T09:59:45+08:00', endAt: '2026-10-11T12:00:00+08:00' }],
  });
  assert.equal(shortByExcludedStart.status, 'no_solution');
  assert.equal(shortByExcludedStart.reason, 'insufficient_contiguous_time');
  assert.equal(shortByExcludedStart.availableMinutes, 59);
  assert.equal(shortByExcludedStart.longestWindowMinutes, 59);

  const sliversOnly = planRequest(tightReq, tightCtx, {
    now,
    excludedSlots: [{ startAt: '2026-10-11T09:00:30+08:00', endAt: '2026-10-11T09:59:30+08:00' }],
  });
  assert.equal(sliversOnly.status, 'no_solution');
  assert.equal(sliversOnly.reason, 'no_free_window');
  assert.equal(sliversOnly.availableMinutes, 0);
  assert.equal(sliversOnly.longestWindowMinutes, 0);
});

test('selectEarliestSlot defensively aligns sub-minute free slot bounds to whole minutes', () => {
  const shortSlot = [{
    date, endDate: date, startTime: '09:00', endTime: '10:00',
    startAt: '2026-10-11T09:00:15+08:00', endAt: '2026-10-11T10:00:45+08:00', durationMinutes: 60.5,
  }];
  const insufficient = selectEarliestSlot(shortSlot, 60, null, now);
  assert.equal(insufficient.status, 'no_solution');
  assert.equal(insufficient.reason, 'insufficient_contiguous_time');
  assert.equal(insufficient.availableMinutes, 59);
  assert.equal(insufficient.longestWindowMinutes, 59);

  const fitSlot = [{
    date, endDate: date, startTime: '09:00', endTime: '10:01',
    startAt: '2026-10-11T09:00:15+08:00', endAt: '2026-10-11T10:01:45+08:00', durationMinutes: 61.5,
  }];
  const selected = selectEarliestSlot(fitSlot, 60, null, now);
  assert.equal(selected.status, 'selected');
  assert.equal(selected.startAt, '2026-10-11T01:01:00.000Z');
  assert.equal(selected.endAt, '2026-10-11T02:01:00.000Z');
  assert.equal(Date.parse(selected.startAt) % 60000, 0);
  assert.equal(Date.parse(selected.endAt) % 60000, 0);
});

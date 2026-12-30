/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const domain = require('./calendar-domain.mjs');
const { PersonalOsStore } = require('./personal-os-store.cjs');

// Run the actual TS modules using the already installed compiler, without generated repo files.
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const module = { exports: {} };
  modules.set(filename, module);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, { filename })(module.exports, (name) => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(filename), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, module);
  return module.exports;
}
const { readCalendarContext, readTaskContext, calculateAvailability, ContextReadError } = loadTs(path.join(__dirname, '../lib/agent/index.ts'));
const capturedAt = '2026-09-27T00:00:00+08:00';
const metadata = { source: 'desktop', capturedAt, calendarRevision: 5, complete: true };
const range = { startDate: '2026-09-28', endDate: '2026-09-28' };
const course = { id: 'c1', name: '课程', day: 1, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [5, 6] };
const event = (id, startTime, endTime, extra = {}) => ({ id, title: id, date: range.startDate, startTime, endTime, ...extra });
const snapshot = (extra = {}) => ({ ...metadata, courses: [], events: [], annotations: [], ...extra });
const options = (extra = {}) => ({ now: capturedAt, minDurationMinutes: 30, dailyWindow: { startTime: '08:00', endTime: '18:00' }, ...extra });
const times = (availability) => availability.freeSlots.map((slot) => `${slot.date} ${slot.startTime}/${slot.endDate} ${slot.endTime}`);
const holiday = (extra = {}) => ({ id: 'h1', kind: 'holiday', title: '确认假期', date: range.startDate, endDate: range.startDate,
  courseIds: ['c1'], note: '', source: 'user_confirmed', status: 'active', createdAt: capturedAt, updatedAt: capturedAt, courseRefs: [], ...extra });
const task = (id, extra = {}) => ({ id, title: id, status: 'inbox', estimatedMinutes: null, remainingMinutes: null,
  dueAt: null, source: 'manual', revision: 3, ...extra });
const tasks = (list, extra = {}) => ({ ...metadata, format: 'records', tasks: list, calendarBlocks: [], ...extra });
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const errorCode = (code) => (error) => error instanceof ContextReadError && error.code === code;

test('calendar uses effective courses and only explicit scoped holiday attendance', () => {
  const other = { ...course, id: 'c2', time: '10:20–11:55' };
  const context = readCalendarContext(snapshot({ courses: [course, other], annotations: [holiday()] }), range);
  assert.deepEqual(context.events.map((item) => item.id), ['course:c2:5']);
  assert.equal(context.events[0].fixed, true);
  assert.equal(context.events[0].startAt, '2026-09-28T02:20:00.000Z');
  assert.equal(context.calendarRevision, 5);
  const nationalHoliday = { startDate: '2026-10-05', endDate: '2026-10-05' };
  assert.equal(readCalendarContext(snapshot({ courses: [course] }), nationalHoliday).events.length, 1, 'national holiday alone does not remove attendance');
  assert.equal(readCalendarContext(snapshot({ courses: [course, other], annotations: [holiday({ courseIds: [] })] }), range).events.length, 0);
});

test('calendar preserves crossing events, drops boundary-only intervals and keeps completed facts', () => {
  const context = readCalendarContext(snapshot({ events: [
    event('cross', '23:00', '09:00', { date: '2026-09-27', endDate: range.startDate }),
    event('ended', '23:00', '00:00', { date: '2026-09-27' }),
    event('future', '00:00', '01:00', { date: '2026-09-29' }),
    event('done', '10:00', '11:00', { completed: true }),
  ] }), range);
  assert.deepEqual(context.events.map((item) => item.id), ['cross', 'done']);
  assert.equal(context.events[1].blocksTime, false);
  assert.equal(context.events[0].date, '2026-09-27', 'preserve original interval, do not pretend it starts today');
});

test('calendar legacy coordinates and multi-row course fallback match domain intervals', () => {
  const context = readCalendarContext(snapshot({ courses: [{ ...course, time: '', span: 2 }],
    events: [{ id: 'legacy', title: '旧日程', week: 5, day: 1, row: 3 }] }), range);
  assert.equal(context.events[0].endTime, '11:55');
  assert.equal(context.events[1].startTime, '14:30');
  assert.equal(context.events[1].endTime, '16:05');
});

test('missing, incomplete, invalid or duplicate data fails closed', () => {
  assert.throws(() => readCalendarContext(snapshot({ complete: false }), range), errorCode('INCOMPLETE_SNAPSHOT'));
  for (const changes of [
    { courses: undefined }, { annotations: undefined }, { calendarRevision: null },
    { events: [event('bad', '12:00', '11:00')] }, { events: [event('dup', '10:00', '11:00'), event('dup', '12:00', '13:00')] },
    { events: [{ id: 'missing', title: '无时间' }] }, { courses: [{ ...course, activeWeeks: [5, 5] }] },
    { annotations: [holiday({ endDate: '2026-02-30' })] }, { events: [event('bad', '10:00', '11:00', { completed: 'false' })] },
    { capturedAt: '2026-09-27T24:00:00Z' }, { capturedAt: '2026-09-27T00:00:00' },
  ]) assert.throws(() => readCalendarContext(snapshot(changes), range), errorCode('INVALID_INPUT'));
  assert.equal(readCalendarContext(snapshot({ source: 'local-preview', calendarRevision: null }), range).calendarRevision, null);
});

test('date ranges enforce 1–7 actual calendar days without silent truncation', () => {
  for (const request of [
    { startDate: '2026-02-30', endDate: '2026-03-01' },
    { startDate: '2026-09-29', endDate: '2026-09-28' },
    { startDate: '2026-09-28', endDate: '2026-10-05' },
  ]) assert.throws(() => readCalendarContext(snapshot(), request), errorCode('INVALID_RANGE'));
  assert.equal(readCalendarContext(snapshot(), { startDate: '2026-09-28', endDate: '2026-10-04' }).range.endDate, '2026-10-04');
});

test('availability merges overlap and adjacency, ignores completed blocks, includes fixed events', () => {
  const context = readCalendarContext(snapshot({ events: [
    event('a', '09:00', '11:00'), event('b', '10:00', '12:00'), event('c', '12:00', '13:00', { fixed: true }),
    event('done', '14:00', '17:00', { completed: true }), event('d', '17:30', '18:00'),
  ] }), range);
  const result = calculateAvailability(context, options());
  assert.deepEqual(result.freeSlots.map((item) => [item.startTime, item.endTime, item.durationMinutes]), [['08:00', '09:00', 60], ['13:00', '17:30', 270]]);
});

test('availability clips cross-day and multi-day occupancy to each explicit daily window', () => {
  const context = readCalendarContext(snapshot({ events: [event('trip', '23:00', '09:00', { date: '2026-09-27', endDate: '2026-09-29', kind: 'travel' })] }),
    { startDate: '2026-09-28', endDate: '2026-09-29' });
  assert.deepEqual(times(calculateAvailability(context, options())), ['2026-09-29 09:00/2026-09-29 18:00']);
});

test('empty calendars, whole-day windows and midnight ends retain correct dates', () => {
  const context = readCalendarContext(snapshot(), range);
  const full = calculateAvailability(context, options({ dailyWindow: { startTime: '00:00', endTime: '00:00' } }));
  assert.deepEqual(times(full), ['2026-09-28 00:00/2026-09-29 00:00']);
  assert.equal(full.freeSlots[0].durationMinutes, 1440);
  const busy = readCalendarContext(snapshot({ events: [event('night', '23:00', '00:00')] }), range);
  assert.deepEqual(times(calculateAvailability(busy, options({ dailyWindow: { startTime: '22:00', endTime: '00:00' } }))), ['2026-09-28 22:00/2026-09-28 23:00']);
});

test('future-only slots use next minute, respect minimum duration and report no solution', () => {
  const context = readCalendarContext(snapshot(), range);
  assert.equal(calculateAvailability(context, options({ now: '2026-09-28T09:00:00+08:00' })).freeSlots[0].startTime, '09:01');
  assert.equal(calculateAvailability(context, options({ now: '2026-09-28T09:00:33+08:00' })).freeSlots[0].startTime, '09:01');
  assert.equal(calculateAvailability(context, options({ now: '2026-09-28T17:30:00+08:00' })).freeSlots.length, 0);
  assert.equal(calculateAvailability(context, options({ now: '2026-09-30T09:00:00+08:00' })).freeSlots.length, 0);
  assert.equal(calculateAvailability(readCalendarContext(snapshot({ events: [event('full', '08:00', '18:00')] }), range), options()).freeSlots.length, 0);
});

test('availability rejects invalid duration, implicit overnight preferences and inconsistent context', () => {
  const context = readCalendarContext(snapshot(), range);
  for (const change of [{ minDurationMinutes: 0 }, { minDurationMinutes: NaN }, { minDurationMinutes: 30.5 },
    { dailyWindow: { startTime: '22:00', endTime: '06:00' } }, { now: '2026-09-26T23:00:00+08:00' }]) {
    assert.throws(() => calculateAvailability(context, options(change)), errorCode('INVALID_INPUT'));
  }
  assert.throws(() => calculateAvailability({ ...context, complete: false }, options()), errorCode('INCOMPLETE_SNAPSHOT'));
  const withEvent = readCalendarContext(snapshot({ events: [event('a', '09:00', '10:00')] }), range);
  assert.throws(() => calculateAvailability({ ...withEvent, events: [{ ...withEvent.events[0], blocksTime: false }] }, options()), errorCode('INVALID_INPUT'));
});

test('returned free windows agree with existing planChanges conflict validation', () => {
  // Vary gaps, adjacency and overlap; do not verify the calculator with a copy of its algorithm.
  for (let step = 0; step < 20; step++) {
    const minute = step * 3;
    const state = snapshot({ courses: [course], events: [event('fixed', `13:${String(minute).padStart(2, '0')}`, '15:00', { fixed: true })] });
    const free = calculateAvailability(readCalendarContext(state, range), options({ minDurationMinutes: 1 }));
    for (const window of free.freeSlots) {
      const action = { type: 'upsert', title: '验证窗口', date: window.date, endDate: window.endDate, startTime: window.startTime, endTime: window.endTime };
      assert.doesNotThrow(() => domain.planChanges([action], state, new Date(capturedAt), () => `new-${step}`));
    }
    // Every unoccupied minute in the requested day must appear, so missed gaps are detected too.
    const occupied = [...domain.effectiveCourses(state.courses, state.annotations), ...state.events];
    for (let m = 8 * 60; m < 18 * 60; m++) {
      const at = Date.parse(`${range.startDate}T00:00:00+08:00`) + m * 60000;
      const expectedBusy = occupied.some((item) => { const t = domain.interval(item); return t.start <= at && at < t.end; });
      const actualFree = free.freeSlots.some((item) => Date.parse(item.startAt) <= at && at < Date.parse(item.endAt));
      assert.equal(actualFree, !expectedBusy);
    }
  }
});

test('task records retain unknown fields, zero values, status, revision and real block associations', () => {
  const context = readTaskContext(tasks([task('one'), task('zero', { remainingMinutes: 0, estimatedMinutes: 60, status: 'blocked', dueAt: '2026-10-01T10:00:00+08:00' }),
    task('done', { status: 'done' }), task('cancelled', { status: 'cancelled' })], { calendarBlocks: [{ id: 'block1', taskId: 'one' }, { id: 'block2', taskId: 'one' }] }));
  assert.equal(context.tasks.length, 2);
  assert.equal(context.tasks[0].estimatedMinutes, null);
  assert.equal(context.tasks[0].revision, 3);
  assert.deepEqual(context.tasks[0].calendarBlockIds, ['block1', 'block2']);
  assert.equal(context.tasks[1].remainingMinutes, 0);
  assert.equal(context.tasks[1].status, 'blocked');
  assert.equal(context.tasks[1].dueAt, '2026-10-01T10:00:00+08:00');
  assert.equal(readTaskContext(tasks([task('done', { status: 'done' })]), { includeCompleted: true }).tasks.length, 1);
});

test('legacy task mapping preserves hint without inventing version, duration or authoritative link', () => {
  const context = readTaskContext({ ...metadata, format: 'legacy', tasks: [{ id: 'old', title: '旧待办', status: 'scheduled', source: 'manual', scheduledEventId: 'event-old' }] });
  assert.deepEqual(context.tasks[0], { id: 'old', title: '旧待办', status: 'ready', source: 'manual', revision: null, estimatedMinutes: null,
    remainingMinutes: null, dueAt: null, calendarBlockIds: null, legacyScheduledEventId: 'event-old' });
});

test('task selection and truncation explicitly distinguish empty, missing and partial results', () => {
  const source = tasks([task('one'), task('two'), task('three')]);
  const partial = readTaskContext(source, { limit: 2 });
  assert.equal(partial.totalMatching, 3);
  assert.equal(partial.truncated, true);
  assert.equal(partial.complete, false);
  assert.deepEqual(readTaskContext(source, { taskIds: ['two'] }).tasks.map((item) => item.id), ['two']);
  assert.equal(readTaskContext(source, { taskIds: [] }).tasks.length, 0);
  assert.throws(() => readTaskContext(source, { taskIds: ['absent'] }), errorCode('MISSING_TASK'));
  assert.equal(readTaskContext(tasks([])).complete, true);
});

test('invalid tasks and incomplete associations cannot become trustworthy empty context', () => {
  for (const changes of [{ status: 'scheduled' }, { revision: undefined }, { dueAt: '2026-02-30T10:00:00Z' }, { estimatedMinutes: -1 }, { remainingMinutes: undefined }]) {
    assert.throws(() => readTaskContext(tasks([task('bad', changes)])), errorCode('INVALID_INPUT'));
  }
  assert.throws(() => readTaskContext(tasks([task('dup'), task('dup')])), errorCode('INVALID_INPUT'));
  assert.throws(() => readTaskContext(tasks([], { calendarBlocks: [{ id: 'orphan', taskId: 'missing' }] })), errorCode('INVALID_INPUT'));
  assert.throws(() => readTaskContext(tasks([], { calendarBlocks: undefined })), errorCode('INVALID_INPUT'));
  assert.throws(() => readTaskContext(tasks([]), { limit: 0 }), errorCode('INVALID_INPUT'));
});

test('adapters do not mutate input, expose private fields or return mutable aliases', () => {
  const input = snapshot({ courses: [course], events: [event('event', '12:00', '13:00', { note: 'private', storedPath: '/private' })], aiConfig: { key: 'private-key' }, health: { weight: 60 } });
  const before = JSON.stringify(input);
  const context = readCalendarContext(freeze(input), range);
  const result = calculateAvailability(context, options());
  const taskInput = tasks([task('one', { note: 'private-note', attachment: '/private-file' })]);
  const taskBefore = JSON.stringify(taskInput);
  const taskContext = readTaskContext(freeze(taskInput));
  assert.equal(JSON.stringify(input), before);
  assert.equal(JSON.stringify(taskInput), taskBefore);
  assert.equal(JSON.stringify([context, taskContext, result]).includes('private'), false);
  assert(Object.isFrozen(context.events[0]));
  assert(Object.isFrozen(taskContext.tasks[0].calendarBlockIds));
  assert(Object.isFrozen(result.freeSlots));
  assert.throws(() => context.events.push(event('new', '10:00', '11:00')), TypeError);
  const mutable = snapshot({ events: [event('one', '10:00', '11:00')] });
  readCalendarContext(mutable, range);
  assert.equal(Object.isFrozen(mutable), false);
  assert.equal(Object.isFrozen(mutable.events[0]), false);
});

test('real SQLite readState/listModels snapshots adapt without changing records, proposals or revisions', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-agent-context-'));
  let store;
  try {
    const legacyFile = path.join(root, 'legacy.json');
    fs.writeFileSync(legacyFile, JSON.stringify({ courses: [course], events: [event('linked', '12:00', '13:00', { taskId: 'task-one' })],
      tasks: [{ id: 'task-one', title: '复习', status: 'scheduled', source: 'manual', scheduledEventId: 'linked' }] }));
    store = await new PersonalOsStore(path.join(root, 'test.sqlite')).open(legacyFile, {});
    store.createProposal([{ type: 'upsert', title: '待确认', date: range.startDate, startTime: '16:00', endTime: '17:00' }], null, new Date(capturedAt));
    const before = JSON.stringify({ state: store.readState(), models: store.listModels(), proposals: store.listProposals() });
    const state = store.readState(), models = store.listModels();
    const meta = { ...metadata, calendarRevision: models.revision };
    const calendar = readCalendarContext({ ...meta, courses: state.courses, events: models.calendarBlocks, annotations: models.annotations }, range);
    const taskContext = readTaskContext({ ...meta, format: 'records', tasks: models.tasks, calendarBlocks: models.calendarBlocks });
    const legacy = readTaskContext({ ...meta, format: 'legacy', tasks: state.tasks });
    assert.equal(calendar.events.find((item) => item.id === 'linked').taskId, 'task-one');
    assert.deepEqual(taskContext.tasks[0].calendarBlockIds, ['linked']);
    assert.equal(legacy.tasks[0].legacyScheduledEventId, 'linked');
    assert(calculateAvailability(calendar, options()).freeSlots.some((item) => item.startTime === '13:00' && item.endTime === '18:00'), 'pending proposal is not saved occupancy');
    assert.equal(JSON.stringify({ state: store.readState(), models: store.listModels(), proposals: store.listProposals() }), before);
    const revisionBefore = models.revision;
    store.savePatch({ tasks: [{ ...state.tasks[0], title: '更新后的任务' }] });
    const changedModels = store.listModels();
    const updated = readTaskContext({ ...meta, format: 'records', tasks: changedModels.tasks, calendarBlocks: changedModels.calendarBlocks });
    assert.equal(changedModels.revision, revisionBefore);
    assert(updated.tasks[0].revision > taskContext.tasks[0].revision, 'task revision changes independently of calendar revision');
  } finally {
    store?.close();
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'Unsafe cleanup');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

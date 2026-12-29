/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const cache = new Map();
function loadTs(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const loaded = { exports: {} }; cache.set(file, loaded);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${code}\n})`, { filename: file })(loaded.exports, name => {
    if (!name.startsWith('.')) return require(name);
    const resolved = path.resolve(path.dirname(file), name);
    return path.extname(resolved) ? require(resolved) : loadTs(`${resolved}.ts`);
  }, loaded);
  return loaded.exports;
}
const agent = loadTs(path.resolve(__dirname, '../lib/agent/index.ts'));
const { selectEarliestSlot } = loadTs(path.resolve(__dirname, '../lib/agent/planner/slot-selector.ts'));
const { buildCandidatePlan } = loadTs(path.resolve(__dirname, '../lib/agent/planner/candidate-builder.ts'));
const { assertCurrentPlanningResponse, requestedPlanningDate } = loadTs(path.resolve(__dirname, '../lib/planning-response-guard.ts'));
const { timestampChatMessage, chatMessageTime, chatMessageContext } = loadTs(path.resolve(__dirname, '../lib/chat-message.ts'));
const { PersonalOsStore } = require('./personal-os-store.cjs');
const os = require('node:os');
const morning = '2026-10-13T09:00:00+08:00', afternoon = '2026-10-13T14:00:30+08:00';
function snapshots(clock = morning, tasks = []) {
  const meta = { source: 'desktop', capturedAt: clock, calendarRevision: 1, complete: true };
  return { calendar: { ...meta, courses: [], events: [], annotations: [] }, tasks: { ...meta, format: 'records', tasks, calendarBlocks: [] } };
}
function request(text = '安排今天复习60分钟，09:00-18:00') { return agent.createPlanningRequest(text, { now: morning }); }
function plan(req, now = afternoon, tasks = []) { return agent.planRequest(req, agent.composePlanningContext(req, snapshots(morning, tasks)), { now }); }

test('a morning availability snapshot is clipped again when selection happens in the afternoon', () => {
  const req = request(), context = agent.composePlanningContext(req, snapshots());
  const old = agent.calculateAvailability(context.calendar, { now: morning, minDurationMinutes: 1, dailyWindow: req.constraints.dailyWindow });
  const result = selectEarliestSlot(old.freeSlots, 60, null, afternoon);
  assert.equal(result.status, 'selected');
  assert.equal(result.startAt, '2026-10-13T06:01:00.000Z');
  assert.equal(old.freeSlots[0].startTime, '09:01', 'caller snapshot is not mutated');
});

test('candidate builder cannot emit an expired slot even if its caller bypasses selection', () => {
  const req = request(), { calendar } = agent.composePlanningContext(req, snapshots());
  assert.throws(() => buildCandidatePlan(req, calendar, null,
    { startAt: '2026-10-13T01:30:00.000Z', endAt: '2026-10-13T02:30:00.000Z' }, 'request', afternoon), /当前时间/);
});

test('morning request planned in afternoon uses the current clock and only remaining duration', () => {
  const result = plan(request());
  assert.equal(result.status, 'candidate');
  assert.equal(result.plan.slots[0].startTime, '14:01');
  assert.equal(result.plan.slots[0].endTime, '15:01');
  assert(Date.parse(result.plan.slots[0].startAt) >= Date.parse(afternoon));
  assert.equal(result.plan.basis.calculatedAt, new Date(afternoon).toISOString());
});

test('today with all requested time elapsed returns no solution; explicit past date asks clarification', () => {
  assert.equal(plan(request('安排今天复习60分钟，09:00-12:00')).reason, 'no_free_window');
  assert.equal(plan(request(), '2026-10-13T23:59:59+08:00').reason, 'no_free_window');
  const past = request('安排2026-10-12复习60分钟，09:00-18:00');
  assert.equal(agent.planRequest(past, { calendar: null, tasks: null }, { now: afternoon }).status, 'clarification_required');
});

test('future and multi-day requests keep future windows; midnight uses Beijing date', () => {
  const future = plan(request('安排明天复习60分钟，09:00-18:00'));
  assert.equal(future.plan.slots[0].date, '2026-10-14'); assert.equal(future.plan.slots[0].startTime, '09:00');
  const cross = plan(request('安排2026-10-13到2026-10-14复习60分钟，09:00-12:00'));
  assert.equal(cross.plan.slots[0].date, '2026-10-14');
  const acrossMidnight = plan(request('安排2026-10-13到2026-10-14复习30分钟，00:00-23:59'), '2026-10-13T16:00:00Z');
  assert.equal(acrossMidnight.plan.slots[0].date, '2026-10-14'); assert.equal(acrossMidnight.plan.slots[0].startTime, '00:01');
});

test('expired deadline prevents candidates and clipping cannot count elapsed time as available', () => {
  const req = agent.createPlanningRequest('安排今天复习60分钟，09:00-18:00', { now: morning, constraints: { selectedTaskIds: ['t'] } });
  const task = { id: 't', title: '复习', status: 'inbox', estimatedMinutes: 60, remainingMinutes: 60, dueAt: '2026-10-13T13:00:00+08:00', source: 'manual', revision: 1 };
  assert.equal(plan(req, afternoon, [task]).reason, 'deadline_unreachable');
  const context = agent.composePlanningContext(request(), snapshots());
  const free = agent.calculateAvailability(context.calendar, { now: morning, minDurationMinutes: 1, dailyWindow: { startTime: '09:00', endTime: '15:00' } });
  const result = selectEarliestSlot(free.freeSlots, 60, null, afternoon);
  assert.equal(result.status, 'no_solution'); assert.equal(result.availableMinutes, 59);
});

test('application rereads now after asynchronous Context loading before planning', async () => {
  let clock = morning, reads = 0;
  const result = await agent.runPlanningAgent('安排今天复习60分钟，09:00-18:00', {
    now: () => clock,
    readContext: async () => { reads++; clock = afternoon; return snapshots(clock); },
  });
  assert.equal(result.status, 'proposal'); assert.equal(result.input.actions[0].startTime, '14:01'); assert.equal(reads, 2);
  let expiredReads = 0;
  const expired = await agent.runPlanningAgent('安排今天复习60分钟，09:00-12:00', {
    now: () => afternoon, readContext: async () => { expiredReads++; return snapshots(afternoon); },
  });
  assert.equal(expired.status, 'no_solution'); assert.equal(expiredReads, 1, 'does not reach Proposal adapter');
});

test('selector rejects missing clock and excludes wholly elapsed cached windows', () => {
  assert.throws(() => selectEarliestSlot([], 60, null), /时间戳/);
  const context = agent.composePlanningContext(request(), snapshots());
  const old = agent.calculateAvailability(context.calendar, { now: morning, minDurationMinutes: 1, dailyWindow: { startTime: '09:00', endTime: '12:00' } });
  const result = selectEarliestSlot(old.freeSlots, 60, null, afternoon);
  assert.equal(result.reason, 'no_free_window'); assert.equal(result.availableMinutes, 0);
});

const action = (date, startTime = '14:00', endTime = '16:00') => ({ type: 'upsert', title: '作业', date, startTime, endTime });
test('reported Friday follow-up resolves October 16, and provider dates are checked before Proposal', () => {
  const at = new Date('2026-10-13T16:40:00+08:00'), input = '周五下午，大概2h';
  assert.equal(agent.routeAgentIntent(input).intent, 'unknown', 'this follow-up uses the existing provider path');
  assert.equal(requestedPlanningDate(input, at), '2026-10-16');
  assert.throws(() => assertCurrentPlanningResponse([action('2026-10-02')], input, at, at), /已经过去/);
  assert.throws(() => assertCurrentPlanningResponse([action('2026-10-23')], input, at, at), /2026-10-16.*不一致/);
  const correct = [action('2026-10-16')], before = JSON.stringify(correct);
  assert.doesNotThrow(() => assertCurrentPlanningResponse(correct, input, at, at));
  assert.equal(JSON.stringify(correct), before);
});

test('provider response uses request date but validates time at completion, including midnight', () => {
  const sent = new Date('2026-10-13T23:59:30+08:00'), received = new Date('2026-10-14T00:00:30+08:00');
  assert.equal(requestedPlanningDate('明天复习', sent), '2026-10-14');
  assert.doesNotThrow(() => assertCurrentPlanningResponse([action('2026-10-14')], '明天复习', sent, received));
  assert.throws(() => assertCurrentPlanningResponse([action('2026-10-14', '00:00', '01:00')], '明天复习', sent, received), /已经过去/);
  assert.equal(requestedPlanningDate('原日期2026-10-02，请重新排期', sent), undefined);
  assert.equal(requestedPlanningDate('2026-10-14到2026-10-15旅行', sent), undefined);
  assert.doesNotThrow(() => assertCurrentPlanningResponse([{ type: 'holiday', title: '假期', date: '2026-10-01', endDate: '2026-10-07' }], '', sent, received));
});

test('new messages store real timestamps; legacy messages remain explicitly undated', () => {
  const old = { role: 'user', text: '旧消息' }, before = JSON.stringify(old);
  assert.equal(chatMessageTime(old.createdAt), null);
  for (const value of ['', 'bad', '2026-10-13T09:00:00']) assert.equal(chatMessageTime(value), null);
  const newMessage = timestampChatMessage({ role: 'user', text: '今天安排' }, new Date('2026-10-13T16:30:00Z'));
  assert.equal(newMessage.createdAt, '2026-10-13T16:30:00.000Z');
  assert.equal(chatMessageTime(newMessage.createdAt).label, '2026-10-14 00:30');
  assert.match(chatMessageContext(newMessage, newMessage.text), /2026-10-14 00:30.*北京时间/);
  assert.match(chatMessageContext(old, old.text), /时间未记录/);
  assert.equal(JSON.stringify(old), before);
});

test('chatMessageTime rejects rolled-over dates, out-of-bounds times/offsets, and preserves valid fractional/offset timestamps', () => {
  for (const invalid of [
    '2026-02-30T10:00:00Z',
    '2026-02-29T10:00:00Z',
    '1900-02-29T00:00:00Z',
    '2026-04-31T12:00:00+08:00',
    '2026-06-31T23:59:59+08:00',
    '2026-00-10T10:00:00Z',
    '2026-13-01T10:00:00Z',
    '2026-05-00T10:00:00Z',
    '2026-05-01T24:00:00Z',
    '2026-05-01T25:00:00Z',
    '2026-05-01T12:60:00Z',
    '2026-05-01T12:00:60Z',
    '2026-05-01T12:00:00+25:00',
    '2026-05-01T12:00:00-24:00',
    '2026-05-01T12:00:00+08:60',
    '2026-05-01T12:00:00+25:99',
    '0000-01-01T00:00:00+08:00',
    '9999-12-31T20:00:00Z',
    '2026-10-13',
    '2026-10-13 09:00:00Z',
    '2026-10-13T09:00:00.1234Z',
  ]) {
    assert.equal(chatMessageTime(invalid), null, `expected ${invalid} to be rejected`);
    assert.match(chatMessageContext({ role: 'user', text: '旧记录', createdAt: invalid }, '旧记录'), /时间未记录/, `expected ${invalid} context fallback`);
  }

  for (const { input, expected } of [
    { input: '2026-10-13T16:30:00Z', expected: { iso: '2026-10-13T16:30:00.000Z', label: '2026-10-14 00:30' } },
    { input: '2026-10-13T16:30:00.5Z', expected: { iso: '2026-10-13T16:30:00.500Z', label: '2026-10-14 00:30' } },
    { input: '2026-10-13T16:30:00.25Z', expected: { iso: '2026-10-13T16:30:00.250Z', label: '2026-10-14 00:30' } },
    { input: '2026-10-13T16:30:00.123Z', expected: { iso: '2026-10-13T16:30:00.123Z', label: '2026-10-14 00:30' } },
    { input: '2026-10-13T14:00:30.456+08:00', expected: { iso: '2026-10-13T06:00:30.456Z', label: '2026-10-13 14:00' } },
    { input: '2026-10-13T23:30:00-05:00', expected: { iso: '2026-10-14T04:30:00.000Z', label: '2026-10-14 12:30' } },
    { input: '2026-10-13T10:00:00+05:30', expected: { iso: '2026-10-13T04:30:00.000Z', label: '2026-10-13 12:30' } },
    { input: '2024-02-29T16:30:00Z', expected: { iso: '2024-02-29T16:30:00.000Z', label: '2024-03-01 00:30' } },
    { input: '2000-02-29T00:00:00+08:00', expected: { iso: '2000-02-28T16:00:00.000Z', label: '2000-02-29 00:00' } },
    { input: '9999-12-31T15:59:59.999Z', expected: { iso: '9999-12-31T15:59:59.999Z', label: '9999-12-31 23:59' } },
  ]) {
    assert.deepEqual(chatMessageTime(input), expected, `expected ${input} to parse cleanly`);
  }
});

test('chat timestamps survive SQLite reopen without migrating old records', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xike-clock-'));
  const filename = path.join(root, 'fixture.sqlite'); let store;
  t.after(() => { store?.close(); assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  store = await new PersonalOsStore(filename).open(path.join(root, 'legacy.json'), { courses: [], tasks: [], events: [], chatHistory: [] });
  const history = [{ role: 'assistant', text: '原来的消息' }, timestampChatMessage({ role: 'user', text: '现在的消息' }, new Date(afternoon))];
  store.savePatch({ chatHistory: history }); store.close();
  store = await new PersonalOsStore(filename).open(path.join(root, 'legacy.json'), {});
  assert.deepEqual(store.readState().chatHistory, history);
  assert.equal(store.readState().chatHistory[0].createdAt, undefined);
});

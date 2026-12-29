const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { parseWeekList, parseDay, DEFAULT_PERIOD_MAP, buildImportPreview } = require('./course-import/domain.mjs');
const { courseOccurrences, courseWeekOnDate } = require('./calendar-domain.mjs');
const { parseTable } = require('./course-import/tables.cjs');
const { csvRows, decodeCsv } = require('./course-import/parsers.cjs');
const { registerCourseImport } = require('./course-import/bridge.cjs');

function loadTs(file) {
  const absolute = path.resolve(__dirname, file), exports = {};
  const source = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports, Date, require: name => name.startsWith('.')
    ? name.endsWith('.mjs') ? require(path.resolve(path.dirname(absolute), name)) : loadTs(path.relative(__dirname, path.resolve(path.dirname(absolute), `${name}.ts`))) : require(name) });
  return exports;
}
const config = { semesterStart: '2027-01-04', semesterName: 'Synthetic semester', defaultWeeks: '', periodMap: DEFAULT_PERIOD_MAP, confirmed: true };
const row = (id, fields = {}) => ({ id, name: 'Synthetic course', teacher: 'Test teacher', location: 'A101', code: 'TEST-001', day: 1, startPeriod: 1, endPeriod: 2, weeksText: '1-4', selected: true, updateTargetId: '', confidence: 1, source: { file: 'fixture.csv' }, raw: '', ...fields });
const request = (rows, strategy = 'add', settings = config) => ({ rows, strategy, config: settings });
const testResults = [];
function pass(message) { testResults.push(message); console.log(`PASS: ${message}`); }
(async () => {
  assert.deepEqual(parseWeekList('第1-8周（单）'), [1, 3, 5, 7]); assert.deepEqual(parseWeekList('2～8双周'), [2, 4, 6, 8]);
  assert.deepEqual(parseWeekList('1-3,5,7-8'), [1, 2, 3, 5, 7, 8]);
  for (const value of ['1-31', '4-2', '单周', '1-8单双', '1-16x']) assert.throws(() => parseWeekList(value));
  for (const [value, expected] of [['Monday', 1], ['Tuesday', 2], ['星期三', 3], ['日', 7]]) assert.equal(parseDay(value), expected);
  const { selectCoursesForWeek } = loadTs('../modules/calendar/read.ts');
  const synthetic = { id: 'a', name: '合成课程', day: 1, activeWeeks: [1, 2] };
  const nextTerm = { ...synthetic, id: 'b', semesterStart: '2026-09-14' };
  for (const week of [1, 2, 3, 5]) {
    const ids = selectCoursesForWeek([synthetic, nextTerm], week).map(course => course.id);
    assert.deepEqual(ids, week <= 2 ? ['a'] : week === 3 ? ['b'] : []);
  }
  assert.match(fs.readFileSync(path.join(__dirname, '../app/page.tsx'), 'utf8'), /searchResults = visibleCourses\.filter/);
  const empty = { courses: [], events: [], annotations: [], calendarRevision: 0 };
  assert.throws(() => buildImportPreview(empty, request([row('a')], 'add', { ...config, confirmed: false })), /核对/);
  for (const change of [{ name: '' }, { day: '' }, { weeksText: '' }, { startPeriod: 2 }, { endPeriod: 25 }, { semesterStart: '2027-01-05' }]) {
    assert.equal(buildImportPreview(empty, request([row('bad', change)])).valid, false);
  }
  assert.equal(buildImportPreview(empty, request([row('gap', { startPeriod: 1, endPeriod: 4 })], 'add', { ...config, periodMap: '1 08:00-08:45\n4 10:00-10:45' })).valid, false);
  const combined = buildImportPreview(empty, request([row('wide', { startPeriod: 1, endPeriod: 4 })]));
  assert.equal(combined.courses[0].time, '08:30–11:55');
  const single = buildImportPreview(empty, request([row('single', { startPeriod: 2, endPeriod: 2 })], 'add', { ...config, periodMap: '2 09:15-10:00' }));
  assert.equal(single.courses[0].time, '09:15–10:00');
  pass('odd/even and disjoint teaching weeks; weekday aliases; missing fields and exact period mapping without guessed times');

  const table = parseTable({ rows: [['课程', '教师', '星期', '节次', '教室', '周次'], ['合成课程', '测试教师', '1,3', '1-2', 'A', '1-8'], ['', '', '', '', 'B', '9-16']],
    merges: [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }, { s: { r: 1, c: 1 }, e: { r: 2, c: 1 } }, { s: { r: 1, c: 2 }, e: { r: 2, c: 2 } }, { s: { r: 1, c: 3 }, e: { r: 2, c: 3 } }], source: { file: 'fixture.xlsx' } });
  assert.equal(table.rows.length, 4); assert.equal(table.rows[3].location, 'B'); assert.equal(table.rows[3].day, 3);
  assert.deepEqual(csvRows('Course;Day;Period\r\n"Course;\nTwo";1;1-2'), [['Course', 'Day', 'Period'], ['Course;\nTwo', '1', '1-2']]);
  assert.equal(decodeCsv(Buffer.from('\ufeff课程,周次', 'utf16le')), '课程,周次');
  pass('merged field cells, multiple meetings and classroom changes; quoted multiline CSV and UTF-16 BOM');
  const source = { file: 'ocr.png', contentHash: 'a'.repeat(64), recordKey: '0:0' };
  const corrected = buildImportPreview(empty, request([row('corrected', { location: 'I301', source })]));
  const repeated = buildImportPreview({ ...empty, courses: corrected.courses }, request([row('repeat', { location: '1301', source: { ...source, file: 'renamed.png' } })]));
  assert.equal(repeated.changes.length, 0, 'same original remains idempotent after a human OCR correction');
  const nextSemester = buildImportPreview({ ...empty, courses: corrected.courses }, request([row('next-term', { source, semesterStart: '2027-06-07' })]));
  assert.equal(nextSemester.changes.length, 1);
  pass('original-file fingerprint prevents reimport after manual OCR correction; reusing a timetable in another semester is allowed');

  const output = path.resolve(__dirname, '../work/course-import'); fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'core-')), database = path.join(fixture, 'data.sqlite');
  let store = await new PersonalOsStore(database).open(path.join(fixture, 'missing.json'), {});
  try {
    assert.deepEqual(store.readState().courses, [], 'new installation is empty');
    const total = () => store.db.prepare('SELECT total_changes() AS n').get().n;
    const before = total(), initial = store.readState(), preview = store.previewCourseImport(request([row('one'), row('two', { day: 3, location: 'B202', weeksText: '2-4(双)' })]));
    assert.equal(total(), before); assert.deepEqual(store.readState(), initial, 'parse/preview/cancel never write');
    assert.equal(preview.conflicts.length, 0); assert.equal(preview.changes.length, 2);
    const applied = store.applyCourseImport(preview); assert.equal(applied.courses.length, 2); assert.equal(applied.calendarRevision, initial.calendarRevision + 1);
    assert.equal(store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get().value, '5');
    assert.throws(() => store.applyCourseImport(preview), /已变化/);
    const duplicate = store.previewCourseImport(request([row('new-file-id'), row('another', { day: 3, location: 'B202', weeksText: '2,4' })]));
    assert.equal(duplicate.changes.length, 0); assert.equal(duplicate.results.filter(r => r.status === 'duplicate').length, 2);
    assert.equal(store.applyCourseImport(duplicate).calendarRevision, applied.calendarRevision);
    pass('fresh profile initialization; read-only preview/cancellation; multiple meetings; idempotent repeat across file IDs; schema unchanged');

    const merge = store.previewCourseImport(request([row('merge', { weeksText: '3-6' }), row('merge-next', { weeksText: '7-8' })], 'merge'));
    assert.equal(merge.changes.length, 1); assert.deepEqual(merge.changes[0].after.activeWeeks, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(merge.changes[0].after.id, applied.courses[0].id);
    store.applyCourseImport(merge);
    assert.equal(store.previewCourseImport(request([row('repeat-merged', { weeksText: '3-6' })], 'merge')).changes.length, 0);
    const withinBatch = buildImportPreview(empty, request([row('x', { weeksText: '1-2' }), row('y', { weeksText: '3-4' })], 'merge'));
    assert.equal(withinBatch.changes.length, 1); assert.equal(withinBatch.changes[0].kind, 'add');
    const oldCourse = store.readState().courses[0];
    store.savePatch({ tasks: [{ id: 'linked-task', title: 'Keep course binding', source: 'manual', status: 'inbox', courseKey: oldCourse.code }], materialCollections: [{ id: 'library-test', name: 'Test', courseKey: oldCourse.code }] });
    const links = store.readState();
    const update = store.previewCourseImport(request([row('update', { name: 'Edited course', code: 'different', day: 5, updateTargetId: oldCourse.id })], 'update'));
    assert.equal(update.changes[0].before.day, 1); assert.equal(update.changes[0].after.day, 5);
    store.applyCourseImport(update); const edited = store.readState().courses[0];
    assert.equal(edited.id, oldCourse.id); assert.equal(edited.code, oldCourse.code);
    assert.deepEqual(store.readState().tasks, links.tasks); assert.deepEqual(store.readState().materialCollections, links.materialCollections);
    assert.equal(buildImportPreview({ ...empty, courses: [{ ...oldCourse, code: '' }], tasks: [{ courseKey: oldCourse.name }] }, request([row('guard', { name: 'Unsafe rename', updateTargetId: oldCourse.id })], 'update')).valid, false);
    assert.throws(() => store.savePatch({ courses: [] }), /课程记录保持固定/);
    pass('merge consolidates teaching weeks; explicit update preserves IDs and codes; task/library bindings and generic write guard preserved');

    const conflict = store.previewCourseImport(request([row('collision', { day: 5, name: 'Conflicting course' })]));
    assert.equal(conflict.conflicts.length, 4); assert.throws(() => store.applyCourseImport(conflict), /明确确认/);
    const tampered = structuredClone(conflict); tampered.request.rows[0].day = 6;
    assert.throws(() => store.applyCourseImport(tampered, true), /已变化/);
    const stable = store.readState();
    // Fail after the courses document was written; both document and revision must roll back.
    store.db.exec("CREATE TRIGGER fixture_failure BEFORE UPDATE ON metadata WHEN NEW.key='calendar_revision' BEGIN SELECT RAISE(ABORT,'fixture failure after course write'); END");
    assert.throws(() => store.applyCourseImport(conflict, true), /fixture failure/);
    assert.deepEqual(store.readState(), stable);
    store.db.exec('DROP TRIGGER fixture_failure');
    store.applyCourseImport(conflict, true);
    const withEvent = buildImportPreview({ ...empty, events: [{ id: 'night', title: 'Overnight event', date: '2027-01-03', endDate: '2027-01-04', startTime: '23:00', endTime: '09:00' }] }, request([row('overnight')]));
    assert.equal(withEvent.conflicts.length, 1);
    pass('date-specific course/event conflicts; explicit conflict consent; tampered/stale previews; transactional rollback after document write');

    const clock = new Date('2027-01-01T00:00:00Z');
    const draft = store.createProposal([{ type: 'upsert', title: 'Existing proposal', date: '2027-01-05', startTime: '12:00', endTime: '13:00' }], null, clock);
    store.applyCourseImport(store.previewCourseImport(request([row('last', { day: 2, startPeriod: 3, endPeriod: 4 })])));
    assert.throws(() => store.applyProposal(draft.id, clock), /已变化/);
    const collidingDraft = store.createProposal([{ type: 'upsert', title: 'Must protect imported class', date: '2027-01-05', startTime: '10:30', endTime: '11:00' }], null, clock);
    assert.throws(() => store.applyProposal(collidingDraft.id, clock), /冲突|重叠/);
    const saved = store.readState(); store.close();
    store = await new PersonalOsStore(database).open(path.join(fixture, 'missing.json'), {});
    assert.deepEqual(store.readState(), saved); assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    const { createDesktopContextReader } = loadTs('../lib/agent/service/desktop-context-reader.ts');
    const { readCalendarContext } = loadTs('../lib/agent/calendar-read-adapter.ts');
    const context = await createDesktopContextReader({ loadState: async () => store.readState(), getPersonalModels: async () => store.listModels() }, () => clock.toISOString())({ requiredContext: ['calendar'] });
    const calendar = readCalendarContext(context.calendar, { startDate: '2027-01-04', endDate: '2027-01-10' });
    assert.ok(calendar.events.some(event => event.title === 'Synthetic course' && event.date === '2027-01-05' && event.startTime === '10:20'));
    assert.equal(courseWeekOnDate(edited, '2027-01-08'), 1); assert.equal(courseOccurrences([edited])[0].date, '2027-01-08');
    pass('restart integrity; existing Agent context uses actual imported semester; stale proposals rejected and Planner protects imported periods');
  } finally { store.close(); }

  const handlers = new Map(), frame = { url: 'file:///fixture/index.html' }, owner = { id: 1, isDestroyed: () => false, once() {}, webContents: { mainFrame: frame, getURL: () => frame.url } };
  const api = registerCourseImport({ app: { isPackaged: false }, handle: (name, fn) => handlers.set(name, fn), BrowserWindow: { fromWebContents: sender => sender === owner.webContents ? owner : null }, dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [path.join(fixture, 'fake.xlsx')] }) }, preview: () => {}, apply: () => {} });
  const event = { sender: owner.webContents, senderFrame: frame };
  const selected = await handlers.get('qishi:course-import:select')(event);
  assert.throws(() => handlers.get('qishi:course-import:status')({ ...event, senderFrame: {} }, selected.id), /主页面/);
  assert.throws(() => handlers.get('qishi:course-import:drop')(event, [path.join(fixture, 'bad.exe')]), /支持格式/);
  handlers.get('qishi:course-import:cancel')(event, selected.id);
  assert.throws(() => handlers.get('qishi:course-import:status')(event, selected.id), /会话已关闭/); api.close();
  pass('IPC main-frame ownership, extension allowlist and cancellation removes session');
  fs.writeFileSync(path.join(output, 'core-results.json'), JSON.stringify({ passed: true, results: testResults }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });

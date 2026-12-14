/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { buildCourseMetadataPreview, assertStableCourseBindings } = require('./course-metadata.mjs');
const { normalizeActions } = require('./calendar-domain.mjs');

function loadTs(file) {
  const absolute = path.resolve(__dirname, file), exports = {};
  const source = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports, Date, require: name => name.startsWith('.')
    ? name.endsWith('.mjs') ? require(path.resolve(path.dirname(absolute), name)) : loadTs(path.relative(__dirname, path.resolve(path.dirname(absolute), `${name}.ts`))) : require(name) });
  return exports;
}
const rules = (nameFind = '', nameReplace = '', teacherFind = '', teacherReplace = '') => ({ nameFind, nameReplace, teacherFind, teacherReplace });
const courses = [1, 4].map(day => ({ id: `course-${day}`, name: '旧课程', teacher: '旧教师', code: 'stable-code', day, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [7], location: '教室', weeks: '第7周', tone: 'blue' }));

(async () => {
  const directory = path.resolve(__dirname, '../work/course-metadata'); fs.mkdirSync(directory, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(directory, 'core-')), database = path.join(fixture, 'data.sqlite');
  let store = await new PersonalOsStore(database).open(path.join(fixture, 'legacy.json'), { courses, events: [], tasks: [], chatHistory: [] });
  const original = store.readState(), revision = store.getRevision();
  try {
    const before = store.db.prepare('SELECT total_changes() AS changes').get().changes;
    const preview = store.previewCourseMetadata(rules('旧课程', '新课程'));
    assert.equal(preview.changes.length, 2); assert.equal(store.getRevision(), revision);
    assert.equal(store.db.prepare('SELECT total_changes() AS changes').get().changes, before);
    assert.deepEqual(store.readState().courses, original.courses);
    const saved = store.updateCourseMetadata(preview);
    assert.equal(saved.calendarRevision, revision + 1); assert.ok(saved.courses.every(course => course.name === '新课程'));
    const protectedFields = list => list.map(({ name: _name, teacher: _teacher, ...fixed }) => fixed);
    assert.deepEqual(protectedFields(saved.courses), protectedFields(courses));
    assert.throws(() => store.updateCourseMetadata(preview), /已变化/);
    const teachers = store.previewCourseMetadata(rules('', '', '旧教师', '新教师'));
    store.updateCourseMetadata(teachers);
    assert.ok(store.readState().courses.every(course => course.teacher === '新教师'));
    assert.deepEqual(store.readState().tasks, original.tasks); assert.deepEqual(store.readState().events, original.events);
    console.log('PASS: preview is read-only; confirmed name/teacher changes preserve all course IDs, scheduling fields and business references');

    const basis = store.previewCourseMetadata(rules('新课程', '下一课程')), stable = store.getRevision();
    const rows = store.readState().courses;
    for (const field of ['day', 'row', 'span', 'time', 'activeWeeks', 'code', 'courseId', 'weekday', 'period', 'startTime', 'endTime']) {
      const bad = structuredClone(basis); bad.changes[0].after[field] = 'forbidden';
      assert.throws(() => store.updateCourseMetadata(bad), /只能包含/);
      assert.deepEqual(store.readState().courses, rows); assert.equal(store.getRevision(), stable);
    }
    for (const mutate of [p => p.changes.push(p.changes[0]), p => { p.changes[0].id = 'unknown'; }, p => { p.changes[0].before.name = 'forged'; }, p => { p.changes[0].after.name = ''; }, p => { p.extra = true; }]) {
      const bad = structuredClone(basis); mutate(bad); assert.throws(() => store.updateCourseMetadata(bad));
      assert.deepEqual(store.readState().courses, rows); assert.equal(store.getRevision(), stable);
    }
    assert.throws(() => store.savePatch({ courses: rows.map(course => ({ ...course, name: 'general write' })) }), /课程记录保持固定/);
    assert.throws(() => normalizeActions([{ type: 'course_metadata', id: courses[0].id, name: 'AI' }]), /不支持/);
    assert.deepEqual(buildCourseMetadataPreview(rows, rules('does-not-match', 'x')), []);
    assert.throws(() => buildCourseMetadataPreview(rows, rules()), /至少/);
    assert.throws(() => buildCourseMetadataPreview(rows, rules('新课程', '')), /有效课程/);
    assert.throws(() => assertStableCourseBindings([{ ...courses[0], code: '' }], [{ ...courses[0], code: '', name: '新课程' }], { tasks: [{ id: 't', courseKey: '旧课程' }] }), /关联/);
    console.log('PASS: forbidden fields, forged/duplicate IDs, empty names, stale basis and name-key references are rejected; generic/AI write protection remains');

    store.db.exec("CREATE TRIGGER fail_course_save BEFORE UPDATE ON documents WHEN NEW.key='courses' BEGIN SELECT RAISE(ABORT,'fixture disk failure'); END");
    assert.throws(() => store.updateCourseMetadata(basis), /fixture disk failure/);
    assert.equal(store.getRevision(), stable); assert.deepEqual(store.readState().courses, rows);
    store.db.exec('DROP TRIGGER fail_course_save');
    store.updateCourseMetadata(basis);
    store.close(); store = await new PersonalOsStore(database).open(path.join(fixture, 'legacy.json'), {});
    assert.ok(store.readState().courses.every(course => course.name === '下一课程' && course.teacher === '新教师'));
    const { createDesktopContextReader } = loadTs('../lib/agent/service/desktop-context-reader.ts');
    const context = await createDesktopContextReader({ loadState: async () => store.readState(), getPersonalModels: async () => store.listModels() }, () => '2026-10-13T00:00:00.000Z')({ requiredContext: ['calendar'] });
    assert.ok(context.calendar.courses.every(course => course.name === '下一课程'));
    assert.equal(context.calendar.calendarRevision, store.getRevision());
    console.log('PASS: failed transaction rolls back; reopen retains edits; existing Agent context reader receives saved names and current revision');
  } finally { store.close(); }

  const handlers = new Map(), stores = [], webContents = { mainFrame: { url: 'file:///fixture/index.html' }, getURL: () => 'file:///fixture/index.html' };
  const owner = { isDestroyed: () => false, webContents };
  class TrackedStore extends PersonalOsStore { constructor(...args) { super(...args); stores.push(this); } }
  const electron = { app: { getPath: () => fixture, requestSingleInstanceLock: () => false, quit() {} }, ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    BrowserWindow: { fromWebContents: sender => sender === webContents ? owner : null } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), { require: name => name === 'electron' ? electron : name === './personal-os-store.cjs' ? { PersonalOsStore: TrackedStore } : require(name), __dirname, process: { env: {} }, Buffer, URL, setTimeout, clearTimeout });
  const previewHandler = handlers.get('qishi:course-metadata:preview'), event = { sender: webContents, senderFrame: webContents.mainFrame };
  assert.throws(() => previewHandler({ sender: {}, senderFrame: webContents.mainFrame }, rules('a', 'b')), /主页面/);
  assert.throws(() => previewHandler({ sender: webContents, senderFrame: { url: webContents.getURL() } }, rules('a', 'b')), /主页面/);
  // Existing-user fixture: fresh installations now begin with an empty, protected
  // course array and initialize through the dedicated importer, not generic save.
  fs.writeFileSync(path.join(fixture, 'qishi-state.json'), JSON.stringify({ courses }));
  await handlers.get('qishi:state:load')();
  const proposal = await previewHandler(event, rules('旧课程', '已保存课程'));
  assert.equal(proposal.ok, true);
  const updated = await handlers.get('qishi:course-metadata:update')(event, proposal.value); assert.equal(updated.ok, true);
  const reloaded = await handlers.get('qishi:state:load')(); assert.ok(reloaded.courses.every(course => course.name === '已保存课程'));
  const rejected = await handlers.get('qishi:course-metadata:update')(event, proposal.value); assert.equal(rejected.ok, false); assert.match(rejected.error, /已变化/);
  stores.forEach(value => value.close());
  console.log('PASS: owning main-frame authorization, dedicated queued IPC, cache refresh and safe stale error response');
})().catch(error => { console.error(error); process.exitCode = 1; });

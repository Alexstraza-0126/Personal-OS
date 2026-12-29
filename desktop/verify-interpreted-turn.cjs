const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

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

const { interpretTurn } = loadTs(
  path.join(__dirname, '../lib/agent/service/interpreted-turn.ts'),
);
const { validatePlannerRequest } = loadTs(
  path.join(__dirname, '../lib/agent/planner/planner-validation.ts'),
);

const today = '2026-04-20';
const courses = [{ key: 'semi', name: '半导体物理' }];
const occurrences = [
  {
    courseId: 'course-semi',
    date: '2026-04-20',
    startTime: '08:30',
    endTime: '10:05',
  },
];

function run(payload) {
  return interpretTurn(JSON.stringify(payload), today, courses, occurrences);
}

void test('schedule rejects non-number minutes including boolean, array and string coercions', () => {
  for (const badMinutes of [true, false, [60], [], '60', '', {}, 0, -15, 60.5, 1441]) {
    assert.throws(
      () =>
        run({
          kind: 'schedule',
          title: '复习',
          day: '2026-04-20',
          mode: 'exact',
          start: '10:00',
          minutes: badMinutes,
        }),
      /安排时长/,
      `exact mode should reject minutes=${JSON.stringify(badMinutes)}`,
    );
    assert.throws(
      () =>
        run({
          kind: 'schedule',
          title: '复习',
          day: '2026-04-20',
          mode: 'window',
          start: '09:00',
          end: '17:00',
          minutes: badMinutes,
        }),
      /安排时长/,
      `window mode should reject minutes=${JSON.stringify(badMinutes)}`,
    );
  }
});

void test('window mode rejects inverted date ranges and ranges exceeding seven calendar days', () => {
  assert.throws(
    () =>
      run({
        kind: 'schedule',
        title: '复习',
        day: '2026-04-25',
        lastDay: '2026-04-20',
        mode: 'window',
        start: '09:00',
        end: '17:00',
        minutes: 60,
      }),
    /日期范围/,
  );

  assert.throws(
    () =>
      run({
        kind: 'schedule',
        title: '复习',
        day: 5,
        lastDay: 0,
        mode: 'window',
        start: '09:00',
        end: '17:00',
        minutes: 60,
      }),
    /日期范围/,
  );

  assert.throws(
    () =>
      run({
        kind: 'schedule',
        title: '复习',
        day: '2026-04-20',
        lastDay: '2026-04-27',
        mode: 'window',
        start: '09:00',
        end: '17:00',
        minutes: 60,
      }),
    /日期范围/,
  );

  const sevenDay = run({
    kind: 'schedule',
    title: '复习',
    day: '2026-04-20',
    lastDay: '2026-04-26',
    mode: 'window',
    start: '09:00',
    end: '17:00',
    minutes: 60,
  });
  assert.equal(sevenDay.kind, 'schedule');
  assert.deepEqual(sevenDay.request.timeframe, {
    startDate: '2026-04-20',
    endDate: '2026-04-26',
    timeZone: 'Asia/Shanghai',
    source: 'explicit',
  });
  validatePlannerRequest(sevenDay.request);
});

void test('window mode rejects inverted or zero-length times while preserving 00:00 full-day and midnight-end windows', () => {
  for (const [start, end] of [
    ['18:00', '10:00'],
    ['10:00', '10:00'],
    ['23:59', '23:58'],
  ]) {
    assert.throws(
      () =>
        run({
          kind: 'schedule',
          title: '复习',
          day: '2026-04-20',
          mode: 'window',
          start,
          end,
          minutes: 60,
        }),
      /时段|时刻/,
      `window mode should reject ${start}-${end}`,
    );
  }

  for (const [start, end] of [
    ['00:00', '00:00'],
    ['18:00', '00:00'],
    ['23:59', '00:00'],
    ['09:00', '17:00'],
  ]) {
    const turn = run({
      kind: 'schedule',
      title: '复习',
      day: '2026-04-20',
      mode: 'window',
      start,
      end,
      minutes: 60,
    });
    assert.equal(turn.kind, 'schedule');
    assert.deepEqual(turn.request.constraints.dailyWindow, {
      startTime: start,
      endTime: end,
    });
    assert.equal(turn.request.constraints.durationMinutes, 60);
    validatePlannerRequest(turn.request);
  }

  const withTaskOnly = run({
    kind: 'schedule',
    title: '复习',
    taskId: 'task-1',
    day: '2026-04-20',
    mode: 'window',
    start: '09:00',
    end: '17:00',
    minutes: null,
  });
  assert.equal(withTaskOnly.request.constraints.durationMinutes, null);
  assert.deepEqual(withTaskOnly.request.constraints.selectedTaskIds, ['task-1']);
  validatePlannerRequest(withTaskOnly.request);
});

void test('exact mode preserves valid duration/boundary calculations and strict error checks', () => {
  const fromMinutes = run({
    kind: 'schedule',
    title: '半导体复习',
    day: '2026-04-20',
    mode: 'exact',
    start: '23:00',
    end: null,
    minutes: 60,
  });
  assert.deepEqual(fromMinutes.request.constraints.dailyWindow, {
    startTime: '23:00',
    endTime: '00:00',
  });
  assert.equal(fromMinutes.request.constraints.durationMinutes, 60);
  validatePlannerRequest(fromMinutes.request);

  const fromCourseEdge = run({
    kind: 'schedule',
    title: '课后整理',
    day: '2026-04-20',
    mode: 'exact',
    start: { courseId: 'course-semi', edge: 'end', offsetMinutes: 15 },
    end: null,
    minutes: 45,
  });
  assert.deepEqual(fromCourseEdge.request.constraints.dailyWindow, {
    startTime: '10:20',
    endTime: '11:05',
  });
  validatePlannerRequest(fromCourseEdge.request);

  assert.throws(
    () =>
      run({
        kind: 'schedule',
        title: '复习',
        day: '2026-04-20',
        lastDay: '2026-04-21',
        mode: 'exact',
        start: '10:00',
        end: '11:00',
        minutes: 60,
      }),
    /具体执行日期/,
  );

  assert.throws(
    () =>
      run({
        kind: 'schedule',
        title: '复习',
        day: '2026-04-20',
        mode: 'exact',
        start: '18:00',
        end: '10:00',
        minutes: null,
      }),
    /起止时刻和时长不一致/,
  );
});

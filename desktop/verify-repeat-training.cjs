const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { repeatTraining } = load(path.resolve(__dirname, '../modules/fitness/repeat-training.ts'));
const { exercise } = load(path.resolve(__dirname, '../modules/fitness/health.ts'));
test('a new plan copies exercise goals but cannot edit or disclose the historical observation', () => {
  const action = { ...exercise('深蹲'), done: true, sets: [{ reps: 6, weight: 60 }], targetSets: 4 };
  const prior = { id: 'old', title: '训练', date: '2026-12-19', startTime: '17:00', duration: 40, status: 'completed',
    completed: true, exerciseEntries: [action], recordKind: 'actual', createdAt: 'then', updatedAt: 'then',
    actualDuration: 35, scheduleEventId: 'linked', rawLog: '旧实绩', fatigue: 3, notes: '旧记录' };
  const next = repeatTraining(prior, '2026-12-20', 'new');
  assert.equal(next.id, 'new');
  assert.equal(next.status, 'planned');
  assert.equal(next.completed, false);
  for (const field of ['createdAt','updatedAt','actualDuration','scheduleEventId','recordKind','rawLog','fatigue','notes']) {
    assert.ok(!(field in next));
  }
  assert.equal(next.exerciseEntries[0].targetSets, 4);
  assert.equal(next.exerciseEntries[0].done, false);
  assert.equal(next.exerciseEntries[0].sets.length, 0);
  assert.equal(action.sets.length, 1);
  assert.notEqual(next.exerciseEntries[0].id, action.id);
});

test('a free-text workout cannot silently become an empty plan or copy past measurements', () => {
  const textOnly = { id: 'manual', title: '补录', status: 'completed', exercises: '跳绳、慢跑',
    rawLog: '旧重量60kg', exerciseEntries: [], scheduleEventId: 'old' };
  const saved = structuredClone(textOnly);
  assert.equal(repeatTraining(textOnly, '2026-12-20', 'new'), null);
  assert.equal(repeatTraining({ ...textOnly, exerciseEntries: undefined }, '2026-12-20', 'new'), null);
  assert.deepEqual(textOnly, saved);
  const plan = { ...textOnly, id: 'original', exerciseEntries: [exercise('跳绳')] };
  const next = repeatTraining({ ...textOnly, plannedSession: plan }, '2026-12-20', 'new');
  assert.equal(next.exercises, '跳绳');
  assert.equal(next.rawLog, undefined);
  assert.equal(next.scheduleEventId, undefined);
});

async function withTrainingStore(t) {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'training-roundtrip-'));
  const { PersonalOsStore } = require('./personal-os-store.cjs');
  const db = new PersonalOsStore(path.join(dir, 'training.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const open = () => db.open(path.join(dir, 'missing.json'), { workouts: [], events: [] });
  await open();
  return { db, reopen: async () => { db.close(); await open(); return db.readState().workouts; } };
}

void test('a legacy observation keeps its text across host reconciliation and a new plan never gets inferred goals', async t => {
  const { reconcileWorkouts } = load(path.resolve(__dirname, '../modules/fitness/health.ts'));
  const { workoutHistory } = load(path.resolve(__dirname, '../modules/fitness/workout-records.ts'));
  const { db, reopen } = await withTrainingStore(t);
  const row = { id: 'old', title: '记录', completed: true, startTime: '09:00', duration: 45,
    date: '2026-12-20', exercises: '深蹲60kg、膝盖不适' };
  db.savePatch({ workouts: [row] });
  const history = workoutHistory(reconcileWorkouts(await reopen(), []), '2026-12-20');
  assert.equal(history.records[0].exercises, row.exercises);
  assert.equal(repeatTraining(history.records[0], '2026-12-21', 'new'), null);
  assert.equal((await reopen()).length, 1);
  const [structured] = reconcileWorkouts([{ ...row, exerciseEntries: [exercise('深蹲')] }], []);
  const plan = repeatTraining(structured, '2026-12-21', 'new');
  db.savePatch({ workouts: [row, plan] });
  assert.equal((await reopen())[1].exercises, '深蹲');
});

void test('legacy inferred actions persisted with an unrelated plan require an explicit selection', async t => {
  const { db, reopen } = await withTrainingStore(t);
  const { prepareTraining } = load(path.resolve(__dirname, '../modules/fitness/schedule.ts'));
  const { reconcileWorkouts, defaultHealth } = load(path.resolve(__dirname, '../modules/fitness/health.ts'));
  // Field values written by the old normalizeWorkout when saving another plan.
  const historical = { id: 'old', title: '实绩', completed: true, status: 'completed',
    date: '2026-12-19', startTime: '17:00', duration: 45, exercises: '深蹲60kg、膝盖不适、慢跑',
    exerciseEntries: ['深蹲60kg', '膝盖不适', '慢跑'].map((name, i) => exercise(name, i)) };
  const other = { id: 'another', title: '训练', date: '2026-12-20', startTime: '17:00', duration: 40,
    completed: false, exercises: '卧推', exerciseEntries: [exercise('卧推')] };
  const rows = prepareTraining(other, false, [historical], [], defaultHealth, []).workouts;
  db.savePatch({ workouts: rows });
  const before = await reopen();
  const [record] = reconcileWorkouts(before, []);
  assert.equal(repeatTraining(record, '2026-12-21', 'new'), null);
  assert.equal(repeatTraining(record, '2026-12-21', 'new', []), null);
  const next = repeatTraining(record, '2026-12-21', 'new', [record.exerciseEntries[2].id]);
  assert.equal(next.exercises, '慢跑');
  assert.equal(next.exerciseEntries.length, 1);
  assert.doesNotMatch(JSON.stringify(next), /60kg|膝盖/);
  db.savePatch({ workouts: [...before, next] });
  const after = await reopen();
  assert.deepEqual(after[0], before[0]);
  assert.equal(after[2].exercises, '慢跑');
});

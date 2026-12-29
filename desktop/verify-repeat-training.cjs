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

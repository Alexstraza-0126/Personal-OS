import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { FocusReviewStore } from '../main.cjs';

test('one segment query, clipped intervals, paused gaps and interrupted sessions', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE daily_plan_snapshots (local_date, blocks, captured_at);
    CREATE TABLE activity_sessions (id PRIMARY KEY, block_id, status);
    CREATE TABLE activity_segments (session_id, started_at, ended_at);
  `);
  const add = db.prepare('INSERT INTO activity_sessions VALUES (?,?,?)');
  const segment = db.prepare('INSERT INTO activity_segments VALUES (?,?,?)');
  for (let i = 0; i < 365; i++) {
    add.run(i, null, 'completed');
    segment.run(i, '2029-01-01T01:00:00Z', '2029-01-01T01:30:00Z');
  }
  add.run('a', 'x', 'interrupted');
  add.run('b', 'y', 'cancelled');
  segment.run('a', '2030-01-01T15:59:20Z', '2030-01-01T16:00:30Z');
  segment.run('a', '2030-01-02T00:02:00+08:00', '2030-01-02T00:03:00+08:00');
  segment.run('a', '2030-01-02T10:00:00Z', null);
  segment.run('b', '2030-01-02T10:00:00Z', '2030-01-02T11:00:00Z');
  let reads = 0;
  const spy = { prepare(sql) {
    if (sql.includes('activity_segments')) reads++;
    return db.prepare(sql);
  } };
  const store = new FocusReviewStore(spy, {
    blocks: () => ['x', 'y'].map(id => ({ id, completed: true })), completedTasks: () => 0,
  }, null, () => true);
  const facts = store.factsForDay('2030-01-02');
  assert.equal(reads, 1);
  assert.equal(facts.focusSeconds, 90);
  assert.equal(facts.missingExecutionData, 1);
  assert.equal(store.factsForDay('2030-01-01').focusSeconds, 40);
  assert.equal(store.factsForDay('2030-02-01').focusSeconds, 0);
  assert.equal(reads, 3);
});

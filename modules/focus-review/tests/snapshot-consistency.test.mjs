import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { FocusReviewStore } from '../main.cjs';

test('a delayed narrative cannot commit after the measured focus changes', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE daily_reviews(id, local_date, version, facts, narrative, created_at)');
  const store = new FocusReviewStore(db, {}, (_, write) => write(), () => true);
  const date = '2030-01-02';
  let seconds = 60;
  store.factsForDay = () => ({ date, focusSeconds: seconds, confirmedTasks: 2 });
  const basis = store.factsForDay(date);
  seconds = 120;
  assert.throws(() => store.reviewDay(date, '一分钟', basis), /重新生成/);
  assert.deepEqual(store.listReviews(), []);
  const current = store.factsForDay(date);
  const saved = store.reviewDay(date, '两分钟', current);
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.facts, current);
  assert.deepEqual(store.listReviews()[0].facts, current);
  assert.equal(store.reviewDay(date, '兼容旧接口').version, 2);
});

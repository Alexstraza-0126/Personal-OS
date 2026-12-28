import assert from 'node:assert/strict';
import test from 'node:test';
import { courseReviewDraft, replaceCourseReview } from '../review-draft.ts';

test('backfilled summaries are scoped to one course occurrence', () => {
  const draft = (rows, date) => courseReviewDraft(rows, 'c', date);
  const first = replaceCourseReview([], { courseId: 'c', date: '2026-12-15', summary: 'A' });
  assert.equal(draft(first, '2026-12-22').summary, '');
  const second = replaceCourseReview(first, { courseId: 'c', date: '2026-12-22', summary: 'B' });
  const edited = replaceCourseReview(second, { courseId: 'c', date: '2026-12-15', summary: 'C' });
  assert.equal(edited.length, 2);
  assert.equal(draft(edited, '2026-12-15').summary, 'C');
  assert.equal(draft(edited, '2026-12-22').summary, 'B');
  assert.equal(draft(edited, '2026-12-27').summary, '');
  assert.equal(courseReviewDraft(edited, 'other', '2026-12-15').summary, '');
});

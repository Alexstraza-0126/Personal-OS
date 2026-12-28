import type { CourseReview } from './contracts';

export function courseReviewDraft(reviews: readonly CourseReview[], courseId: string, date: string) {
  const existing = reviews.find(item => item.courseId === courseId && item.date === date);
  return { date, summary: existing?.summary ?? '', tasks: '' };
}

export function replaceCourseReview(reviews: readonly CourseReview[], review: CourseReview) {
  return [...reviews.filter(item => item.courseId !== review.courseId || item.date !== review.date), review];
}

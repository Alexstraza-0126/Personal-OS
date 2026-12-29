import type { StudyTask } from './domain.mjs';

// Older tasks may store just the course name in source. The editor also writes project
// names there, so that fallback cannot establish a link back to a same-named course.
export function legacyCourseName(task: StudyTask, courses: readonly { name: string }[]) {
  if (task.courseKey || task.knowledgeSource || task.project === task.source ||
      task.source === '个人任务' || task.source === '课程作业') return undefined;
  return courses.find(course => course.name === task.source)?.name;
}

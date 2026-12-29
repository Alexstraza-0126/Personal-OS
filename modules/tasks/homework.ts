import type { StudyTask } from './domain.mjs';
import { legacyCourseName } from './legacy-course';
import { normalizeZonedTimestamp } from '../../shared/time/deadline';

export const HOMEWORK_URGENT_HOURS = 72;
export const HOMEWORK_RECENT_DAYS = 7;
export type HomeworkCourse = Readonly<{ key: string; name: string }>;
export type HomeworkDeadlineGroup = 'overdue' | 'urgent' | 'recent';
export type HomeworkDeadlineItem = {
  task: StudyTask;
  id: string;
  title: string;
  course: string;
  dueAt: string;
  deadlineMs: number;
  deadlineLabel: string;
  remainingLabel: string;
  isToday: boolean;
  group: HomeworkDeadlineGroup;
};
export type HomeworkDeadlineSummary = {
  overdue: HomeworkDeadlineItem[];
  urgent: HomeworkDeadlineItem[];
  recent: HomeworkDeadlineItem[];
  total: number;
};
type HomeworkIdentity = Readonly<{ title: string; source?: string; knowledgeSource?: { kind?: string } }>;

/** Confirmed Task metadata only. Course association or a Library clue alone is not homework. */
export function isHomeworkTask(task: HomeworkIdentity): boolean {
  return task.knowledgeSource?.kind === 'knowledge_assignment'
    || task.source?.trim() === '课程作业'
    || /作业|\b(?:homework|assignments?)\b/i.test(task.title.normalize('NFKC'));
}

/** Filter before importantDates takes its five items, so excluded work cannot crowd out exams. */
export function excludeHomeworkCountdownSources<T extends StudyTask, E extends { id: string; taskId?: string }>(tasks: readonly T[], events: readonly E[]): { tasks: T[]; events: E[] } {
  const homework = tasks.filter(isHomeworkTask);
  const taskIds = new Set(homework.map(task => task.id));
  const eventIds = new Set(homework.flatMap(task => task.scheduledEventId ? [task.scheduledEventId] : []));
  return {
    tasks: tasks.filter(task => !taskIds.has(task.id)),
    events: events.filter(event => !eventIds.has(event.id) && !(event.taskId && taskIds.has(event.taskId))),
  };
}

function durationLabel(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60000);
  if (minutes < 1) return '不足 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60), restMinutes = minutes % 60;
  if (hours < 24) return `${hours} 小时${restMinutes ? ` ${restMinutes} 分钟` : ''}`;
  const days = Math.floor(hours / 24), restHours = hours % 24;
  return `${days} 天${restHours ? ` ${restHours} 小时` : ''}`;
}

/** Pure view of the saved task list: no AI, schedule reads, writes or polling. */
export function homeworkDeadlines(tasks: readonly StudyTask[], now: Date | string = new Date(), courses: readonly HomeworkCourse[] = []): HomeworkDeadlineSummary {
  const summary: HomeworkDeadlineSummary = { overdue: [], urgent: [], recent: [], total: 0 };
  let clock: string;
  try { clock = normalizeZonedTimestamp(typeof now === 'string' ? now : now.toISOString()); }
  catch { return summary; }
  const clockMs = Date.parse(clock), today = new Date(clockMs + 8 * 3600000).toISOString().slice(0, 10);
  const courseNames = new Map(courses.map(course => [course.key, course.name]));
  // Persisted IDs are unique; last occurrence wins defensively without conflating equal titles.
  for (const task of new Map(tasks.map(task => [task.id, task])).values()) {
    if (!isHomeworkTask(task) || ['done', 'completed', 'cancelled'].includes(task.status) || !task.dueAt) continue;
    let dueAt: string;
    try { dueAt = normalizeZonedTimestamp(task.dueAt); }
    catch { continue; }
    const deadlineMs = Date.parse(dueAt), remaining = deadlineMs - clockMs;
    if (remaining > HOMEWORK_RECENT_DAYS * 24 * 3600000) continue;
    const group: HomeworkDeadlineGroup = remaining < 0 ? 'overdue' : remaining <= HOMEWORK_URGENT_HOURS * 3600000 ? 'urgent' : 'recent';
    const local = new Date(deadlineMs + 8 * 3600000).toISOString(), isToday = local.slice(0, 10) === today;
    const course = (task.courseKey && courseNames.get(task.courseKey)) || task.knowledgeSource?.courseName
      || legacyCourseName(task, courses) || '未关联课程';
    const remainingLabel = group === 'overdue' ? `已逾期 ${durationLabel(-remaining)}`
      : remaining === 0 ? '今天截止 · 现在截止'
        : `${isToday ? '今天截止 · ' : ''}还剩 ${durationLabel(remaining)}`;
    summary[group].push({ task, id: task.id, title: task.title, course, dueAt, deadlineMs,
      deadlineLabel: `${local.slice(0, 10)} ${local.slice(11, 16)}（北京时间）`, remainingLabel, isToday, group });
  }
  for (const group of [summary.overdue, summary.urgent, summary.recent]) group.sort((a, b) => a.deadlineMs - b.deadlineMs || a.id.localeCompare(b.id));
  summary.total = summary.overdue.length + summary.urgent.length + summary.recent.length;
  return summary;
}

import { TASK_RISK_WINDOW_HOURS } from '../task-risk/task-risk-policy';
import { readDueTaskFacts } from '../../tasks/main';
import { readDayPlanningFacts, readLinkedBlockIds } from '../../calendar/main';
import type { DatabaseSync } from 'node:sqlite';
import type { CalendarSnapshot, TaskContext } from '../../../lib/agent/context-types';
import { readCalendarContext } from '../../../lib/agent/calendar-read-adapter';
import { getDailyPlanningDay } from '../daily-planning/daily-planning-validation';
import { SuggestionError } from '../types';
import type { ProactiveFactReader } from '../experience/experience-types';
import type { SuggestionCheckContextReader } from '../check-service';
import type { Suggestion } from '../types';

/** Trusted desktop-only narrow read adapter. No readState/listModels or domain writes. */
function readFacts(db: DatabaseSync, suggestion: Pick<Suggestion, 'type' | 'taskId'>, clock: string, scanIds?: readonly string[], ownsTransaction = true, recentOnly = false) {
    if (ownsTransaction) db.exec('BEGIN');
    try {
      const revision = Number((db.prepare("SELECT value FROM metadata WHERE key='calendar_revision'").get() as { value: string })?.value);
      if (!Number.isSafeInteger(revision) || revision < 0) throw new SuggestionError('INVALID_INPUT', '缺少可靠日程版本。');
      const metadata = { source: 'desktop' as const, capturedAt: clock, calendarRevision: revision, complete: true as const, timeZone: 'Asia/Shanghai' as const };
      const rows = readDueTaskFacts(db, suggestion.type === 'task_risk', suggestion.taskId, scanIds, recentOnly ? {
        after: clock, through: new Date(Date.parse(clock) + TASK_RISK_WINDOW_HOURS * 3600000).toISOString(),
      } : undefined);
      if (rows.length > 100) throw new SuggestionError('INVALID_INPUT', '待办超过本次读取范围，请手动核对。');
      const tasks: TaskContext = { ...metadata, format: 'records', totalMatching: rows.length, truncated: false,
        tasks: rows.map(row => ({ ...row, status: row.status === 'scheduled' ? 'ready' : row.status, source: '',
          estimatedMinutes: null, remainingMinutes: null, legacyScheduledEventId: null,
          calendarBlockIds: suggestion.type === 'task_risk'
            ? readLinkedBlockIds(db, row.id) : null })) };
      if (suggestion.type === 'task_risk') { if (ownsTransaction) db.exec('COMMIT'); return { tasks, calendar: null }; }
      const day = getDailyPlanningDay(clock);
      // Calendar presence requires intervals, recurrence and attendance only; omit titles and notes.
      const { events, courses, annotations, hasCourses } = readDayPlanningFacts(db, day);
      if (events.length > 1000) throw new SuggestionError('INVALID_INPUT', '今日日程超过本次读取范围，请手动核对。');
      if (courses.length > 500 || !hasCourses) throw new SuggestionError('INVALID_INPUT', '课程信息尚未完整提供。');
      if (annotations.length > 1000) throw new SuggestionError('INVALID_INPUT', '出席信息超过本次读取范围。');
      const calendar = readCalendarContext({ ...metadata, events,
        courses: courses.map(row => Object.fromEntries(Object.entries({ ...row, activeWeeks: JSON.parse(row.activeWeeks as string) }).filter(([, value]) => value !== null))),
        annotations: annotations.map(row => ({ ...row, courseIds: JSON.parse(row.courseIds as string), kind: 'holiday', status: 'active', courseRefs: [] })),
      } as unknown as CalendarSnapshot, { startDate: day.localDate, endDate: day.localDate });
      if (ownsTransaction) db.exec('COMMIT'); return { tasks, calendar };
    } catch (error) { if (ownsTransaction) db.exec('ROLLBACK'); throw error; }
}
export function createProactiveFactReader(db: DatabaseSync): ProactiveFactReader {
  return (suggestion, clock) => readFacts(db, suggestion, clock);
}
/** Both authorized scenes share a single read transaction. No detection or writes here. */
export function createSuggestionCheckContextReader(db: DatabaseSync): SuggestionCheckContextReader {
  return (scope, clock) => {
    db.exec('BEGIN');
    try {
      const taskRisk = scope.taskRisk ? readFacts(db, { type: 'task_risk' }, clock, scope.riskTaskIds, false, scope.recentOnly).tasks : null;
      const dailyPlanning = scope.dailyPlanning ? readFacts(db, { type: 'daily_planning' }, clock, undefined, false) : null;
      db.exec('COMMIT'); return { taskRisk, dailyPlanning };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  };
}

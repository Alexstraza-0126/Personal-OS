import { validateSuggestionTimestamp } from '../suggestion-validation';
import { DAILY_PLANNING_MAX_CONTEXT_AGE_MINUTES, DAILY_PLANNING_MAX_EVENTS, DAILY_PLANNING_MAX_TASKS, DAILY_PLANNING_NEAR_DEADLINE_HOURS } from './daily-planning-policy';
import { DailyPlanningError } from './types';
import type { DailyPlanningDay, DailyPlanningFacts } from './types';

function invalid(message: string): never { throw new DailyPlanningError('INVALID_INPUT', message); }
function insufficient(message: string): never { throw new DailyPlanningError('INSUFFICIENT_CONTEXT', message); }
function object(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid('Daily Context 必须是普通对象');
  const data = value as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(data).length || Object.getOwnPropertyNames(data).some(name => !allowed.includes(name))
    || Object.values(Object.getOwnPropertyDescriptors(data)).some(descriptor => !('value' in descriptor))) invalid('Daily Context 包含不支持的字段');
  return data;
}
function date(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00.000Z`))
    || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) invalid('Daily Context 日期无效');
  return value;
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) invalid('Daily Context 时间必须包含明确时区');
  date(value.slice(0, 10));
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) invalid('Daily Context 时间无效');
  return validateSuggestionTimestamp(new Date(instant).toISOString());
}
export function getDailyPlanningDay(now: unknown): DailyPlanningDay {
  const clock = timestamp(now), localDate = new Date(Date.parse(clock) + 8 * 3600000).toISOString().slice(0, 10);
  const start = Date.parse(`${localDate}T00:00:00+08:00`);
  return Object.freeze({ now: clock, localDate, startAt: validateSuggestionTimestamp(new Date(start).toISOString()),
    endAt: validateSuggestionTimestamp(new Date(start + 86400000).toISOString()) });
}
function metadata(data: Record<string, unknown>, day: DailyPlanningDay): { capturedAt: string; revision: number } {
  if (!['desktop', 'local-preview'].includes(data.source as string) || data.timeZone !== 'Asia/Shanghai' || typeof data.complete !== 'boolean') invalid('Daily Context 来源或完整性标记无效');
  if (data.source !== 'desktop' || !data.complete || !Number.isSafeInteger(data.calendarRevision) || Number(data.calendarRevision) < 0) insufficient('需要完整且有版本的桌面 Context');
  const capturedAt = timestamp(data.capturedAt);
  if (capturedAt > day.now || Date.parse(day.now) - Date.parse(capturedAt) > DAILY_PLANNING_MAX_CONTEXT_AGE_MINUTES * 60000) insufficient('Daily Context 已过时或来自未来');
  return { capturedAt, revision: data.calendarRevision as number };
}
function identifier(value: unknown, seen: Set<string>): void {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || seen.has(value)) invalid('Daily Context 记录 ID 无效或重复');
  seen.add(value);
}
export function validateDailyPlanningContext(value: unknown, day: DailyPlanningDay): DailyPlanningFacts {
  const data = object(value, ['tasks', 'calendar']);
  if (!Object.hasOwn(data, 'tasks') || !Object.hasOwn(data, 'calendar')) invalid('请明确提供 Task / Calendar Context 或 null');
  if (data.tasks === null && data.calendar === null) insufficient('没有获准提供的 Daily Context');
  let capturedAt: string | null = null, calendarRevision: number | null = null;
  let unfinishedTaskCount: number | null = null, nearDeadlineTaskCount: number | null = null, todayEventCount: number | null = null;
  function sameSnapshot(meta: { capturedAt: string; revision: number }): void {
    if (capturedAt !== null && (capturedAt !== meta.capturedAt || calendarRevision !== meta.revision)) insufficient('Task 与 Calendar 不是同一批版本快照');
    capturedAt = meta.capturedAt; calendarRevision = meta.revision;
  }
  if (data.tasks !== null) {
    const tasks = object(data.tasks, ['source', 'capturedAt', 'calendarRevision', 'complete', 'timeZone', 'format', 'tasks', 'totalMatching', 'truncated']);
    sameSnapshot(metadata(tasks, day));
    if (!['records', 'legacy'].includes(tasks.format as string) || typeof tasks.truncated !== 'boolean' || !Array.isArray(tasks.tasks)
      || !Number.isSafeInteger(tasks.totalMatching) || Number(tasks.totalMatching) < 0) invalid('Task Context 格式无效');
    if (tasks.format !== 'records' || tasks.truncated || tasks.totalMatching !== tasks.tasks.length || tasks.tasks.length > DAILY_PLANNING_MAX_TASKS) insufficient('Task Context 不完整、旧格式或超过范围');
    unfinishedTaskCount = 0; nearDeadlineTaskCount = 0;
    const seen = new Set<string>();
    for (const raw of tasks.tasks) {
      const task = object(raw, ['id', 'title', 'status', 'estimatedMinutes', 'remainingMinutes', 'dueAt', 'source', 'revision', 'calendarBlockIds', 'legacyScheduledEventId']);
      identifier(task.id, seen);
      if (!['inbox', 'ready', 'in_progress', 'blocked', 'done', 'completed', 'cancelled'].includes(task.status as string)) invalid('Task 状态无效');
      if (!Number.isSafeInteger(task.revision) || Number(task.revision) < 0) insufficient('Task 缺少可靠版本');
      const deadline = task.dueAt === null ? null : timestamp(task.dueAt);
      if (['done', 'completed', 'cancelled'].includes(task.status as string)) continue;
      unfinishedTaskCount++;
      if (deadline !== null && deadline > day.now && Date.parse(deadline) - Date.parse(day.now) <= DAILY_PLANNING_NEAR_DEADLINE_HOURS * 3600000) nearDeadlineTaskCount++;
    }
  }
  if (data.calendar !== null) {
    const calendar = object(data.calendar, ['source', 'capturedAt', 'calendarRevision', 'complete', 'timeZone', 'range', 'events']);
    sameSnapshot(metadata(calendar, day));
    const range = object(calendar.range, ['startDate', 'endDate']), startDate = date(range.startDate), endDate = date(range.endDate);
    if (endDate < startDate || (Date.parse(endDate) - Date.parse(startDate)) / 86400000 >= 7) invalid('Calendar Context 日期范围无效');
    if (startDate > day.localDate || endDate < day.localDate) insufficient('Calendar Context 未覆盖北京时间今天');
    if (!Array.isArray(calendar.events)) invalid('Calendar Context 列表无效');
    if (calendar.events.length > DAILY_PLANNING_MAX_EVENTS) insufficient('Calendar Context 超过范围');
    const seen = new Set<string>(); todayEventCount = 0;
    for (const raw of calendar.events) {
      const event = object(raw, ['id', 'title', 'kind', 'courseId', 'taskId', 'revision', 'fixed', 'completed', 'blocksTime', 'date', 'endDate', 'startTime', 'endTime', 'startAt', 'endAt']);
      identifier(event.id, seen);
      if (!['course', 'event', 'travel'].includes(event.kind as string)) invalid('Calendar Context 日程类型无效');
      const start = timestamp(event.startAt), end = timestamp(event.endAt);
      if (end <= start) invalid('Calendar Context 日程起止无效');
      if (start < day.endAt && end > day.startAt) todayEventCount++;
    }
  }
  return Object.freeze({ day, basis: Object.freeze({ source: 'desktop', timeZone: 'Asia/Shanghai', capturedAt: capturedAt!,
    calendarRevision: calendarRevision!, unfinishedTaskCount, todayEventCount, nearDeadlineTaskCount }) });
}

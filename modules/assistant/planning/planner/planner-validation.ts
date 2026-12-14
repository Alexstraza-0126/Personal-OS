import { interval, validTime } from '../../../calendar/domain.mjs';
import { getContextPolicy } from '../context-policy';
import { readMetadata, readRange, readTimestamp, requireContext, requireUniqueIds } from '../context-validation';
import type { PlanningContext, PlanningRequest } from '../request-types';
import type { CalendarContext, TaskContext } from '../context-types';

export function validatePlannerRequest(request: PlanningRequest): void {
  requireContext(request && typeof request === 'object' && typeof request.userGoal === 'string', '需要有效的 PlanningRequest');
  const policy = getContextPolicy(request.intent);
  requireContext(Array.isArray(request.requiredContext) && request.requiredContext.length === policy.requiredContext.length
    && policy.requiredContext.every((kind, index) => kind === request.requiredContext[index]), '请求 Context 不符合意图策略');
  requireContext(request.constraints && Array.isArray(request.constraints.selectedTaskIds), '缺少规划约束');
  const { durationMinutes, dailyWindow, selectedTaskIds } = request.constraints;
  requireContext(durationMinutes === null || (Number.isInteger(durationMinutes) && durationMinutes >= 1 && durationMinutes <= 1440), '规划时长无效');
  requireContext(dailyWindow === null || (dailyWindow && validTime(dailyWindow.startTime) && validTime(dailyWindow.endTime)
    && (dailyWindow.endTime === '00:00' || dailyWindow.endTime > dailyWindow.startTime)), '可用时段无效');
  requireContext(selectedTaskIds.length <= 30 && selectedTaskIds.every((id: string) => typeof id === 'string' && id.trim())
    && new Set(selectedTaskIds).size === selectedTaskIds.length, '任务选择无效');
  requireContext(Array.isArray(request.clarifications) && request.clarifications.every((item) => item
    && ['intent', 'timeframe', 'durationMinutes', 'dailyWindow'].includes(item.field) && typeof item.reason === 'string' && typeof item.message === 'string')
    && request.needsClarification === (request.clarifications.length > 0), '请求澄清信息不一致');
  if (request.timeframe !== null) {
    requireContext(request.timeframe.timeZone === 'Asia/Shanghai', '规划时区无效');
    readRange(request.timeframe);
  }
}

export function validatePlannerContext(request: PlanningRequest, context: PlanningContext, now: string): { calendar: CalendarContext; tasks: TaskContext } {
  const calendar = context?.calendar, tasks = context?.tasks;
  requireContext(calendar && tasks, '排程需要 Calendar 和 Task Context');
  const meta = readMetadata(calendar);
  requireContext(tasks.complete === true && tasks.truncated === false, '任务 Context 不完整，请缩小任务范围后重新读取');
  const taskMeta = readMetadata({ ...tasks, complete: true });
  requireContext(calendar.timeZone === 'Asia/Shanghai' && tasks.timeZone === 'Asia/Shanghai'
    && meta.source === taskMeta.source && meta.calendarRevision === taskMeta.calendarRevision && meta.capturedAt === taskMeta.capturedAt, 'Context 来源、时区或版本不一致');
  requireContext(request.timeframe && calendar.range.startDate === request.timeframe.startDate && calendar.range.endDate === request.timeframe.endDate, 'Context 日期范围与请求不一致');
  requireContext(readTimestamp(now) >= readTimestamp(meta.capturedAt), '计算时刻不能早于快照');
  requireContext(Array.isArray(calendar.events) && Array.isArray(tasks.tasks) && tasks.totalMatching === tasks.tasks.length, 'Context 记录不完整');
  requireUniqueIds(calendar.events);
  requireUniqueIds(tasks.tasks);
  for (const event of calendar.events) {
    let time;
    try { time = interval(event); } catch { requireContext(false, 'Context 日程时间无效'); }
    requireContext(time.start === readTimestamp(event.startAt) && time.end === readTimestamp(event.endAt)
      && typeof event.completed === 'boolean' && event.blocksTime === !event.completed, 'Context 占用信息不一致');
  }
  for (const task of tasks.tasks) {
    requireContext(['inbox', 'ready', 'in_progress', 'blocked', 'done', 'cancelled'].includes(task.status), '任务状态无效');
    for (const value of [task.estimatedMinutes, task.remainingMinutes]) requireContext(value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0), '任务时长事实无效');
    requireContext(task.revision === null || (Number.isSafeInteger(task.revision) && task.revision >= 0), '任务版本无效');
    requireContext(task.calendarBlockIds === null || (Array.isArray(task.calendarBlockIds) && task.calendarBlockIds.every((id: string) => typeof id === 'string' && id.length > 0)), '任务关联无效');
    requireContext(task.legacyScheduledEventId === null || (typeof task.legacyScheduledEventId === 'string' && task.legacyScheduledEventId.length > 0), '旧任务关联无效');
    if (task.dueAt !== null) readTimestamp(task.dueAt);
  }
  return { calendar, tasks };
}

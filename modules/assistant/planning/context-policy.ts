import { readCalendarContext } from './calendar-read-adapter';
import { readTaskContext } from './task-read-adapter';
import { freezeContext, readRange, readTimestamp } from './context-validation';
import { PlanningRequestError } from './request-types';
import type { AgentIntent, ContextPolicy, PlanningContext, PlanningRequest, PlanningSnapshots } from './request-types';

/** Business contexts are derived from intent, never from user instructions or arbitrary tool names. */
export function getContextPolicy(intent: AgentIntent): ContextPolicy {
  switch (intent) {
    case 'schedule_planning': return freezeContext({ intent, requiredContext: ['calendar', 'tasks'], taskLimit: 30, includeCompletedTasks: false });
    case 'task_organization': return freezeContext({ intent, requiredContext: ['tasks'], taskLimit: 30, includeCompletedTasks: false });
    case 'general_chat':
    case 'unknown': return freezeContext({ intent, requiredContext: [], taskLimit: 30, includeCompletedTasks: false });
    default: throw new PlanningRequestError('CONTEXT_POLICY_VIOLATION', '不支持该 Agent 意图');
  }
}

/** Composes only permitted E.1 DTOs; it performs no I/O, planning, availability search or upload. */
export function composePlanningContext(request: PlanningRequest, snapshots: PlanningSnapshots): PlanningContext {
  const policy = getContextPolicy(request.intent);
  if (!Array.isArray(request.requiredContext) || request.requiredContext.length !== policy.requiredContext.length
    || policy.requiredContext.some((kind, index) => request.requiredContext[index] !== kind)) {
    throw new PlanningRequestError('CONTEXT_POLICY_VIOLATION', '请求 Context 与意图策略不一致');
  }
  if (!policy.requiredContext.length) return freezeContext({ calendar: null, tasks: null });
  if (!snapshots || typeof snapshots !== 'object') throw new PlanningRequestError('INVALID_INPUT', '缺少规划数据快照');
  let calendar: PlanningContext['calendar'] = null;
  let tasks: PlanningContext['tasks'] = null;
  if (policy.requiredContext.includes('calendar')) {
    if (!request.timeframe) throw new PlanningRequestError('NEEDS_CLARIFICATION', '请先明确日期范围，再读取日程 Context');
    if (request.timeframe.timeZone !== 'Asia/Shanghai') throw new PlanningRequestError('INVALID_INPUT', '规划时区必须为 Asia/Shanghai');
    readRange(request.timeframe);
    if (!snapshots.calendar) throw new PlanningRequestError('INVALID_INPUT', '缺少日程快照');
    calendar = readCalendarContext(snapshots.calendar, request.timeframe);
  }
  if (policy.requiredContext.includes('tasks')) {
    if (!snapshots.tasks) throw new PlanningRequestError('INVALID_INPUT', '缺少任务快照');
    const ids = request.constraints?.selectedTaskIds;
    if (!Array.isArray(ids)) throw new PlanningRequestError('INVALID_INPUT', '任务选择格式无效');
    tasks = readTaskContext(snapshots.tasks, { limit: policy.taskLimit, includeCompleted: policy.includeCompletedTasks,
      taskIds: ids.length ? ids : undefined });
  }
  if (calendar && tasks && (calendar.source !== tasks.source || calendar.calendarRevision !== tasks.calendarRevision
    || readTimestamp(calendar.capturedAt) !== readTimestamp(tasks.capturedAt))) {
    throw new PlanningRequestError('CONTEXT_MISMATCH', '日程与任务必须来自同一批已核对版本的数据快照');
  }
  return freezeContext({ calendar, tasks });
}

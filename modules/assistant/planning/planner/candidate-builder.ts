import type { CalendarContext, TaskContextItem } from '../context-types';
import { freezeContext, readTimestamp, requireContext } from '../context-validation';
import type { PlanningRequest } from '../request-types';
import type { CandidatePlan, DurationSource } from './types';

/** Internal builder, called only after validation and selection. No persistence identity is created. */
export function buildCandidatePlan(request: PlanningRequest, calendar: CalendarContext, task: TaskContextItem | null,
  selected: { startAt: string; endAt: string }, durationSource: DurationSource, now: string): CandidatePlan {
  const start = readTimestamp(selected.startAt), end = readTimestamp(selected.endAt);
  requireContext(start > readTimestamp(now), '候选开始时间必须晚于当前时间');
  requireContext(end > start && start % 60000 === 0 && end % 60000 === 0, '候选时间必须为有效的完整分钟');
  const localStart = new Date(start + 8 * 3600000).toISOString();
  const localEnd = new Date(end + 8 * 3600000).toISOString();
  const durationMinutes = (end - start) / 60000;
  const limitations: string[] = [];
  if (calendar.source === 'local-preview' || calendar.calendarRevision === null) limitations.push('预览数据不具备桌面持久化版本保障。');
  if (task && (task.revision === null || task.calendarBlockIds === null)) limitations.push('旧任务版本或权威关联未知，连接 Proposal 前需要重新核对。');
  if (durationSource !== 'request') limitations.push('采用任务记录中的时长，仍需用户核对实际需求。');
  if (request.timeframe?.source === 'default_today') limitations.push('日期使用默认今天，仍需用户确认。');
  return freezeContext({ goal: request.userGoal, taskId: task?.id ?? null,
    timeframe: { startDate: calendar.range.startDate, endDate: calendar.range.endDate },
    slots: [{ date: localStart.slice(0, 10), endDate: localEnd.slice(0, 10), startTime: localStart.slice(11, 16), endTime: localEnd.slice(11, 16),
      startAt: selected.startAt, endAt: selected.endAt, durationMinutes,
      reason: `指定范围内最早可容纳 ${durationMinutes} 分钟的连续空闲时段，避开快照中的课程和未完成日程${task?.dueAt ? '，且不晚于任务截止时间' : ''}。` }],
    durationSource, strategy: 'earliest_contiguous_fit',
    confidence: { level: limitations.length ? 'limited' : 'high', basis: 'deterministic_constraint_match', limitations },
    basis: { source: calendar.source, capturedAt: calendar.capturedAt, calendarRevision: calendar.calendarRevision,
      taskRevision: task?.revision ?? null, calculatedAt: new Date(readTimestamp(now)).toISOString() },
  });
}

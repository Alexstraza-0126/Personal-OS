import { interval, missingFields, normalizeActions } from '../../../calendar/domain.mjs';
import { readCalendarContext } from '../calendar-read-adapter';
import { readTaskContext } from '../task-read-adapter';
import { ContextReadError, freezeContext, readMetadata, readTimestamp, requireContext } from '../context-validation';
import type { CalendarContext, TaskContextItem } from '../context-types';
import type { CandidatePlan } from '../planner/types';
import type { PlanningSnapshots } from '../request-types';
import { copyCandidate } from './candidate-validation';
import type { ProposalAdapterOptions, ProposalAdapterResult, ProposalContextQuery, ReplanReason } from './types';

function replan(reason: ReplanReason): ProposalAdapterResult {
  return freezeContext({ status: 'replan_required', reason, message: '候选依据或时间窗口已失效，需要重新规划。' });
}

/** Re-read → validate → map. Never creates or applies a Proposal or calls the Planner. */
export async function prepareProposalInput(candidate: CandidatePlan, options: ProposalAdapterOptions): Promise<ProposalAdapterResult> {
  let plan: CandidatePlan, readStarted: number, titleOverride: string | undefined;
  try {
    plan = copyCandidate(candidate);
    requireContext(options && typeof options.readContext === 'function' && typeof options.now === 'function', '需要只读快照读取器和时钟');
    titleOverride = options.title;
    requireContext(titleOverride === undefined || (typeof titleOverride === 'string' && titleOverride.trim() && titleOverride.length <= 120), '请提供 1–120 字的事项标题');
    readStarted = readTimestamp(options.now());
    requireContext(readStarted >= readTimestamp(plan.basis.calculatedAt), '校验时钟早于候选计算时间');
  } catch {
    return freezeContext({ status: 'invalid_candidate', message: '候选字段、标题或时钟无效，请核对后重试。' });
  }

  const query: ProposalContextQuery = freezeContext({
    range: { ...plan.timeframe },
    requiredContext: plan.taskId === null ? ['calendar'] : ['calendar', 'tasks'],
    selectedTaskIds: plan.taskId === null ? [] : [plan.taskId],
  });
  let snapshots: PlanningSnapshots, calendar: CalendarContext, task: TaskContextItem | null = null, checkedAt: number;
  try {
    snapshots = await options.readContext(query);
    // Check after the asynchronous read: a slot may have expired while waiting.
    checkedAt = readTimestamp(options.now());
    requireContext(checkedAt >= readStarted && snapshots?.calendar, '重新读取失败或时钟倒退');
    calendar = readCalendarContext(snapshots.calendar, plan.timeframe);
    const capturedAt = readTimestamp(calendar.capturedAt);
    requireContext(capturedAt >= readStarted && capturedAt <= checkedAt, '读取器返回了旧快照或未来快照');
    if (plan.taskId !== null) {
      requireContext(snapshots.tasks, '缺少所选任务的完整快照');
      const taskMetadata = readMetadata(snapshots.tasks);
      requireContext(taskMetadata.source === calendar.source && taskMetadata.calendarRevision === calendar.calendarRevision
        && taskMetadata.capturedAt === calendar.capturedAt, '日历和任务快照必须来自同一次一致性读取');
    }
  } catch {
    return freezeContext({ status: 'context_unavailable', message: '无法取得最新且一致的完整 Context；未生成 Proposal，请重新读取。' });
  }

  if (plan.basis.source !== 'desktop' || calendar.source !== 'desktop'
    || plan.basis.calendarRevision === null || calendar.calendarRevision === null) return replan('version_unavailable');
  if (calendar.calendarRevision !== plan.basis.calendarRevision) return replan('calendar_changed');
  if (plan.taskId !== null) {
    try {
      const tasks = readTaskContext(snapshots.tasks!, { taskIds: [plan.taskId], includeCompleted: true, limit: 1 });
      requireContext(tasks.complete && !tasks.truncated && tasks.tasks.length === 1, '所选任务数据不完整');
      task = tasks.tasks[0];
    } catch (error) {
      if (error instanceof ContextReadError && error.code === 'MISSING_TASK') return replan('task_deleted');
      return freezeContext({ status: 'context_unavailable', message: '所选任务 Context 无效；未生成 Proposal，请重新读取。' });
    }
    if (plan.basis.taskRevision === null || task.revision === null || task.calendarBlockIds === null) return replan('version_unavailable');
    if (task.revision !== plan.basis.taskRevision) return replan('task_changed');
    if (['done', 'cancelled', 'blocked'].includes(task.status) || task.remainingMinutes === 0) return replan('task_unavailable');
    if (task.calendarBlockIds.length || task.legacyScheduledEventId
      || calendar.events.some((event) => event.taskId === task!.id)) return replan('task_already_scheduled');
    const duration = plan.durationSource === 'task_remaining' ? task.remainingMinutes
      : plan.durationSource === 'task_estimate' ? task.estimatedMinutes : plan.slots[0].durationMinutes;
    if (duration !== plan.slots[0].durationMinutes) return replan('task_changed');
    if (task.dueAt !== null && readTimestamp(task.dueAt) < readTimestamp(plan.slots[0].endAt)) return replan('deadline_changed');
  }

  const slot = plan.slots[0], time = interval(slot);
  if (time.start <= checkedAt) return replan('time_elapsed');
  if (calendar.events.some((event) => event.blocksTime
    && readTimestamp(event.startAt) < time.end && time.start < readTimestamp(event.endAt))) return replan('time_conflict');

  try {
    // Only ordinary upsert fields; IDs, expiry and baseRevision remain store-owned.
    const actions = normalizeActions([{
      type: 'upsert', kind: 'event', title: titleOverride ?? task?.title ?? plan.goal,
      date: slot.date, endDate: slot.endDate, startTime: slot.startTime, endTime: slot.endTime, note: slot.reason,
    }]);
    requireContext(missingFields(actions[0]).length === 0, 'Proposal 字段不完整');
    return freezeContext({
      status: 'ready',
      input: { actions, taskId: plan.taskId, expectedRevision: calendar.calendarRevision },
      validation: { checkedAt: new Date(checkedAt).toISOString(), capturedAt: calendar.capturedAt,
        calendarRevision: calendar.calendarRevision, taskRevision: task?.revision ?? null },
    });
  } catch {
    return freezeContext({ status: 'invalid_candidate', message: '候选无法转换为完整 Proposal；请核对事项标题（最多 120 字）和说明。' });
  }
}

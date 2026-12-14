import { interval, validDate, validTime } from '../../../calendar/domain.mjs';
import { freezeContext, readRange, readTimestamp, requireContext } from '../context-validation';
import type { CandidatePlan } from '../planner/types';

/** Copy before awaiting the reader so caller edits cannot bypass validation. */
export function copyCandidate(candidate: CandidatePlan): CandidatePlan {
  const plan = structuredClone(candidate);
  requireContext(plan && typeof plan.goal === 'string' && plan.goal.trim(), '候选目标不能为空');
  requireContext(plan.taskId === null || (typeof plan.taskId === 'string' && plan.taskId.trim()), '候选任务 ID 无效');
  requireContext(plan.strategy === 'earliest_contiguous_fit'
    && ['request', 'task_remaining', 'task_estimate'].includes(plan.durationSource), '候选规划规则无效');
  requireContext(plan.taskId !== null || plan.durationSource === 'request', '普通目标不能使用任务时长');
  const range = readRange(plan.timeframe);
  requireContext(Array.isArray(plan.slots) && plan.slots.length === 1, '第一版只接受一个连续候选时间块');
  const slot = plan.slots[0];
  requireContext(slot && validDate(slot.date) && validDate(slot.endDate)
    && validTime(slot.startTime) && validTime(slot.endTime), '候选日期或时刻无效');
  const time = interval(slot);
  requireContext(time.start === readTimestamp(slot.startAt) && time.end === readTimestamp(slot.endAt)
    && Number.isInteger(slot.durationMinutes) && slot.durationMinutes >= 1 && slot.durationMinutes <= 1440
    && time.end - time.start === slot.durationMinutes * 60000, '候选时间字段不一致');
  requireContext(time.start >= range.start && time.end <= range.end, '候选时间超出规划范围');
  requireContext(typeof slot.reason === 'string' && slot.reason.trim() && slot.reason.length <= 2000, '候选说明无效');
  const basis = plan.basis;
  requireContext(basis && ['desktop', 'local-preview'].includes(basis.source), '候选来源无效');
  for (const revision of [basis.calendarRevision, basis.taskRevision]) {
    requireContext(revision === null || (Number.isSafeInteger(revision) && revision >= 0), '候选版本无效');
  }
  requireContext(plan.taskId !== null || basis.taskRevision === null, '普通目标不应绑定任务版本');
  requireContext(readTimestamp(basis.capturedAt) <= readTimestamp(basis.calculatedAt)
    && readTimestamp(basis.calculatedAt) < time.start, '候选计算时间无效');
  return freezeContext(plan);
}

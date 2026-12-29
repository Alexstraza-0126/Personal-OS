import { calculateAvailability } from '../availability-calculator';
import { ContextReadError, freezeContext, readTimestamp, requireContext } from '../context-validation';
import { PlanningRequestError } from '../request-types';
import type { PlanningContext, PlanningRequest } from '../request-types';
import { buildCandidatePlan } from './candidate-builder';
import { selectEarliestSlot } from './slot-selector';
import { validatePlannerContext, validatePlannerRequest } from './planner-validation';
import type { DurationSource, PlannerClarification, PlannerOptions, PlannerResult } from './types';

function invalid(reason: 'request' | 'context' | 'clock', error: unknown): PlannerResult {
  if (!(error instanceof ContextReadError || error instanceof PlanningRequestError)) throw error;
  return freezeContext({ status: 'invalid_input', reason, message: error.message });
}

/** Deterministic single-goal planner. Inputs are facts, output is only an unpersisted candidate. */
export function planRequest(request: PlanningRequest, context: PlanningContext, options: PlannerOptions): PlannerResult {
  try { validatePlannerRequest(request); } catch (error) { return invalid('request', error); }
  const clarify = (questions: readonly PlannerClarification[]): PlannerResult => freezeContext({ status: 'clarification_required', goal: request.userGoal,
    questions: questions.map((item) => ({ field: item.field, reason: item.reason, message: item.message })) });
  if (request.intent === 'unknown') return clarify([{ field: 'intent', reason: 'unknown_intent', message: '请先明确要安排的目标与时间范围。' }]);
  if (request.intent !== 'schedule_planning') return freezeContext({ status: 'unsupported', intent: request.intent, message: '第一版 Planner 仅处理日程排期；普通聊天和任务整理沿用其原入口。' });
  try {
    readTimestamp(options?.now);
    if (options.deadlineAt != null) readTimestamp(options.deadlineAt);
    if (options.notBefore != null) readTimestamp(options.notBefore);
    for (const slot of options.excludedSlots ?? []) requireContext(readTimestamp(slot.endAt) > readTimestamp(slot.startAt), '排除的候选时间无效');
  } catch (error) { return invalid('clock', error); }

  const questions: PlannerClarification[] = request.clarifications.map((item) => ({ ...item }));
  const addMissing = (field: PlannerClarification['field'], message: string) => {
    if (!questions.some((item) => item.field === field)) questions.push({ field, reason: 'missing', message });
  };
  if (!request.userGoal.trim()) addMissing('goal', '请说明要安排的目标。');
  if (!request.timeframe) addMissing('timeframe', '请明确规划日期范围。');
  if (!request.constraints.dailyWindow) addMissing('dailyWindow', '请明确每天可安排的时段。');
  const ids = request.constraints.selectedTaskIds;
  if (ids.length > 1) questions.push({ field: 'task', reason: 'multiple_tasks', message: '第一版每次安排一个任务，请选择一个目标。' });
  if (request.constraints.durationMinutes === null) addMissing('durationMinutes', '请提供目标时长，或选择具有有效时长的任务。');
  // Only a genuinely missing duration can be supplied by a task fact. Conflicting/invalid prose stays unresolved.
  if (questions.some((item) => item.field !== 'durationMinutes' || item.reason !== 'missing')) return clarify(questions);
  if (request.constraints.durationMinutes === null && !ids.length) return clarify(questions);

  let checked: ReturnType<typeof validatePlannerContext>;
  try { checked = validatePlannerContext(request, context, options.now); } catch (error) { return invalid('context', error); }
  const { calendar, tasks } = checked;
  const task = ids.length ? tasks.tasks.find((item) => item.id === ids[0]) ?? null : null;
  if (ids.length && !task) return clarify([{ field: 'task', reason: 'task_unavailable', message: '所选任务不在当前 Context 中，请重新选择或读取。' }]);
  if (task && ['done', 'cancelled', 'blocked'].includes(task.status)) return clarify([{ field: 'task', reason: 'task_unavailable', message: '所选任务已完成、已取消或受阻，请先核对任务状态。' }]);
  if (task && (task.calendarBlockIds?.length || task.legacyScheduledEventId || calendar.events.some((event) => event.taskId === task.id))) {
    return clarify([{ field: 'task', reason: 'already_scheduled', message: '该任务已有日程关联，请先确认现有安排；本次不会自动重排或重复安排。' }]);
  }
  if (task?.remainingMinutes === 0) return clarify([{ field: 'durationMinutes', reason: 'zero_remaining', message: '任务记录的剩余时长为零，请先核对是否仍有待安排工作。' }]);
  let durationMinutes = request.constraints.durationMinutes;
  let durationSource: DurationSource = 'request';
  if (durationMinutes === null && task) {
    durationMinutes = task.remainingMinutes ?? task.estimatedMinutes;
    durationSource = task.remainingMinutes !== null ? 'task_remaining' : 'task_estimate';
  }
  if (durationMinutes === null || !Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
    return clarify([{ field: 'durationMinutes', reason: 'missing_or_invalid', message: '请明确 1–1440 分钟的有效目标时长。' }]);
  }
  const unresolved = questions.filter((item) => item.field !== 'durationMinutes' || item.reason !== 'missing');
  if (unresolved.length) return clarify(unresolved);
  if (task?.dueAt && readTimestamp(task.dueAt) <= readTimestamp(options.now)) return freezeContext({ status: 'no_solution', goal: request.userGoal,
    reason: 'deadline_unreachable', requiredMinutes: durationMinutes, availableMinutes: 0, longestWindowMinutes: 0, message: '任务截止时间已到，无法在截止前安排，请确认新的要求。' });

  // Ask for all minute-sized gaps so "no window" and "not enough continuous time" remain distinguishable.
  const availability = calculateAvailability(calendar, { now: options.now, minDurationMinutes: 1, dailyWindow: request.constraints.dailyWindow! });
  const deadline = [task?.dueAt, options.deadlineAt].filter((value): value is string => !!value).sort((a, b) => readTimestamp(a) - readTimestamp(b))[0] ?? null;
  // Candidate-relative changes only narrow already verified free slots; courses and deadlines still apply.
  const notBefore = options.notBefore != null ? readTimestamp(options.notBefore) : -Infinity;
  const excludedSlots = (options.excludedSlots ?? []).map((excluded) => ({
    start: readTimestamp(excluded.startAt),
    end: readTimestamp(excluded.endAt),
  }));
  const freeSlots = availability.freeSlots.flatMap((slot) => {
    const start = Math.max(readTimestamp(slot.startAt), notBefore);
    const end = readTimestamp(slot.endAt);
    let intervals = end > start ? [{ start, end }] : [];
    for (const excluded of excludedSlots) {
      intervals = intervals.flatMap((part) => excluded.end <= part.start || excluded.start >= part.end ? [part]
        : [{ start: part.start, end: Math.min(part.end, excluded.start) }, { start: Math.max(part.start, excluded.end), end: part.end }]
          .filter((item) => item.end > item.start));
    }
    // Conservatively align sliced bounds inward to whole minutes so candidates stay >= notBefore and disjoint from excludedSlots.
    return intervals.map((part) => ({
      start: Math.ceil(part.start / 60000) * 60000,
      end: Math.floor(part.end / 60000) * 60000,
    })).filter((part) => part.end > part.start).map((part) => ({
      ...slot, startAt: new Date(part.start).toISOString(), endAt: new Date(part.end).toISOString(),
      durationMinutes: (part.end - part.start) / 60000,
    }));
  });
  const selection = selectEarliestSlot(freeSlots, durationMinutes, deadline, options.now);
  if (selection.status === 'no_solution') return freezeContext({ status: 'no_solution', goal: request.userGoal,
    reason: selection.reason, requiredMinutes: durationMinutes, availableMinutes: selection.availableMinutes, longestWindowMinutes: selection.longestWindowMinutes,
    message: selection.reason === 'no_free_window' ? '指定范围和时段没有未来空闲窗口。'
      : selection.reason === 'deadline_unreachable' ? '截止时间前没有足够长的连续空闲窗口。' : '存在空闲时间，但没有足够长的连续窗口；本次不会拆分任务。' });
  return freezeContext({ status: 'candidate', plan: buildCandidatePlan(request, calendar, task, selection, durationSource, options.now) });
}

import { freezeContext } from '../context-validation';
import type { PlanningRequest } from '../request-types';
import { restrictPlanningMemoryContext } from './memory-context-validation';
import type { PlanningInfluence } from './types';

export const DEFAULT_MEMORY_FALLBACK_WINDOW = Object.freeze({ startTime: '00:00', endTime: '00:00' });

/** Unsupported but explicit time language must remain a question, never become a remembered default. */
export function canUseScheduleMemory(request: PlanningRequest): boolean {
  return request.intent === 'schedule_planning' && request.timeframe !== null && request.constraints.dailyWindow === null
    && request.clarifications.some(item => item.field === 'dailyWindow' && item.reason === 'missing')
    && request.clarifications.every(item => item.reason === 'missing' && ['durationMinutes', 'dailyWindow'].includes(item.field))
    && request.constraints.selectedTaskIds.length <= 1
    && !/(上午|下午|早上|早晨|清晨|中午|晚上|晚间|傍晚|夜间|深夜|凌晨|白天|全天|睡前|饭后|课后|点钟|[\d零〇一二两三四五六七八九十]+\s*(点|时(?!长|间))|时段|时间段|除外|避开|不要|不能|不想|仅限|只能|必须|最迟|最早|尽快|随时|不限|任何时间|越早越好|之前|之后|以前|以后)/.test(request.userGoal.normalize('NFKC'));
}

export function applyPlanningMemory(request: PlanningRequest, value: unknown): PlanningInfluence {
  const owned = structuredClone(request);
  const unchanged = (): PlanningInfluence => freezeContext({ request: owned, fallbackRequest: null, basis: null, description: null });
  if (!canUseScheduleMemory(request)) return unchanged();
  const context = restrictPlanningMemoryContext(value);
  if (context.status !== 'ready' || !context.basis?.enabled) return unchanged();
  const preference = context.preferences.find(item => item.category === 'schedule_preference');
  if (!preference || preference.category !== 'schedule_preference' || context.basis.generation === null) return unchanged();
  const weekend = preference.value.weekend;
  const dailyWindow = { startTime: preference.value.startTime, endTime: preference.value.endTime === '24:00' ? '00:00' : preference.value.endTime };
  const clarifications = owned.clarifications.filter(item => item.field !== 'dailyWindow');
  const effective = freezeContext({ ...owned, constraints: { ...owned.constraints, dailyWindow }, clarifications, needsClarification: clarifications.length > 0 });
  return freezeContext({ request: effective,
    fallbackRequest: { ...effective, constraints: { ...effective.constraints, dailyWindow: { ...DEFAULT_MEMORY_FALLBACK_WINDOW } } },
    basis: { generation: context.basis.generation, revision: context.basis.revision, preferenceId: preference.id },
    ...(weekend && { weekendWindow: { ...weekend, endTime: weekend.endTime === '24:00' ? '00:00' : weekend.endTime } }),
    description: weekend
      ? `周一至周五 ${preference.value.startTime}–${preference.value.endTime}，周末 ${weekend.startTime}–${weekend.endTime}（北京时间，用户确认保存的偏好）`
      : `常用规划时段 ${preference.value.startTime}–${preference.value.endTime}（北京时间，用户确认保存的偏好）` });
}

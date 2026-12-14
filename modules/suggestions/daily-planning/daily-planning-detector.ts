import type { SuggestionSnapshot } from '../types';
import { evaluateSuggestionPolicy } from '../suggestion-policy';
import { validateCreateSuggestion, validateSuggestionSnapshot } from '../suggestion-validation';
import { checkDailyPlanningPolicy } from './daily-planning-policy';
import { getDailyPlanningDay, validateDailyPlanningContext } from './daily-planning-validation';
import { DailyPlanningError } from './types';
import type { DailyPlanningCandidate, DailyPlanningDetectionResult, DailyPlanningReason } from './types';

/** Pure: reads supplied facts and suppression state only; never starts a planning flow. */
export function detectDailyPlanning(context: unknown, options: Readonly<{ snapshot: SuggestionSnapshot; now: string }>): DailyPlanningDetectionResult {
  try {
    const snapshot = validateSuggestionSnapshot(options.snapshot), enabled = checkDailyPlanningPolicy(snapshot.policy);
    if (!enabled.allowed) return Object.freeze({ status: 'disabled', reason: enabled.reason === 'global_disabled' ? 'global_disabled' : 'scenario_disabled', candidate: null });
    const day = getDailyPlanningDay(options.now), key = { type: 'daily_planning' as const, topicKey: 'daily-planning', episodeKey: day.localDate };
    const gate = evaluateSuggestionPolicy(snapshot, key, day.now);
    if (!gate.allowed) return Object.freeze({ status: 'suppressed', reason: gate.reason as 'duplicate' | 'cooldown' | 'clock_rollback', localDate: day.localDate,
      ...(gate.retryAt ? { retryAt: gate.retryAt } : {}), candidate: null });
    const facts = validateDailyPlanningContext(context, day), basis = facts.basis;
    const reasons: DailyPlanningReason[] = [];
    if (Number(basis.unfinishedTaskCount) > 0) reasons.push('unfinished_tasks');
    if (Number(basis.todayEventCount) > 0) reasons.push('today_events');
    if (Number(basis.nearDeadlineTaskCount) > 0) reasons.push('near_deadline_tasks');
    if (!reasons.length) return Object.freeze({ status: 'no_value', localDate: day.localDate, candidate: null });
    const summary = Number(basis.unfinishedTaskCount) > 0
      ? Number(basis.todayEventCount) > 0 ? '今天有未完成待办和日程安排。' : '当前有未完成待办。'
      : '今天有日程安排。';
    const candidate = validateCreateSuggestion({ ...key, title: '今日规划邀请',
      description: `${summary}${Number(basis.nearDeadlineTaskCount) > 0 ? '近期有任务截止。' : ''}可以先核对已有安排，再决定是否为一项任务规划时间。`,
      priority: 'information', dedupeKey: `daily-planning:${day.localDate}`, localDate: day.localDate,
      expiresAt: day.endAt, dailyPlanningBasis: basis }) as DailyPlanningCandidate;
    return Object.freeze({ status: 'ready', candidate, reasons: Object.freeze(reasons), detectedAt: day.now });
  } catch (error) {
    return Object.freeze({ status: error instanceof DailyPlanningError && error.code === 'INSUFFICIENT_CONTEXT' ? 'insufficient_context' : 'invalid_input',
      reason: error instanceof DailyPlanningError ? error.code : 'INVALID_INPUT', message: error instanceof Error ? error.message : '无法核对 Daily Context', candidate: null });
  }
}

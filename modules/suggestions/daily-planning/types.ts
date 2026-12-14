import type { CalendarContext, TaskContext } from '../../../lib/agent/context-types';
import type { CreateSuggestionInput, DailyPlanningSuggestionBasis, DailyPlanningSuggestionDetails, Suggestion, SuggestionService } from '../types';

/** Null means not supplied / not authorized, rather than a successful empty read. */
export type DailyPlanningContext = Readonly<{ tasks: TaskContext | null; calendar: CalendarContext | null }>;
export type DailyPlanningReason = 'unfinished_tasks' | 'today_events' | 'near_deadline_tasks';
export type DailyPlanningCandidate = Readonly<CreateSuggestionInput & DailyPlanningSuggestionDetails & { type: 'daily_planning' }>;
export type DailyPlanningDetectionResult =
  | Readonly<{ status: 'ready'; candidate: DailyPlanningCandidate; reasons: readonly DailyPlanningReason[]; detectedAt: string }>
  | Readonly<{ status: 'no_value'; localDate: string; candidate: null }>
  | Readonly<{ status: 'disabled'; reason: 'global_disabled' | 'scenario_disabled'; candidate: null }>
  | Readonly<{ status: 'suppressed'; reason: 'duplicate' | 'cooldown' | 'clock_rollback'; localDate: string; retryAt?: string; candidate: null }>
  | Readonly<{ status: 'insufficient_context' | 'invalid_input'; reason: string; message: string; candidate: null }>;
export type DailyPlanningSuggestionService = Pick<SuggestionService, 'getSnapshot' | 'createSuggestion'>;
export type DailyPlanningGenerationResult = Readonly<{
  status: 'created' | 'no_value' | 'disabled' | 'suppressed' | 'insufficient_context' | 'invalid_input' | 'error';
  detection: DailyPlanningDetectionResult | null;
  created: Suggestion | null;
  error?: Readonly<{ code: string; message: string }>;
}>;
export type DailyPlanningDay = Readonly<{ now: string; localDate: string; startAt: string; endAt: string }>;
export type DailyPlanningFacts = Readonly<{ day: DailyPlanningDay; basis: DailyPlanningSuggestionBasis }>;
export class DailyPlanningError extends Error {
  constructor(public readonly code: 'INVALID_INPUT' | 'INSUFFICIENT_CONTEXT', message: string) {
    super(message);
    this.name = 'DailyPlanningError';
  }
}

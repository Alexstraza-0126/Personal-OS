import type { ContextInterval, ContextSource, DateRange } from '../context-types';
import type { AgentIntent, RequestClarification } from '../request-types';

export type DurationSource = 'request' | 'task_remaining' | 'task_estimate';
export type CandidateSlot = ContextInterval & Readonly<{ durationMinutes: number; reason: string }>;
export type CandidatePlan = Readonly<{
  goal: string;
  taskId: string | null;
  timeframe: DateRange;
  slots: readonly [CandidateSlot];
  durationSource: DurationSource;
  strategy: 'earliest_contiguous_fit';
  /** Constraint-match evidence, not a probability of task completion or optimality. */
  confidence: Readonly<{ level: 'high' | 'limited'; basis: 'deterministic_constraint_match'; limitations: readonly string[] }>;
  basis: Readonly<{
    source: ContextSource;
    capturedAt: string;
    calendarRevision: number | null;
    taskRevision: number | null;
    calculatedAt: string;
  }>;
}>;
export type PlannerClarification = Readonly<{
  field: RequestClarification['field'] | 'task' | 'goal';
  reason: string;
  message: string;
}>;
export type NoSolutionReason = 'no_free_window' | 'insufficient_contiguous_time' | 'deadline_unreachable';
export type SlotSelection =
  | Readonly<{ status: 'selected'; startAt: string; endAt: string }>
  | Readonly<{ status: 'no_solution'; reason: NoSolutionReason; availableMinutes: number; longestWindowMinutes: number }>;
export type PlannerResult =
  | Readonly<{ status: 'candidate'; plan: CandidatePlan }>
  | Readonly<{ status: 'clarification_required'; goal: string; questions: readonly PlannerClarification[] }>
  | Readonly<{ status: 'no_solution'; goal: string; reason: NoSolutionReason; requiredMinutes: number; availableMinutes: number; longestWindowMinutes: number; message: string }>
  | Readonly<{ status: 'unsupported'; intent: AgentIntent; message: string }>
  | Readonly<{ status: 'invalid_input'; reason: 'request' | 'context' | 'clock'; message: string }>;
export type PlannerOptions = Readonly<{
  now: string;
  weekendWindow?: Readonly<{ startTime: string; endTime: string }>;
  deadlineAt?: string | null;
  notBefore?: string | null;
  excludedSlots?: readonly Readonly<{ startAt: string; endAt: string }>[];
}>;

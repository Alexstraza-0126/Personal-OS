import type { TaskContext } from '../../../lib/agent/context-types';
import type { CreateSuggestionInput, Suggestion, SuggestionService, TaskRiskSuggestionBasis, TaskRiskSuggestionDetails } from '../types';

export type TaskRiskContext = TaskContext;
export type TaskRiskFacts = Readonly<{
  taskId: string;
  revision: number;
  deadline: string | null;
}>;
export type TaskRiskExcludedReason = 'completed' | 'cancelled' | 'no_deadline' | 'linked_schedule' | 'deadline_passed' | 'outside_window';
export type TaskRiskCandidate = Readonly<CreateSuggestionInput & TaskRiskSuggestionDetails & { type: 'task_risk'; priority: 'attention' }>;
export type TaskRiskDetectionResult =
  | Readonly<{ status: 'ready'; suggestions: readonly TaskRiskCandidate[]; excluded: readonly Readonly<{ taskId: string; reason: TaskRiskExcludedReason }>[];
    checkedTasks: readonly TaskRiskFacts[]; basis: Readonly<Omit<TaskRiskSuggestionBasis, 'taskRevision'>>; detectedAt: string }>
  | Readonly<{ status: 'disabled'; reason: 'global_disabled' | 'scenario_disabled'; suggestions: readonly [] }>
  | Readonly<{ status: 'insufficient_context' | 'invalid_input'; reason: string; message: string; suggestions: readonly [] }>;
export type TaskRiskSuggestionService = Pick<SuggestionService, 'getSnapshot' | 'createSuggestion' | 'updateSuggestionStatus'>;
export type TaskRiskGenerationResult = Readonly<{
  status: 'completed' | 'disabled' | 'insufficient_context' | 'invalid_input' | 'error';
  detection: TaskRiskDetectionResult | null;
  created: readonly Suggestion[];
  invalidatedIds: readonly string[];
  suppressed: readonly Readonly<{ taskId: string; dedupeKey: string; reason: 'duplicate' | 'cooldown' }>[];
  error?: Readonly<{ code: string; message: string }>;
}>;
export type ValidatedTaskRiskTask = Readonly<{
  id: string;
  title: string;
  status: 'inbox' | 'ready' | 'in_progress' | 'blocked' | 'done' | 'cancelled';
  deadline: string | null;
  revision: number;
  hasLinkedSchedule: boolean;
}>;
export type ValidatedTaskRiskContext = Readonly<{
  tasks: readonly ValidatedTaskRiskTask[];
  basis: Readonly<Omit<TaskRiskSuggestionBasis, 'taskRevision'>>;
}>;
export class TaskRiskError extends Error {
  constructor(public readonly code: 'INVALID_INPUT' | 'INSUFFICIENT_CONTEXT' | 'STALE_CONTEXT', message: string) {
    super(message);
    this.name = 'TaskRiskError';
  }
}

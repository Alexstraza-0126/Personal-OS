import type { DateRange } from '../context-types';
import type { PlanningSnapshots } from '../request-types';
import type { PlanAction } from '../../../../lib/personal-os-model';
import type { TaskDraft } from '../../../tasks/domain.mjs';

/** Reader must fetch saved data anew, not return the Planner's cached Context. */
export type ProposalContextQuery = Readonly<{
  range: DateRange;
  requiredContext: readonly ('calendar' | 'tasks')[];
  selectedTaskIds: readonly string[];
}>;
export type ProposalAdapterOptions = Readonly<{
  readContext: (query: ProposalContextQuery) => Promise<PlanningSnapshots>;
  /** Called before and after the read; no hidden system clock. */
  now: () => string;
  /** Optional reviewed title; no automatic truncation of the user's goal. */
  title?: string;
}>;
/** Matches createPlanProposal(actions, taskId, expectedRevision). No writes here. */
export type ProposalInput = Readonly<{
  actions: PlanAction[];
  taskId: string | null;
  expectedRevision: number;
  newTask?: TaskDraft;
}>;
export type ReplanReason = 'calendar_changed' | 'task_changed' | 'task_deleted'
  | 'task_unavailable' | 'task_already_scheduled' | 'deadline_changed'
  | 'time_elapsed' | 'time_conflict' | 'version_unavailable';
export type ProposalAdapterResult =
  | Readonly<{
    status: 'ready';
    input: ProposalInput;
    validation: Readonly<{ checkedAt: string; capturedAt: string; calendarRevision: number; taskRevision: number | null }>;
  }>
  | Readonly<{ status: 'replan_required'; reason: ReplanReason; message: string }>
  | Readonly<{ status: 'invalid_candidate' | 'context_unavailable'; message: string }>;

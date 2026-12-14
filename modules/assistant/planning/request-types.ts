import type { CalendarContext, CalendarSnapshot, DateRange, TaskContext, TaskSnapshot } from './context-types';

export type AgentIntent = 'schedule_planning' | 'task_organization' | 'general_chat' | 'unknown';
export type AgentContextKind = 'calendar' | 'tasks';
export type IntentRoute = Readonly<{
  intent: AgentIntent;
  reason: 'schedule_keyword' | 'task_keyword' | 'conversation_keyword' | 'ambiguous' | 'unsupported' | 'unmatched' | 'empty';
}>;
export type PlanningTimeframe = DateRange & Readonly<{
  timeZone: 'Asia/Shanghai';
  source: 'user_text' | 'explicit' | 'default_today';
}>;
export type PlanningConstraints = Readonly<{
  durationMinutes: number | null;
  dailyWindow: Readonly<{ startTime: string; endTime: string }> | null;
  /** Application-supplied selection only; IDs are never extracted from user prose. */
  selectedTaskIds: readonly string[];
}>;
export type RequestClarification = Readonly<{
  field: 'intent' | 'timeframe' | 'durationMinutes' | 'dailyWindow';
  reason: 'unknown_intent' | 'missing' | 'ambiguous' | 'invalid' | 'out_of_range' | 'unsupported';
  message: string;
}>;
export type PlanningRequest = Readonly<{
  intent: AgentIntent;
  userGoal: string;
  timeframe: PlanningTimeframe | null;
  constraints: PlanningConstraints;
  requiredContext: readonly AgentContextKind[];
  clarifications: readonly RequestClarification[];
  needsClarification: boolean;
}>;
export type PlanningRequestOptions = Readonly<{
  /** Trusted application clock, including timezone offset. */
  now: string;
  /** Explicit user choices supplied by the caller, not inferred personal preferences. */
  timeframe?: DateRange;
  constraints?: Readonly<{
    durationMinutes?: number;
    dailyWindow?: Readonly<{ startTime: string; endTime: string }>;
    selectedTaskIds?: readonly string[];
  }>;
}>;
export type ContextPolicy = Readonly<{
  intent: AgentIntent;
  requiredContext: readonly AgentContextKind[];
  taskLimit: number;
  includeCompletedTasks: false;
}>;
export type PlanningSnapshots = Readonly<{ calendar?: CalendarSnapshot; tasks?: TaskSnapshot }>;
export type PlanningContext = Readonly<{ calendar: CalendarContext | null; tasks: TaskContext | null }>;

export class PlanningRequestError extends Error {
  constructor(public readonly code: 'INVALID_INPUT' | 'NEEDS_CLARIFICATION' | 'CONTEXT_POLICY_VIOLATION' | 'CONTEXT_MISMATCH', message: string) {
    super(message);
    this.name = 'PlanningRequestError';
  }
}

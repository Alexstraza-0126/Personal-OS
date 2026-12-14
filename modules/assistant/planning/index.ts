export { readCalendarContext } from './calendar-read-adapter';
export { readTaskContext } from './task-read-adapter';
export { calculateAvailability } from './availability-calculator';
export { ContextReadError } from './context-validation';
export { AGENT_TIME_ZONE, MAX_CONTEXT_DAYS } from './context-types';
export type {
  Availability, AvailabilityOptions, CalendarContext, CalendarContextEvent, CalendarSnapshot,
  ContextInterval, ContextMetadata, ContextSource, DateRange, LegacyTaskInput,
  SnapshotMetadata, TaskContext, TaskContextItem, TaskReadOptions, TaskSnapshot,
} from './context-types';

export { routeAgentIntent } from './intent-router';
export { createPlanningRequest } from './planning-request';
export { getContextPolicy, composePlanningContext } from './context-policy';
export { PlanningRequestError } from './request-types';
export type {
  AgentIntent, AgentContextKind, IntentRoute, PlanningTimeframe, PlanningConstraints,
  RequestClarification, PlanningRequest, PlanningRequestOptions, ContextPolicy,
  PlanningSnapshots, PlanningContext,
} from './request-types';

export { planRequest } from './planner/planning-engine';
export type { CandidatePlan, CandidateSlot, DurationSource, NoSolutionReason, PlannerClarification, PlannerOptions, PlannerResult } from './planner/types';

export { prepareProposalInput } from './proposal/proposal-adapter';
export type { ProposalContextQuery, ProposalAdapterOptions, ProposalInput, ReplanReason, ProposalAdapterResult } from './proposal/types';

export { runPlanningAgent } from './service/planning-service';
export { createDesktopContextReader } from './service/desktop-context-reader';
export type { AgentReadQuery, AgentContextReader, AgentProposalBasis, PlanningServiceOptions, PlanningServiceResult, DesktopContextBridge } from './service/types';
export type { PlanningDialogue } from './service/planning-dialogue';
export type { AgentMemoryContextReader, PlanningMemoryBasis, PlanningInfluence } from './memory/types';

import type { CalendarSnapshot, TaskSnapshot } from '../context-types';
import type { PlanningSnapshots } from '../request-types';
import type { ProposalInput } from '../proposal/types';
import type {
  AgentMemoryContextReader,
  PlanningMemoryBasis,
} from '../memory/types';
import type { PlanningDialogue } from './planning-dialogue';
import type { ResponseDetail } from '../../conversation-policy';

export type AgentReadQuery = Readonly<{
  requiredContext: readonly ('calendar' | 'tasks')[];
  selectedTaskIds: readonly string[];
}>;
export type AgentContextReader = (
  query: AgentReadQuery,
) => Promise<PlanningSnapshots>;
/** Session-local evidence, passed to existing IPC preconditions; not a business model. */
export type AgentProposalBasis = Readonly<{
  expectedRevision: number;
  taskId: string | null;
  taskRevision: number | null;
  memory?: PlanningMemoryBasis;
}>;
export type CalendarPage = Readonly<{ query: string; date: string; revision: number; offset: number }>;
export type PlanningServiceOptions = Readonly<{
  now: () => string;
  readContext: AgentContextReader;
  readMemoryContext?: AgentMemoryContextReader;
  selectedTaskIds?: readonly string[];
  hasPendingProposal?: boolean;
  askForMissingDuration?: boolean;
  readFocusPreference?: () => Promise<import('./planning-dialogue').FocusPreference | null>;
  /** Present only for conversational UI callers; strict one-shot callers retain their contract. */
  dialogue?: PlanningDialogue | null;
  responseDetail?: ResponseDetail;
  calendarPage?: CalendarPage;
}>;
export type PlanningServiceResult = (
  | Readonly<{ handled: false }>
  | Readonly<{
      handled: true;
      status: 'proposal';
      reply: string;
      input: ProposalInput;
      basis: AgentProposalBasis;
    }>
  | Readonly<{
      handled: true;
      status:
        | 'clarification'
        | 'no_solution'
        | 'task_summary'
        | 'query'
        | 'cancelled'
        | 'blocked'
        | 'error'
        | 'replan_required';
      reply: string;
    }>
) &
  Readonly<{ dialogue?: PlanningDialogue | null; nextPage?: CalendarPage }>;

/** Structural read-only subset of the existing desktop bridge. */
export type DesktopContextBridge = Readonly<{
  loadState: () => Promise<{
    calendarRevision?: number;
    courses?: CalendarSnapshot['courses'];
    events?: CalendarSnapshot['events'];
    annotations?: CalendarSnapshot['annotations'];
  }>;
  getPersonalModels: () => Promise<{
    revision: number;
    tasks: Extract<TaskSnapshot, { format: 'records' }>['tasks'];
    calendarBlocks: Extract<
      TaskSnapshot,
      { format: 'records' }
    >['calendarBlocks'];
  }>;
}>;

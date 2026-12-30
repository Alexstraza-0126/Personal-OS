import type { PlanningRequest } from '../request-types';
import type { MemoryPreferenceContext } from '../../../../lib/memory/context/memory-context-types';

export type AgentMemoryContextReader = () => Promise<MemoryPreferenceContext>;
export type PlanningMemoryBasis = Readonly<{ generation: string; revision: number; preferenceId: string }>;
export type PlanningInfluence = Readonly<{
  request: PlanningRequest;
  fallbackRequest: PlanningRequest | null;
  basis: PlanningMemoryBasis | null;
  weekendWindow?: Readonly<{ startTime: string; endTime: string }>;
  description: string | null;
}>;
export type ProposalMemoryGuard = Readonly<{ proposalId: string; basis: PlanningMemoryBasis;
  expectedRevision: number; taskId: string | null; taskRevision: number | null }>;
export type ProposalMemoryGuards = Readonly<{ schemaVersion: 1; entries: readonly ProposalMemoryGuard[] }>;
export class PlanningMemoryError extends Error {
  constructor(public readonly code: 'INVALID_MEMORY' | 'REPLAN_REQUIRED', message: string) {
    super(message);
    this.name = 'PlanningMemoryError';
  }
}

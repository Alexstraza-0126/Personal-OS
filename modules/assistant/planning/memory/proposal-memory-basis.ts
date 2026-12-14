import { validateMemoryId, validateMemoryVersion } from '../../../preferences/index';
import { memoryObject, restrictPlanningMemoryContext } from './memory-context-validation';
import { PlanningMemoryError } from './types';
import type { PlanningMemoryBasis, ProposalMemoryGuard, ProposalMemoryGuards } from './types';

export const MEMORY_PROPOSAL_NOTE_PREFIX = 'Memory 偏好参考：';
export const MEMORY_PROPOSAL_GUARD_PREFIX = 'agentProposalMemoryGuard:';

export function proposalMemoryGuardKey(proposalId: string): string {
  return `${MEMORY_PROPOSAL_GUARD_PREFIX}${validateMemoryId(proposalId)}`;
}

export function validatePlanningMemoryBasis(value: unknown): PlanningMemoryBasis {
  try {
    const data = memoryObject(value, ['generation', 'revision', 'preferenceId']);
    const version = validateMemoryVersion({ generation: data.generation, revision: data.revision });
    if (version.generation === null) throw new Error('Missing generation');
    return Object.freeze({ generation: version.generation, revision: version.revision, preferenceId: validateMemoryId(data.preferenceId) });
  } catch { throw new PlanningMemoryError('INVALID_MEMORY', 'Memory 版本依据无效，请重新规划'); }
}

export function assertPlanningMemoryCurrent(basis: PlanningMemoryBasis, value: unknown): void {
  const expected = validatePlanningMemoryBasis(basis), current = restrictPlanningMemoryContext(value);
  if (current.status !== 'ready' || !current.basis?.enabled || current.basis.generation !== expected.generation
    || current.basis.revision !== expected.revision || !current.preferences.some(item => item.id === expected.preferenceId
      && item.category === 'schedule_preference' && item.key === 'preferred_planning_window')) {
    throw new PlanningMemoryError('REPLAN_REQUIRED', 'Memory 偏好已修改、删除或关闭，请重新规划');
  }
}

export function validateProposalMemoryGuards(value: unknown): ProposalMemoryGuards {
  try {
    const data = memoryObject(value, ['schemaVersion', 'entries']);
    if (data.schemaVersion !== 1 || !Array.isArray(data.entries) || data.entries.length > 1000) throw new Error('Invalid guard document');
    const entries = Array.from(data.entries, value => {
      const entry = memoryObject(value, ['proposalId', 'basis', 'expectedRevision', 'taskId', 'taskRevision']);
      if (typeof entry.expectedRevision !== 'number' || !Number.isSafeInteger(entry.expectedRevision) || entry.expectedRevision < 0
        || (entry.taskId === null ? entry.taskRevision !== null : typeof entry.taskId !== 'string' || !entry.taskId.trim()
          || typeof entry.taskRevision !== 'number' || !Number.isSafeInteger(entry.taskRevision) || entry.taskRevision < 0)) throw new Error('Invalid business basis');
      return Object.freeze({ proposalId: validateMemoryId(entry.proposalId), basis: validatePlanningMemoryBasis(entry.basis),
        expectedRevision: entry.expectedRevision, taskId: entry.taskId as string | null, taskRevision: entry.taskRevision as number | null });
    });
    if (new Set(entries.map(item => item.proposalId)).size !== entries.length) throw new Error('Duplicate guards');
    return Object.freeze({ schemaVersion: 1, entries: Object.freeze(entries) });
  } catch { throw new PlanningMemoryError('INVALID_MEMORY', '草案 Memory 校验记录无效，请重新规划，未重置旧记录'); }
}

export function parseProposalMemoryGuards(value: string): ProposalMemoryGuards {
  try {
    if (typeof value !== 'string' || value.length > 500000) throw new Error('Invalid document');
    return validateProposalMemoryGuards(JSON.parse(value));
  } catch { throw new PlanningMemoryError('INVALID_MEMORY', '草案 Memory 校验记录无效，请重新规划，未重置旧记录'); }
}

export function encodeProposalMemoryGuards(entries: readonly ProposalMemoryGuard[]): string {
  return JSON.stringify(validateProposalMemoryGuards({ schemaVersion: 1,
    entries: Array.from(entries, entry => ({ ...entry, basis: validatePlanningMemoryBasis(entry.basis) })) }));
}

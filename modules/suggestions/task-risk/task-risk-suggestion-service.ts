import { SuggestionError } from '../types';
import type { Suggestion, SuggestionSnapshot } from '../types';
import { evaluateSuggestionPolicy } from '../suggestion-policy';
import { validateSuggestionSnapshot } from '../suggestion-validation';
import { detectTaskRisks } from './task-risk-detector';
import { TaskRiskError } from './types';
import type { TaskRiskDetectionResult, TaskRiskGenerationResult, TaskRiskSuggestionService } from './types';

/** Explicit call only; delegates all persistence to the existing Suggestion Service. */
export function generateTaskRiskSuggestions(context: unknown, service: TaskRiskSuggestionService, now: string): TaskRiskGenerationResult {
  let detection: TaskRiskDetectionResult | null = null;
  const created: Suggestion[] = [], invalidatedIds: string[] = [];
  const suppressed: { taskId: string; dedupeKey: string; reason: 'duplicate' | 'cooldown' }[] = [];
  function result(status: TaskRiskGenerationResult['status'], error?: TaskRiskGenerationResult['error']): TaskRiskGenerationResult {
    return Object.freeze({ status, detection, created: Object.freeze(created), invalidatedIds: Object.freeze(invalidatedIds),
      suppressed: Object.freeze(suppressed), ...(error ? { error: Object.freeze(error) } : {}) });
  }
  try {
    let snapshot = validateSuggestionSnapshot(service.getSnapshot());
    detection = detectTaskRisks(context, { policy: snapshot.policy, now });
    if (detection.status !== 'ready') return result(detection.status);
    const facts = new Map(detection.checkedTasks.map(task => [task.taskId, task]));
    const candidates = new Map(detection.suggestions.map(candidate => [candidate.taskId, candidate]));
    for (const record of snapshot.suggestions) {
      if (!record.taskId || !record.taskRiskBasis || !facts.has(record.taskId)) continue;
      const task = facts.get(record.taskId)!;
      if (task.revision < record.taskRiskBasis.taskRevision || detection.basis.calendarRevision < record.taskRiskBasis.calendarRevision
        || detection.basis.capturedAt < record.taskRiskBasis.capturedAt) throw new TaskRiskError('STALE_CONTEXT', 'Task Context 早于已有建议依据，请重新读取后检测');
    }
    function afterWrite(previous: SuggestionSnapshot): void {
      const fresh = validateSuggestionSnapshot(service.getSnapshot());
      if (fresh.generation !== previous.generation || fresh.revision !== previous.revision + 1) {
        throw new SuggestionError('VERSION_CONFLICT', '检测期间主动辅助记录已变化，请重新核对后检测');
      }
      snapshot = fresh;
    }
    // Only invalidate explicitly present, rechecked tasks; absence in a scoped list proves nothing.
    for (const record of snapshot.suggestions) {
      if (!record.taskId || !record.taskRiskBasis || !facts.has(record.taskId) || !['new', 'snoozed'].includes(record.status)) continue;
      const candidate = candidates.get(record.taskId);
      if (candidate && candidate.deadline === record.deadline) continue;
      const previous = snapshot;
      service.updateSuggestionStatus(record.id, { status: 'expired' }, { expectedVersion: { generation: previous.generation, revision: previous.revision } });
      invalidatedIds.push(record.id); afterWrite(previous);
    }
    for (const candidate of detection.suggestions) {
      const gate = evaluateSuggestionPolicy(snapshot, { type: candidate.type, topicKey: candidate.topicKey, episodeKey: candidate.episodeKey }, detection.detectedAt);
      if (!gate.allowed) {
        if (gate.reason === 'duplicate' || gate.reason === 'cooldown') {
          suppressed.push(Object.freeze({ taskId: candidate.taskId, dedupeKey: candidate.dedupeKey, reason: gate.reason })); continue;
        }
        throw new SuggestionError(gate.reason === 'clock_rollback' ? 'CLOCK_ROLLBACK' : 'POLICY_DISABLED', '主动辅助开关或时钟已变化，停止生成建议');
      }
      const previous = snapshot;
      const record = service.createSuggestion(candidate, { expectedVersion: { generation: previous.generation, revision: previous.revision } });
      created.push(record); afterWrite(previous);
    }
    return result('completed');
  } catch (error) {
    return result('error', { code: error instanceof SuggestionError || error instanceof TaskRiskError ? error.code : 'SERVICE_ERROR',
      message: error instanceof Error ? error.message : '建议生成或保存失败，未确认成功' });
  }
}

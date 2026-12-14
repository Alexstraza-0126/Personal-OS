import { SuggestionError } from '../types';
import type { Suggestion } from '../types';
import { validateSuggestionSnapshot } from '../suggestion-validation';
import { detectDailyPlanning } from './daily-planning-detector';
import type { DailyPlanningDetectionResult, DailyPlanningGenerationResult, DailyPlanningSuggestionService } from './types';

/** Explicit one-record generation; persistence and race checks remain in Suggestion Service. */
export function generateDailyPlanningSuggestion(context: unknown, service: DailyPlanningSuggestionService, now: string): DailyPlanningGenerationResult {
  let detection: DailyPlanningDetectionResult | null = null, created: Suggestion | null = null;
  try {
    const snapshot = validateSuggestionSnapshot(service.getSnapshot());
    detection = detectDailyPlanning(context, { snapshot, now });
    if (detection.status !== 'ready') return Object.freeze({ status: detection.status, detection, created: null });
    created = service.createSuggestion(detection.candidate, { expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });
    return Object.freeze({ status: 'created', detection, created });
  } catch (error) {
    return Object.freeze({ status: 'error', detection, created, error: Object.freeze({
      code: error instanceof SuggestionError ? error.code : 'SERVICE_ERROR', message: error instanceof Error ? error.message : '每日邀请保存失败，未确认成功' }) });
  }
}

import type { SuggestionKey, SuggestionSnapshot } from './types';
import { MAX_COOLDOWN_MINUTES } from './suggestion-validation';

/** Only detector-owned cycles have a provable end. Keep opaque legacy keys indefinitely. */
export function closedCycle(key: SuggestionKey, cutoff: string) {
  const cycle = key.episodeKey;
  if (key.type === 'task_risk' && /^task-risk:.+/.test(key.topicKey)) {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cycle)
      && Number.isFinite(Date.parse(cycle)) && new Date(cycle).toISOString() === cycle && cycle <= cutoff;
  }
  if (key.type !== 'daily_planning' || key.topicKey !== 'daily-planning' || !/^\d{4}-\d{2}-\d{2}$/.test(cycle)) return false;
  const midnight = Date.parse(cycle + 'T00:00:00Z');
  return Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(cycle)
    && midnight + 16 * 3600000 <= Date.parse(cutoff);
}

export function archivePreview(snapshot: SuggestionSnapshot, cutoff: string): SuggestionSnapshot {
  if (snapshot.lastMutationAt && cutoff < snapshot.lastMutationAt) return snapshot;
  const suggestions = snapshot.suggestions.filter(item => item.expiresAt > cutoff);
  const live = new Set(suggestions.map(item => item.id));
  const ledger = snapshot.ledger.filter(item => live.has(item.suggestionId)
    || (item.snoozedUntil !== null && item.snoozedUntil > cutoff)
    || Date.parse(item.lastActivityAt) + MAX_COOLDOWN_MINUTES * 60000 > Date.parse(cutoff)
    || !closedCycle(item, cutoff))
    .map(item => live.has(item.suggestionId) || item.deletedAt ? item : { ...item, deletedAt: cutoff });
  return suggestions.length === snapshot.suggestions.length && ledger.length === snapshot.ledger.length
    ? snapshot : { ...snapshot, suggestions, ledger };
}

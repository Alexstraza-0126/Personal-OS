import { selectSuggestions } from './experience-presentation';
import type { SuggestionSnapshot } from '../types';

/** A display budget, not a new detector, permission rule or suggestion lifecycle. */
export function selectHomeSuggestions(snapshot: SuggestionSnapshot, now: string) {
  const pending = selectSuggestions(snapshot, false, now).filter(item => item.type !== 'goal_review');
  return { items: pending.slice(0, 2), total: pending.length };
}

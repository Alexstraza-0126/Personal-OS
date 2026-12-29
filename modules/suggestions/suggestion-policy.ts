import { closedCycle } from './archive';
import type { SuggestionKey, SuggestionPolicy, SuggestionPolicyDecision, SuggestionSnapshot } from './types';
import { suggestionKeyToken, validateSuggestionKey, validateSuggestionPolicy, validateSuggestionSnapshot,
  validateSuggestionTimestamp } from './suggestion-validation';

/** The same topic cooldown applies across episodes and to a snoozed record resuming. */
export function checkTopicCooldown(snapshot: SuggestionSnapshot, target: SuggestionKey, clock: string): SuggestionPolicyDecision {
  const activity = snapshot.ledger.filter(entry => entry.type === target.type && entry.topicKey === target.topicKey)
    .map(entry => entry.lastActivityAt).sort().at(-1);
  if (activity && snapshot.policy.cooldownMinutes > 0) {
    const retry = Date.parse(activity) + snapshot.policy.cooldownMinutes * 60000;
    if (Date.parse(clock) < retry) return Object.freeze({ allowed: false, reason: 'cooldown', retryAt: new Date(retry).toISOString() });
  }
  return Object.freeze({ allowed: true });
}

export function checkScenarioPolicy(value: SuggestionPolicy, key: SuggestionKey): SuggestionPolicyDecision {
  const policy = validateSuggestionPolicy(value), target = validateSuggestionKey(key);
  if (!policy.enabled) return Object.freeze({ allowed: false, reason: 'global_disabled' });
  if (!policy.scenarios[target.type]) return Object.freeze({ allowed: false, reason: 'scenario_disabled' });
  return Object.freeze({ allowed: true });
}

/** Creation eligibility only: no reads, timers, detector, publication or execution. */
export function evaluateSuggestionPolicy(value: SuggestionSnapshot, key: SuggestionKey, now: string): SuggestionPolicyDecision {
  const snapshot = validateSuggestionSnapshot(value), target = validateSuggestionKey(key);
  const enabled = checkScenarioPolicy(snapshot.policy, target);
  if (!enabled.allowed) return enabled;
  const clock = validateSuggestionTimestamp(now);
  if (snapshot.lastMutationAt !== null && clock < snapshot.lastMutationAt) return Object.freeze({ allowed: false, reason: 'clock_rollback' });
  if (closedCycle(target, clock) || snapshot.ledger.some(entry => suggestionKeyToken(entry) === suggestionKeyToken(target))) return Object.freeze({ allowed: false, reason: 'duplicate' });
  return checkTopicCooldown(snapshot, target, clock);
}

import type { SuggestionPolicy, SuggestionPolicyDecision } from '../types';
import { checkScenarioPolicy } from '../suggestion-policy';

export const TASK_RISK_WINDOW_HOURS = 48;
export const TASK_RISK_MAX_CONTEXT_AGE_MINUTES = 15;
export const TASK_RISK_MAX_TASKS = 100;

/** Existing enabled / scenarios.task_risk are the only two switches. */
export function checkTaskRiskPolicy(policy: SuggestionPolicy): SuggestionPolicyDecision {
  return checkScenarioPolicy(policy, { type: 'task_risk', topicKey: 'task-risk', episodeKey: 'check' });
}

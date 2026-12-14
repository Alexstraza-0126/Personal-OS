import { checkScenarioPolicy } from '../suggestion-policy';
import type { SuggestionPolicy, SuggestionPolicyDecision } from '../types';

export const DAILY_PLANNING_MAX_CONTEXT_AGE_MINUTES = 15;
export const DAILY_PLANNING_NEAR_DEADLINE_HOURS = 48;
export const DAILY_PLANNING_MAX_TASKS = 100;
export const DAILY_PLANNING_MAX_EVENTS = 1000;
export function checkDailyPlanningPolicy(policy: SuggestionPolicy): SuggestionPolicyDecision {
  return checkScenarioPolicy(policy, { type: 'daily_planning', topicKey: 'daily-planning', episodeKey: 'check' });
}

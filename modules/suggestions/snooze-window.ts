import type { Suggestion, SuggestionPolicy } from './types';

export function canDeferInvitation(item: Suggestion, policy: SuggestionPolicy, now: string) {
  if (item.type !== 'daily_planning') return true;
  const nextMinute = (Math.floor(Date.parse(now) / 60000) + 1) * 60000;
  const afterCooldown = Date.parse(now) + policy.cooldownMinutes * 60000;
  return Math.max(nextMinute, afterCooldown) < Date.parse(item.expiresAt);
}

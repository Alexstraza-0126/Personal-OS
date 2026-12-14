import type { CharacterLifeEventType } from '../contracts';
import type { CharacterActivity, CharacterMood, CharacterVisualState } from './types';

export type CharacterReactionEventType = Extract<CharacterLifeEventType,
  'user_clicked_character' | 'planning_success' | 'planning_failed' | 'suggestion_found' | 'business_completed'>;
export type CharacterReaction = Readonly<{
  mood: CharacterMood;
  durationMs: number;
  cooldownMs: number;
  priority: number;
}>;

export const CHARACTER_DURATION_POLICY = Object.freeze({
  thinking: null,
  happy: 4000,
  curious: 2000,
  celebrating: 5000,
  speaking: 2200,
  surprised: 1600,
});
export const CHARACTER_TRANSITION_DURATION_MS = 300;
export const CHARACTER_DURATION_TICK_MS = 250;
export const CHARACTER_IDLE_POLICY = Object.freeze({ shortAfterMs: 15000, sleepyAfterMs: 60000 });

/** Initial conservative defaults, independent of any assets or animation duration. */
export const CHARACTER_REACTION_POLICY: Readonly<Record<CharacterReactionEventType, CharacterReaction>> = Object.freeze({
  user_clicked_character: Object.freeze({ mood: 'curious', durationMs: CHARACTER_DURATION_POLICY.curious, cooldownMs: 800, priority: 1 }),
  planning_success: Object.freeze({ mood: 'happy', durationMs: CHARACTER_DURATION_POLICY.happy, cooldownMs: 10000, priority: 2 }),
  planning_failed: Object.freeze({ mood: 'surprised', durationMs: CHARACTER_DURATION_POLICY.surprised, cooldownMs: 10000, priority: 2 }),
  suggestion_found: Object.freeze({ mood: 'curious', durationMs: CHARACTER_DURATION_POLICY.curious, cooldownMs: 60000, priority: 1 }),
  business_completed: Object.freeze({ mood: 'excited', durationMs: CHARACTER_DURATION_POLICY.celebrating, cooldownMs: 0, priority: 2 }),
});
export const CHARACTER_SPEAKING_DURATION_MS = CHARACTER_DURATION_POLICY.speaking;

const visualByMood: Readonly<Record<CharacterMood, CharacterVisualState>> = Object.freeze({
  neutral: 'idle', happy: 'happy', curious: 'curious', shy: 'shy', sleepy: 'sleepy',
  thinking: 'thinking', excited: 'celebrating', surprised: 'surprised',
});

/** Activity wins over mood; mood never controls an AI request or a business action. */
export function resolveCharacterVisualState(
  mood: CharacterMood,
  activity: CharacterActivity,
): CharacterVisualState {
  return activity === 'idle' ? visualByMood[mood] : activity;
}

export function canPresentCharacterReaction(
  reaction: CharacterReaction,
  activity: CharacterActivity,
  currentPriority: number | null,
  lastAcceptedAt: number | undefined,
  now: number,
): boolean {
  return activity === 'idle'
    && (currentPriority === null || reaction.priority >= currentPriority)
    && (lastAcceptedAt === undefined || now - lastAcceptedAt >= reaction.cooldownMs);
}

/** Injected times must be finite and monotonic; rejected inputs never change the controller. */
export function validateCharacterTime(now: number, previous: number | null): void {
  if (!Number.isFinite(now) || now < 0 || (previous !== null && now < previous)) {
    throw new RangeError('Character time must be finite, non-negative and monotonic');
  }
}

import type { CharacterAssetKey } from './asset-registry';
import type { CharacterState, CharacterVisualState } from '../types';
export type CharacterRenderTransition = Readonly<{
  previousState: CharacterState | CharacterVisualState | null;
  currentState: CharacterState | CharacterVisualState;
  fromAssetKey: CharacterAssetKey | null; toAssetKey: CharacterAssetKey;
  durationMs: number; startedAt: number | null; waking: boolean;
}>;
export function resolveCharacterTransition(input: Omit<CharacterRenderTransition, 'durationMs' | 'waking'> & {
  requestedDurationMs?: number; reducedMotion?: boolean; previousWaking?: boolean; previousStartedAt?: number | null;
}): CharacterRenderTransition {
  const requested = input.requestedDurationMs ?? 200;
  const durationMs = input.previousState === null || input.reducedMotion ? 0
    : Math.min(260, Math.max(120, Number.isFinite(requested) ? requested : 200));
  const recentWake = input.previousWaking && input.startedAt !== null && input.previousStartedAt != null
    && input.startedAt >= input.previousStartedAt && input.startedAt - input.previousStartedAt <= 600;
  return Object.freeze({ previousState: input.previousState, currentState: input.currentState,
    fromAssetKey: input.fromAssetKey, toAssetKey: input.toAssetKey, durationMs, startedAt: input.startedAt,
    waking: input.currentState !== 'sleepy' && (input.previousState === 'sleepy' || Boolean(recentWake)),
  });
}

import type { CharacterLifeSnapshot, CharacterMood, CharacterSnapshot, CharacterState, CharacterVisualState } from '../types';
import type { ReducedMotionMode } from '../display-preferences';
import { CHARACTER_ASSETS, resolveCharacterAsset } from './asset-registry';
import type { CharacterAsset, CharacterAssetKey, CharacterAssetRegistry } from './asset-registry';
import { CHARACTER_MOTION_PRESETS, resolveCharacterMotion } from './motion-presets';
import type { CharacterExperienceSnapshot } from '../character-experience';
import type { CharacterConversationPhase } from '../character-conversation';
import type { CharacterMotionPreset, CharacterMotionPresetKey } from './motion-presets';
import { resolveCharacterTransition } from './transition-resolver';
import type { CharacterRenderTransition } from './transition-resolver';
export type CharacterRenderModel = Readonly<{
  mood: CharacterMood; previousMood: CharacterMood | null; state: CharacterState | CharacterVisualState;
  assetKey: CharacterAssetKey; asset: CharacterAsset; motionPreset: CharacterMotionPresetKey; motion: CharacterMotionPreset;
  visualIdentity: string; motionIdentity: string; transition: CharacterRenderTransition; reducedMotion: boolean; motionMode: ReducedMotionMode;
  remainingDuration: number | null; ambientMode: 'off' | 'soft' | 'focused'; ambientAsset: CharacterAsset | null;
  interactionState: CharacterExperienceSnapshot['interactionState']; attentionLevel: 0 | 1;
  timeContext: CharacterExperienceSnapshot['timeContext']; thinkingStage: CharacterExperienceSnapshot['thinkingStage'];
  startupActive: boolean;
  semanticState: CharacterState | CharacterVisualState;
  conversationPhase: CharacterConversationPhase;
  empathyActive: boolean; empathyAssetFallback: boolean;
  interactionSequence: 'none' | 'attention-curious';
}>;
const legacyMood = (state: CharacterState | CharacterVisualState): CharacterMood => {
  if (state === 'idle' || state === 'listening' || state === 'speaking') return 'neutral';
  if (state === 'celebrating') return 'excited';
  if (state === 'reminding') return 'surprised';
  return state;
};
/** Pure presentation interpretation: no dispatch, timers, writes or business imports. */
export function resolveCharacterRenderModel(snapshot: CharacterLifeSnapshot | CharacterSnapshot, options: {
  ambientEnabled?: boolean; reducedMotion?: boolean; reducedMotionMode?: ReducedMotionMode; registry?: CharacterAssetRegistry;
} = {}): CharacterRenderModel {
  const registry = options.registry ?? CHARACTER_ASSETS;
  const reducedMotion = options.reducedMotion === true;
  const motionMode: ReducedMotionMode = options.reducedMotionMode ?? (reducedMotion ? 'reduce' : 'system');
  const semanticState = 'visualState' in snapshot ? snapshot.visualState : snapshot.state;
  const previousState = 'previousVisualState' in snapshot ? snapshot.previousVisualState : snapshot.previousState;
  const experience = 'experience' in snapshot ? snapshot.experience : null;
  const conversation = experience?.conversation;
  const conversationPhase = ['idle', 'listening', 'thinking', 'speaking'].includes(semanticState) ? conversation?.phase ?? 'none' : 'none';
  // A short listening pose never delays the real request or its visible text response.
  const state = conversationPhase === 'listening' ? 'listening' : semanticState;
  const empathyActive = conversation?.empathy === true && (conversationPhase === 'listening' || conversationPhase === 'answering');
  const asset = resolveCharacterAsset(empathyActive ? 'empathy' : state, registry);
  const interactionSequence = state === 'curious' && experience?.clickAcknowledgement ? 'attention-curious' : 'none';
  const interactionState = experience?.interactionState ?? 'none';
  const timeContext = experience?.timeContext ?? 'daytime';
  const thinkingStage = experience?.thinkingStage ?? 'none';
  const startupActive = state === 'idle' && experience?.startupActive === true;
  const attentionLevel = state === 'idle' && interactionState === 'hovered' ? 1 : 0;
  // State priority is settled upstream. Low-priority atmosphere can only decorate idle.
  let motion = resolveCharacterMotion(state);
  if (empathyActive) motion = CHARACTER_MOTION_PRESETS.empathy;
  else if (conversationPhase === 'listening') motion = CHARACTER_MOTION_PRESETS['conversation-listening'];
  else if (conversationPhase === 'answering') motion = CHARACTER_MOTION_PRESETS['conversation-answering'];
  else if (state === 'thinking' && thinkingStage === 'waiting') motion = CHARACTER_MOTION_PRESETS['thinking-waiting'];
  else if (state === 'thinking' && thinkingStage === 'reassuring') motion = CHARACTER_MOTION_PRESETS['thinking-reassuring'];
  else if (startupActive) motion = CHARACTER_MOTION_PRESETS.curious;
  else if (state === 'idle' && timeContext !== 'daytime') motion = CHARACTER_MOTION_PRESETS[`idle-${timeContext}`];
  const startedAt = conversationPhase !== 'none' ? conversation?.changedAt ?? null
    : 'transition' in snapshot ? snapshot.transition?.startedAt ?? null : null;
  const transitionPreviousState = previousState ?? (conversationPhase === 'listening' ? 'idle' : null);
  const transition = resolveCharacterTransition({ previousState: transitionPreviousState, currentState: state,
    fromAssetKey: transitionPreviousState ? resolveCharacterAsset(transitionPreviousState, registry).key : null,
    toAssetKey: asset.key, startedAt, reducedMotion });
  const ambient = registry['blue-glow'];
  const ambientMode = options.ambientEnabled === false || ambient?.kind !== 'ambient' ? 'off'
    : state === 'thinking' ? 'focused' : state === 'idle' || state === 'listening' ? 'soft' : 'off';
  const visualIdentity = `${state}:${asset.key}:${motion.key}:${snapshot.presentationRevision ?? 'base'}:${startedAt ?? 'initial'}`;
  return Object.freeze({ mood: 'mood' in snapshot ? snapshot.mood : legacyMood(state),
    previousMood: 'previousMood' in snapshot ? snapshot.previousMood : previousState ? legacyMood(previousState) : null,
    state, assetKey: asset.key, asset, motionPreset: motion.key, motion, visualIdentity,
    motionIdentity: `${motion.key}:${snapshot.presentationRevision ?? 'sustained'}:${startedAt ?? 'initial'}`,
    transition, reducedMotion, motionMode, remainingDuration: 'remainingDuration' in snapshot ? snapshot.remainingDuration : null,
    ambientMode, ambientAsset: ambientMode === 'off' ? null : ambient ?? null,
    interactionState, attentionLevel, timeContext, thinkingStage, startupActive,
    semanticState, conversationPhase, empathyActive,
    empathyAssetFallback: empathyActive && asset.key !== 'empathy', interactionSequence,
  });
}
export type CharacterPresentationFrame = Readonly<{
  current: CharacterRenderModel; previous: CharacterRenderModel | null; transition: CharacterRenderTransition; revision: number;
}>;
/** Bounded two-layer history remembers the last rendered asset instead of inferring it from mood. */
export function resolveCharacterPresentationFrame(previous: CharacterPresentationFrame | null, model: CharacterRenderModel): CharacterPresentationFrame {
  if (previous?.current.visualIdentity === model.visualIdentity) return previous;
  const from = previous?.current ?? null;
  return Object.freeze({ current: model, previous: from, revision: (previous?.revision ?? 0) + 1,
    transition: resolveCharacterTransition({ previousState: from?.state ?? null, currentState: model.state,
      fromAssetKey: from?.assetKey ?? null, toAssetKey: model.assetKey, startedAt: model.transition.startedAt,
      requestedDurationMs: model.transition.previousState === null ? undefined : model.transition.durationMs,
      reducedMotion: model.reducedMotion,
      previousWaking: previous?.transition.waking, previousStartedAt: previous?.transition.startedAt }),
  });
}

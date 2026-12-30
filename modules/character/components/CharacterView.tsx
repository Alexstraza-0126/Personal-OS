'use client';

import { useSyncExternalStore } from 'react';
import type { CharacterSource } from '../core/source';
import type { CharacterLifeSource } from '../core/character-controller';
import type { CharacterLifeSnapshot, CharacterSnapshot } from '../core/types';
import type { CharacterRendererComponent, CharacterVariant } from './CharacterRenderer';
import { resolveCharacterRenderModel } from '../core/presentation/render-model';
import type { CharacterAssetRegistry } from '../core/presentation/asset-registry';
import {
  DEFAULT_CHARACTER_DISPLAY_PREFERENCES,
  characterDisplayPreferencesStore,
  readSystemReducedMotion,
  resolveReducedMotion,
  subscribeSystemReducedMotion,
  type ReducedMotionMode,
} from '../core/display-preferences';
import { describeCharacterStatus } from '../core/status-caption';

export type CharacterViewProps = Readonly<{
  source: CharacterSource | CharacterLifeSource;
  renderer: CharacterRendererComponent;
  variant: CharacterVariant;
  ambientEnabled?: boolean;
  reducedMotion?: boolean;
  reducedMotionMode?: ReducedMotionMode;
  showStatusCaption?: boolean;
  registry?: CharacterAssetRegistry;
}>;

const serverDefaultPreferences = () => DEFAULT_CHARACTER_DISPLAY_PREFERENCES;
const subscribeSystemMotion = (onStoreChange: () => void) => subscribeSystemReducedMotion(onStoreChange);
const getSystemMotion = () => readSystemReducedMotion();
const serverSystemMotion = () => false;

function useCharacterSnapshot(source: CharacterSource | CharacterLifeSource) {
  return useSyncExternalStore<CharacterSnapshot | CharacterLifeSnapshot>(source.subscribe, source.getSnapshot, source.getSnapshot);
}

export function CharacterView({
  source,
  renderer: Renderer,
  variant,
  ambientEnabled,
  reducedMotion,
  reducedMotionMode,
  showStatusCaption,
  registry,
}: CharacterViewProps) {
  const snapshot = useCharacterSnapshot(source);
  const preferences = useSyncExternalStore(
    characterDisplayPreferencesStore.subscribe,
    characterDisplayPreferencesStore.getSnapshot,
    serverDefaultPreferences,
  );
  const systemReducedMotion = useSyncExternalStore(subscribeSystemMotion, getSystemMotion, serverSystemMotion);
  const effectiveAmbient = ambientEnabled ?? preferences.ambientEnabled;
  const effectiveMotionMode = reducedMotionMode ?? preferences.reducedMotionMode;
  const effectiveReducedMotion = reducedMotion ?? resolveReducedMotion(effectiveMotionMode, systemReducedMotion);
  const effectiveShowCaption = showStatusCaption ?? preferences.showStatusCaption;
  const model = resolveCharacterRenderModel(snapshot, {
    ambientEnabled: effectiveAmbient,
    reducedMotion: effectiveReducedMotion,
    reducedMotionMode: effectiveMotionMode,
    registry,
  });
  const caption = effectiveShowCaption ? describeCharacterStatus(model) : null;
  return <>
    <Renderer snapshot={snapshot} model={model} variant={variant} />
    {caption && <span
      className="character-status-caption"
      aria-live="polite"
      aria-atomic="true"
      data-character-status-state={model.state}
      data-status-tone={caption.tone}
    >
      <span className="character-status-caption__label">{caption.label}</span>
      <span className="character-status-caption__detail">{caption.detail}</span>
    </span>}
  </>;
}

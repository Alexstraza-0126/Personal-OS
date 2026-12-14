'use client';

import { useSyncExternalStore } from 'react';
import type { CharacterSource } from '../core/source';
import type { CharacterLifeSource } from '../core/character-controller';
import type { CharacterLifeSnapshot, CharacterSnapshot } from '../core/types';
import type { CharacterRendererComponent, CharacterVariant } from './CharacterRenderer';
import { resolveCharacterRenderModel } from '../core/presentation/render-model';
import type { CharacterAssetRegistry } from '../core/presentation/asset-registry';

export type CharacterViewProps = Readonly<{
  source: CharacterSource | CharacterLifeSource;
  renderer: CharacterRendererComponent;
  variant: CharacterVariant;
  ambientEnabled?: boolean;
  registry?: CharacterAssetRegistry;
}>;

function useCharacterSnapshot(source: CharacterSource | CharacterLifeSource) {
  return useSyncExternalStore<CharacterSnapshot | CharacterLifeSnapshot>(source.subscribe, source.getSnapshot, source.getSnapshot);
}

export function CharacterView({ source, renderer: Renderer, variant, ambientEnabled = true, registry }: CharacterViewProps) {
  const snapshot = useCharacterSnapshot(source);
  const model = resolveCharacterRenderModel(snapshot, { ambientEnabled, registry });
  return <Renderer snapshot={snapshot} model={model} variant={variant} />;
}

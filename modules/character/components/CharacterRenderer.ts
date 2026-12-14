import type { ComponentType } from 'react';
import type { CharacterLifeSnapshot, CharacterSnapshot } from '../core/types';
import type { CharacterRenderModel } from '../core/presentation/render-model';

export type CharacterVariant = 'chat' | 'mini';

export type CharacterRendererProps = Readonly<{
  snapshot: CharacterSnapshot | CharacterLifeSnapshot;
  model: CharacterRenderModel;
  variant: CharacterVariant;
}>;

export type CharacterRendererComponent = ComponentType<CharacterRendererProps>;

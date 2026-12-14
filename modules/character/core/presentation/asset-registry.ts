/// <reference types="vite/client" />
import mainNeutral from '../../assets/whale-maid/whale-maid-main-neutral.png?url';
import chatNeutral from '../../assets/whale-maid/whale-maid-chat-neutral.png?url';
import thinking from '../../assets/whale-maid/whale-maid-thinking.png?url';
import interaction from '../../assets/whale-maid/whale-maid-main-interaction.png?url';
import glow from '../../assets/whale-maid/透明背景的蓝色云雾光晕.png?url';
import type { CharacterState, CharacterVisualState } from '../types';

export type CharacterAssetKey = 'main-neutral' | 'chat-neutral' | 'thinking' | 'interaction' | 'empathy' | 'blue-glow';
export type CharacterAsset = Readonly<{
  key: CharacterAssetKey; url: string; width: number; height: number; kind: 'portrait' | 'ambient';
}>;
export type CharacterAssetRegistry = Readonly<Partial<Record<CharacterAssetKey, CharacterAsset>>>;
export const CHARACTER_ASSETS: CharacterAssetRegistry = Object.freeze({
  'main-neutral': Object.freeze({ key: 'main-neutral', url: mainNeutral, width: 1086, height: 1448, kind: 'portrait' }),
  'chat-neutral': Object.freeze({ key: 'chat-neutral', url: chatNeutral, width: 992, height: 1586, kind: 'portrait' }),
  thinking: Object.freeze({ key: 'thinking', url: thinking, width: 1086, height: 1448, kind: 'portrait' }),
  interaction: Object.freeze({ key: 'interaction', url: interaction, width: 1086, height: 1448, kind: 'portrait' }),
  'blue-glow': Object.freeze({ key: 'blue-glow', url: glow, width: 1254, height: 1254, kind: 'ambient' }),
});

type AssetState = CharacterState | CharacterVisualState | 'neutral' | 'empathy';
const preferredAsset: Readonly<Record<AssetState, CharacterAssetKey>> = Object.freeze({
  idle: 'main-neutral', neutral: 'chat-neutral', thinking: 'thinking',
  listening: 'interaction', speaking: 'interaction', curious: 'interaction',
  happy: 'interaction', celebrating: 'interaction', sleepy: 'main-neutral',
  shy: 'main-neutral', surprised: 'chat-neutral', reminding: 'chat-neutral',
  // Dedicated empathy artwork is absent. The existing portrait fallback stays explicit.
  empathy: 'empathy',
});

/** Missing dedicated artwork falls back without changing the state or its motion preset. */
export function resolveCharacterAsset(state: AssetState, registry: CharacterAssetRegistry = CHARACTER_ASSETS): CharacterAsset {
  const preferred = registry[preferredAsset[state]];
  if (preferred?.kind === 'portrait') return preferred;
  const neutral = registry['main-neutral'];
  const fallback = neutral?.kind === 'portrait' ? neutral : Object.values(registry).find(asset => asset?.kind === 'portrait');
  if (!fallback || fallback.kind !== 'portrait') throw new Error('Character registry needs a portrait fallback');
  return fallback;
}
export const CHARACTER_PORTRAIT_PRELOADS = Object.freeze(Object.values(CHARACTER_ASSETS).filter(asset => asset?.kind === 'portrait'));

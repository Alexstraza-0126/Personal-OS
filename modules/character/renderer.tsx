'use client';

import { CharacterView } from './components/CharacterView';
import { SpriteCharacterRenderer } from './components/SpriteCharacterRenderer';
import type { CharacterLifeSource } from './contracts';
import type { ReducedMotionMode } from './core/display-preferences';
import type { CharacterAssetRegistry } from './core/presentation/asset-registry';
import './components/character-motion.css';
import './components/character.css';

export { CHARACTER_ASSETS } from './core/presentation/asset-registry';

export function CharacterPortrait({
  source,
  ambientEnabled,
  reducedMotion,
  reducedMotionMode,
  showStatusCaption,
  registry,
}: Readonly<{
  source: CharacterLifeSource;
  ambientEnabled?: boolean;
  reducedMotion?: boolean;
  reducedMotionMode?: ReducedMotionMode;
  showStatusCaption?: boolean;
  registry?: CharacterAssetRegistry;
}>) {
  return <CharacterView
    source={source}
    renderer={SpriteCharacterRenderer}
    variant="chat"
    ambientEnabled={ambientEnabled}
    reducedMotion={reducedMotion}
    reducedMotionMode={reducedMotionMode}
    showStatusCaption={showStatusCaption}
    registry={registry}
  />;
}

export type CharacterPaneProps = Readonly<{
  source: CharacterLifeSource | null;
  ambientEnabled: boolean;
  reducedMotion?: boolean;
  reducedMotionMode?: ReducedMotionMode;
  showStatusCaption?: boolean;
  onEnter: () => void;
  onLeave: () => void;
  onInteract: () => void;
}>;

/** The surrounding button relays interaction intent. The sprite consumes snapshots only. */
export function CharacterPane({
  source,
  ambientEnabled,
  reducedMotion,
  reducedMotionMode,
  showStatusCaption,
  onEnter,
  onLeave,
  onInteract,
}: CharacterPaneProps) {
  return <button type="button" className="ai-character-pane character-interaction" aria-label="和汐刻互动"
    onPointerEnter={onEnter} onPointerLeave={onLeave} onClick={onInteract}>
    {source && <CharacterPortrait
      source={source}
      ambientEnabled={ambientEnabled}
      reducedMotion={reducedMotion}
      reducedMotionMode={reducedMotionMode}
      showStatusCaption={showStatusCaption}
    />}
  </button>;
}

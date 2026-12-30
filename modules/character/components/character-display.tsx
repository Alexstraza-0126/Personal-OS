'use client';

/* oxlint-disable next/no-img-element -- The desktop avatar is a registered local asset. */
import { useCallback, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import avatar from '../assets/whale-maid/whale-maid-avatar-chibi.png?url';
import {
  DEFAULT_CHARACTER_DISPLAY_PREFERENCES,
  characterDisplayPreferencesStore,
  isReducedMotionMode,
  nextReducedMotionMode,
  readSystemReducedMotion,
  resolveReducedMotion,
  subscribeSystemReducedMotion,
  type CharacterDisplayPreferencesStore,
  type ReducedMotionMode,
} from '../core/display-preferences';

const serverDefaultPreferences = () => DEFAULT_CHARACTER_DISPLAY_PREFERENCES;
const subscribeSystemMotion = (onStoreChange: () => void) => subscribeSystemReducedMotion(onStoreChange);
const getSystemMotion = () => readSystemReducedMotion();
const serverSystemMotion = () => false;

const MOTION_MODE_LABELS: Readonly<Record<ReducedMotionMode, string>> = Object.freeze({
  system: '动效：跟随系统',
  reduce: '减弱动效',
  full: '完整动效',
});

export type CharacterDisplayControls = Readonly<{
  ambientEnabled: boolean;
  toggleAmbient: () => void;
  setAmbientEnabled: (enabled: boolean) => void;
  reducedMotionMode: ReducedMotionMode;
  setReducedMotionMode: (mode: ReducedMotionMode) => void;
  cycleReducedMotionMode: () => void;
  reducedMotion: boolean;
  systemReducedMotion: boolean;
  showStatusCaption: boolean;
  toggleStatusCaption: () => void;
  setShowStatusCaption: (show: boolean) => void;
  resetDisplayPreferences: () => void;
}>;

export type CharacterDisplayOptionsProps = Readonly<{
  ambientEnabled: boolean;
  toggleAmbient: () => void;
  reducedMotionMode?: ReducedMotionMode;
  setReducedMotionMode?: (mode: ReducedMotionMode) => void;
  cycleReducedMotionMode?: () => void;
  reducedMotion?: boolean;
  showStatusCaption?: boolean;
  toggleStatusCaption?: () => void;
  children?: ReactNode;
}>;

export function useSystemReducedMotion(): boolean {
  return useSyncExternalStore(subscribeSystemMotion, getSystemMotion, serverSystemMotion);
}

export function useCharacterDisplay(
  store: CharacterDisplayPreferencesStore = characterDisplayPreferencesStore,
): CharacterDisplayControls {
  const getServerSnapshot = store === characterDisplayPreferencesStore ? serverDefaultPreferences : store.getSnapshot;
  const preferences = useSyncExternalStore(store.subscribe, store.getSnapshot, getServerSnapshot);
  const systemReducedMotion = useSystemReducedMotion();
  const reducedMotion = resolveReducedMotion(preferences.reducedMotionMode, systemReducedMotion);

  const toggleAmbient = useCallback(() => {
    store.update(current => ({ ambientEnabled: !current.ambientEnabled }));
  }, [store]);

  const setAmbientEnabled = useCallback((enabled: boolean) => {
    store.update({ ambientEnabled: Boolean(enabled) });
  }, [store]);

  const setReducedMotionMode = useCallback((mode: ReducedMotionMode) => {
    if (isReducedMotionMode(mode)) store.update({ reducedMotionMode: mode });
  }, [store]);

  const cycleReducedMotionMode = useCallback(() => {
    store.update(current => ({ reducedMotionMode: nextReducedMotionMode(current.reducedMotionMode) }));
  }, [store]);

  const toggleStatusCaption = useCallback(() => {
    store.update(current => ({ showStatusCaption: !current.showStatusCaption }));
  }, [store]);

  const setShowStatusCaption = useCallback((show: boolean) => {
    store.update({ showStatusCaption: Boolean(show) });
  }, [store]);

  const resetDisplayPreferences = useCallback(() => {
    store.reset();
  }, [store]);

  return {
    ambientEnabled: preferences.ambientEnabled,
    toggleAmbient,
    setAmbientEnabled,
    reducedMotionMode: preferences.reducedMotionMode,
    setReducedMotionMode,
    cycleReducedMotionMode,
    reducedMotion,
    systemReducedMotion,
    showStatusCaption: preferences.showStatusCaption,
    toggleStatusCaption,
    setShowStatusCaption,
    resetDisplayPreferences,
  };
}

export function CharacterDisplayOptions({
  ambientEnabled,
  toggleAmbient,
  reducedMotionMode,
  setReducedMotionMode,
  cycleReducedMotionMode,
  reducedMotion,
  showStatusCaption,
  toggleStatusCaption,
  children,
}: CharacterDisplayOptionsProps) {
  return <div className="character-view-options">
    <Button variant="outline" aria-label="角色环境光" aria-pressed={ambientEnabled} onClick={toggleAmbient}>环境光</Button>
    {reducedMotionMode !== undefined && setReducedMotionMode ? (
      <select
        className="character-motion-select"
        aria-label="角色动效模式"
        value={reducedMotionMode}
        data-reduced-motion={reducedMotion ? 'true' : 'false'}
        onChange={event => {
          const next = event.target.value;
          if (isReducedMotionMode(next)) setReducedMotionMode(next);
        }}
      >
        <option value="system">{MOTION_MODE_LABELS.system}</option>
        <option value="reduce">{MOTION_MODE_LABELS.reduce}</option>
        <option value="full">{MOTION_MODE_LABELS.full}</option>
      </select>
    ) : reducedMotionMode !== undefined && cycleReducedMotionMode ? (
      <Button
        variant="outline"
        aria-label="角色动效模式"
        aria-pressed={Boolean(reducedMotion)}
        onClick={cycleReducedMotionMode}
      >
        {MOTION_MODE_LABELS[reducedMotionMode]}
      </Button>
    ) : null}
    {showStatusCaption !== undefined && toggleStatusCaption && (
      <Button variant="outline" aria-label="角色陪伴状态提示" aria-pressed={showStatusCaption} onClick={toggleStatusCaption}>状态提示</Button>
    )}
    {children}
  </div>;
}

export function CharacterAvatar() {
  return <img className="ai-message-avatar" src={avatar} width={32} height={32} alt="" draggable={false} />;
}

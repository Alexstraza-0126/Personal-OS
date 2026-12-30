export { CHARACTER_LIFE_EVENT_TYPES, CHARACTER_VISUAL_STATES } from './contracts';
export type { CharacterClock, CharacterLifeEvent, CharacterLifeEventType, CharacterLifeSnapshot, CharacterLifeSource, CharacterSession, CharacterVisualState } from './contracts';
export type { CharacterExperienceEventType } from './core/character-experience';
export { bindCharacterActivity, bindCharacterTimeContext, createCharacterSession, emitCharacterEvent } from './core/session';
export {
  CHARACTER_DISPLAY_STORAGE_KEY,
  DEFAULT_CHARACTER_DISPLAY_PREFERENCES,
  REDUCED_MOTION_MEDIA_QUERY,
  REDUCED_MOTION_MODES,
  bindCharacterDisplayStorageSync,
  characterDisplayPreferencesStore,
  createCharacterDisplayPreferencesStore,
  isReducedMotionMode,
  nextReducedMotionMode,
  parseCharacterDisplayPreferences,
  readCharacterDisplayPreferences,
  readSystemReducedMotion,
  resolveReducedMotion,
  sanitizeCharacterDisplayPreferences,
  subscribeSystemReducedMotion,
  writeCharacterDisplayPreferences,
} from './core/display-preferences';
export type {
  CharacterDisplayEventTarget,
  CharacterDisplayPreferences,
  CharacterDisplayPreferencesStore,
  CharacterDisplayStorage,
  CharacterDisplayStorageEvent,
  CharacterDisplayWriteResult,
  ReducedMotionMediaQueryList,
  ReducedMotionMode,
  ReducedMotionWindow,
} from './core/display-preferences';
export { describeCharacterStatus } from './core/status-caption';
export type { CharacterStatusCaption, CharacterStatusModelInput, CharacterStatusTone } from './core/status-caption';

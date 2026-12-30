import './components/character-motion.css';
import './components/character.css';

export {
  CharacterAvatar,
  CharacterDisplayOptions,
  useCharacterDisplay,
  useSystemReducedMotion,
} from './components/character-display';
export type {
  CharacterDisplayControls,
  CharacterDisplayOptionsProps,
} from './components/character-display';
export {
  CHARACTER_DISPLAY_STORAGE_KEY,
  DEFAULT_CHARACTER_DISPLAY_PREFERENCES,
  REDUCED_MOTION_MODES,
  resolveReducedMotion,
} from './core/display-preferences';
export type {
  CharacterDisplayPreferences,
  ReducedMotionMode,
} from './core/display-preferences';

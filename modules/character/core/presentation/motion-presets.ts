import type { CharacterState, CharacterVisualState } from '../types';
export type CharacterMotionPresetKey = 'idle' | 'idle-morning' | 'idle-evening' | 'thinking-waiting' | 'thinking-reassuring'
  | 'conversation-listening' | 'conversation-answering' | 'empathy'
  | 'listening' | 'thinking' | 'speaking' | 'curious' | 'happy' | 'celebrating' | 'sleepy' | 'shy' | 'surprised';
export type CharacterMotionPreset = Readonly<{
  key: CharacterMotionPresetKey; cssClass: string; durationMs: number;
  loop: boolean; liftPx: number; leanDeg: number; peakScale: number;
}>;
const preset = (key: CharacterMotionPresetKey, durationMs: number, loop: boolean, liftPx: number, leanDeg: number, peakScale: number): CharacterMotionPreset =>
  Object.freeze({ key, cssClass: `character-motion--${key}`, durationMs, loop, liftPx, leanDeg, peakScale });
export const CHARACTER_MOTION_PRESETS: Readonly<Record<CharacterMotionPresetKey, CharacterMotionPreset>> = Object.freeze({
  idle: preset('idle', 6800, true, -1.8, .12, 1.002),
  'idle-morning': preset('idle-morning', 6200, true, -2, .12, 1.003),
  'idle-evening': preset('idle-evening', 8800, true, .8, .06, .999),
  'thinking-waiting': preset('thinking-waiting', 6200, true, -3.2, -.28, 1.003),
  'thinking-reassuring': preset('thinking-reassuring', 7600, true, -1.6, -.12, 1.002),
  'conversation-listening': preset('conversation-listening', 7200, true, -.9, -.16, 1.003),
  'conversation-answering': preset('conversation-answering', 4400, true, -1.2, .08, 1.002),
  empathy: preset('empathy', 8200, true, -.7, -.08, 1.001),
  listening: preset('listening', 7200, true, -1.2, .08, 1.002),
  thinking: preset('thinking', 5600, true, -2.8, -.28, 1.003),
  speaking: preset('speaking', 4000, true, -1.2, .1, 1.003),
  curious: preset('curious', 700, false, -2.2, -.22, 1.006),
  happy: preset('happy', 1000, false, -2.6, .12, 1.005),
  celebrating: preset('celebrating', 1250, false, -3.6, .2, 1.008),
  sleepy: preset('sleepy', 9800, true, 1.8, .06, .999),
  shy: preset('shy', 7600, true, -.6, -.1, 1.001),
  surprised: preset('surprised', 800, false, -1.4, .15, 1.003),
});
export function resolveCharacterMotion(state: CharacterState | CharacterVisualState): CharacterMotionPreset {
  return CHARACTER_MOTION_PRESETS[state === 'reminding' ? 'surprised' : state];
}

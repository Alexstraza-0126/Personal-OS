/** The states a character renderer may present. */
export const CHARACTER_STATES = [
  'idle',
  'listening',
  'thinking',
  'speaking',
  'happy',
  'reminding',
  'celebrating',
  'sleepy',
] as const;

export type CharacterState = (typeof CHARACTER_STATES)[number];

/** Application events describe what happened, without naming an animation. */
export type CharacterEvent =
  | { readonly type: 'USER_INTERACTION_STARTED' }
  | { readonly type: 'USER_INTERACTION_ENDED' }
  | { readonly type: 'AI_REQUEST_STARTED' }
  | { readonly type: 'AI_RESPONSE_READY' }
  | { readonly type: 'AI_RESPONSE_FINISHED' }
  | { readonly type: 'AI_REQUEST_FAILED' }
  | { readonly type: 'POSITIVE_FEEDBACK_RECEIVED' }
  | { readonly type: 'TASK_COMPLETED' }
  | { readonly type: 'SCHEDULE_COMPLETED' }
  | { readonly type: 'AI_SCHEDULE_SAVED' }
  | { readonly type: 'REMINDER_TRIGGERED' }
  | { readonly type: 'USER_ACTIVITY_RESUMED' }
  | { readonly type: 'SLEEP_ENTERED' }
  | { readonly type: 'IDLE_RESTORED' }
  /** An application event resolves the current moment, independent of any renderer animation. */
  | { readonly type: 'MOMENT_RESOLVED' };

/** A renderer-neutral, immutable value for one controller revision. */
export type CharacterSnapshot = Readonly<{
  state: CharacterState;
  previousState: CharacterState | null;
  revision: number;
  /** Outbound replay marker for the current short presentation; renderers never send it back. */
  presentationRevision: number | null;
}>;

/** C+.1 is opt-in; the existing CharacterState/Event/Snapshot contracts stay unchanged. */
export const CHARACTER_MOODS = [
  'neutral', 'happy', 'curious', 'shy', 'sleepy', 'thinking', 'excited', 'surprised',
] as const;
export type CharacterMood = (typeof CHARACTER_MOODS)[number];

export const CHARACTER_VISUAL_STATES = [
  'idle', 'listening', 'happy', 'thinking', 'speaking', 'curious', 'shy', 'sleepy', 'surprised', 'celebrating',
] as const;
export type CharacterVisualState = (typeof CHARACTER_VISUAL_STATES)[number];
export type CharacterActivity = 'idle' | 'listening' | 'thinking' | 'speaking';
export type CharacterTransition = Readonly<{
  previousState: CharacterVisualState;
  currentState: CharacterVisualState;
  /** Monotonic application-clock timestamp; unrelated to wall-clock dates. */
  startedAt: number;
  durationMs: number;
}>;
export type CharacterLifeSnapshot = Readonly<{
  experience: import('./character-experience').CharacterExperienceSnapshot;
  mood: CharacterMood;
  previousMood: CharacterMood | null;
  transition: CharacterTransition | null;
  /** Current timed presentation in milliseconds; null means no fixed state duration. */
  remainingDuration: number | null;
  activity: CharacterActivity;
  visualState: CharacterVisualState;
  previousVisualState: CharacterVisualState | null;
  revision: number;
  presentationRevision: number | null;
  /** Absolute timestamp for the application-owned scheduler; null means no timed recovery. */
  nextUpdateAt: number | null;
}>;

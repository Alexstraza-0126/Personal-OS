import type { CharacterExperienceEventType } from './core/character-experience';
import type { CharacterLifeSnapshot } from './core/types';

export const CHARACTER_LIFE_EVENT_TYPES = [
  'user_clicked_character',
  'ai_thinking_start',
  'ai_response_start',
  'ai_response_end',
  'ai_request_failed',
  'planning_success',
  'planning_failed',
  'suggestion_found',
  'idle_timeout',
  'user_activity_resumed',
  'user_interaction_started',
  'user_interaction_ended',
  'business_completed',
  'user_hover_character', 'user_leave_character', 'system_ready',
  'morning_period', 'daytime_period', 'evening_period',
  'user_message_received', 'character_listening', 'character_processing', 'character_answering',
] as const;

/** Only semantic signals: no messages, proposals, tasks, provider or persistence objects. */
export type CharacterLifeEvent =
  | Readonly<{ type: 'user_message_received'; requestId: string; empathy: boolean }>
  | Readonly<{ type: 'character_listening' | 'character_processing' | 'character_answering'; requestId: string }>
  | Readonly<{ type: CharacterExperienceEventType }>
  | Readonly<{ type: 'user_clicked_character' }>
  | Readonly<{ type: 'ai_thinking_start'; requestId: string }>
  | Readonly<{ type: 'ai_response_start'; requestId: string }>
  | Readonly<{ type: 'ai_response_end'; requestId: string }>
  | Readonly<{ type: 'ai_request_failed'; requestId: string }>
  /** Prepared planning result; it grants no permission to apply the proposal. */
  | Readonly<{ type: 'planning_success'; requestId?: string }>
  | Readonly<{ type: 'planning_failed'; requestId?: string }>
  | Readonly<{ type: 'suggestion_found' }>
  | Readonly<{ type: 'idle_timeout' }>
  | Readonly<{ type: 'user_activity_resumed' }>
  | Readonly<{ type: 'user_interaction_started' }>
  | Readonly<{ type: 'user_interaction_ended' }>
  /** Actual completion/save success, distinct from preparing a plan. */
  | Readonly<{ type: 'business_completed' }>;

export type CharacterLifeEventType = CharacterLifeEvent['type'];

export type CharacterClock = Readonly<{
  now: () => number;
  schedule: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancel: (handle: ReturnType<typeof setTimeout>) => void;
}>;

export type CharacterSession = Readonly<{
  source: CharacterLifeSource;
  emit: (event: CharacterLifeEvent) => ReturnType<CharacterLifeSource['getSnapshot']> | null;
  dispose: () => void;
}>;

export interface CharacterLifeSource {
  getSnapshot(): CharacterLifeSnapshot;
  subscribe(listener: (snapshot: CharacterLifeSnapshot) => void): () => void;
}
export type { CharacterLifeSnapshot, CharacterVisualState } from './core/types';
export { CHARACTER_VISUAL_STATES } from './core/types';

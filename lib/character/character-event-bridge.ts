import type { CharacterLifeEvent, CharacterExperienceEventType } from '../../modules/character';
import type { CharacterBusinessEvent } from './reactions';

import { hasCharacterEmpathyCue } from '../../application/composition/character-conversation-cue';

/** Application facts only; no domain objects, persistence methods or mood assignments. */
export type PersonalOsCharacterEvent = CharacterBusinessEvent
  | Readonly<{ type: 'user_message_received'; requestId: string; text: string }>
  | Readonly<{ type: 'character_listening' | 'character_processing' | 'character_answering'; requestId: string }>
  | Readonly<{ type: CharacterExperienceEventType }>
  | Readonly<{ type: 'thinking_start' | 'response_start' | 'response_end' | 'request_failed'; requestId: string }>
  | Readonly<{ type: 'planning_success' | 'planning_failed'; requestId?: string }>
  | Readonly<{ type: 'suggestion_found' | 'user_clicked_character' | 'input_started' | 'input_ended' | 'idle_timeout' | 'user_activity_resumed' }>;

/** The only business-to-character translation; it never performs a business action. */
export function bridgeCharacterEvent(event: PersonalOsCharacterEvent): CharacterLifeEvent {
  switch (event.type) {
    case 'user_message_received': return { type: event.type, requestId: event.requestId, empathy: hasCharacterEmpathyCue(event.text) };
    case 'character_listening':
    case 'character_processing':
    case 'character_answering': return { type: event.type, requestId: event.requestId };
    case 'user_hover_character':
    case 'user_leave_character':
    case 'system_ready':
    case 'morning_period':
    case 'daytime_period':
    case 'evening_period': return { type: event.type };
    case 'thinking_start': return { type: 'ai_thinking_start', requestId: event.requestId };
    case 'response_start': return { type: 'ai_response_start', requestId: event.requestId };
    case 'response_end': return { type: 'ai_response_end', requestId: event.requestId };
    case 'request_failed': return { type: 'ai_request_failed', requestId: event.requestId };
    case 'planning_success': return { type: 'planning_success', requestId: event.requestId };
    case 'planning_failed': return { type: 'planning_failed', requestId: event.requestId };
    case 'suggestion_found': return { type: 'suggestion_found' };
    case 'user_clicked_character': return { type: 'user_clicked_character' };
    case 'input_started': return { type: 'user_interaction_started' };
    case 'input_ended': return { type: 'user_interaction_ended' };
    case 'idle_timeout': return { type: 'idle_timeout' };
    case 'user_activity_resumed': return { type: 'user_activity_resumed' };
    case 'TaskCompleted':
    case 'ScheduleCompleted':
    case 'AiScheduleSaved': return { type: 'business_completed' };
    default: {
      const unexpected: never = event;
      throw new TypeError(`Unknown Personal OS character event: ${String(unexpected)}`);
    }
  }
}

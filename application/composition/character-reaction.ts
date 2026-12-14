import { emitCharacterEvent, type CharacterLifeEvent, type CharacterSession } from '../../modules/character';
import { hasCharacterEmpathyCue } from './character-conversation-cue';

/** The host reports acknowledged facts. The character port receives no business objects. */
export function createCharacterReaction(current: () => CharacterSession | null, nextId = () => crypto.randomUUID()) {
  const send = (event: CharacterLifeEvent) => emitCharacterEvent(current(), event);
  const capture = () => {
    const session = current();
    return (event: CharacterLifeEvent) => {
      if (session === current()) emitCharacterEvent(session, event);
    };
  };
  return {
    startRequest(text: string) {
      const dispatch = capture();
      const requestId = nextId();
      dispatch({ type: 'user_message_received', requestId, empathy: hasCharacterEmpathyCue(text) });
      dispatch({ type: 'ai_thinking_start', requestId });
      return {
        answer: () => dispatch({ type: 'ai_response_start', requestId }),
        failed: () => dispatch({ type: 'ai_request_failed', requestId }),
        planPrepared: () => dispatch({ type: 'planning_success', requestId }),
        planFailed: () => dispatch({ type: 'planning_failed', requestId }),
      };
    },
    captureScheduleSave() {
      const dispatch = capture();
      return {
        committed: () => dispatch({ type: 'business_completed' }),
        failed: () => dispatch({ type: 'planning_failed' }),
      };
    },
    taskCommitted: () => send({ type: 'business_completed' }),
    scheduleCompleted: () => send({ type: 'business_completed' }),
    suggestionFound: () => send({ type: 'suggestion_found' }),
    inputStarted: () => send({ type: 'user_interaction_started' }),
    inputEnded: () => send({ type: 'user_interaction_ended' }),
    hover: () => send({ type: 'user_hover_character' }),
    leave: () => send({ type: 'user_leave_character' }),
    interact: () => send({ type: 'user_clicked_character' }),
  };
}

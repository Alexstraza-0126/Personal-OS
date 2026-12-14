import {
  bindCharacterActivity as bindActivity,
  bindCharacterTimeContext as bindTime,
  createCharacterSession,
  type CharacterClock,
  type CharacterLifeEvent,
  type CharacterSession,
} from '../../modules/character';
import { bridgeCharacterEvent, type PersonalOsCharacterEvent } from './character-event-bridge';

export { CHARACTER_LIFE_EVENT_TYPES } from '../../modules/character';
export type { CharacterLifeEvent, CharacterLifeEventType } from '../../modules/character';

const activeSessions = new WeakMap<CharacterEventChannel, CharacterSession>();
type CharacterEventChannel = Readonly<{
  source: CharacterSession['source'];
  emit: (event: PersonalOsCharacterEvent) => ReturnType<CharacterSession['emit']>;
  dispose: () => void;
}>;
export type { CharacterEventChannel };

/** Compatibility adapter. New callers use the semantic Character session. */
export function createCharacterEventChannel(clock?: CharacterClock): CharacterEventChannel {
  const session = createCharacterSession(clock);
  const channel = Object.freeze({
    source: session.source,
    emit: (event: PersonalOsCharacterEvent) => activeSessions.has(channel) ? session.emit(bridgeCharacterEvent(event)) : null,
    dispose: () => { activeSessions.delete(channel); session.dispose(); },
  });
  activeSessions.set(channel, session);
  return channel;
}

export function emitCharacterEvent(channel: CharacterEventChannel | null, event: PersonalOsCharacterEvent): void {
  try { channel?.emit(event); }
  catch { console.warn('Character feedback is temporarily unavailable'); }
}

export function bindCharacterActivity(channel: CharacterEventChannel, target: Window) {
  return bindActivity(observerPort(channel), target);
}

export function bindCharacterTimeContext(channel: CharacterEventChannel, target: Window, clock?: Parameters<typeof bindTime>[2]) {
  return bindTime(observerPort(channel), target, clock);
}

function observerPort(channel: CharacterEventChannel) {
  return activeSessions.get(channel) ?? {
    emit(event: CharacterLifeEvent) {
      switch (event.type) {
        case 'user_activity_resumed':
        case 'morning_period':
        case 'daytime_period':
        case 'evening_period': return channel.emit({ type: event.type });
        default: return null;
      }
    },
  };
}

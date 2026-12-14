import type { CharacterController } from './controller';
import type { CharacterEvent, CharacterSnapshot } from './types';

/** Confirmed business facts, without task, calendar, or persistence objects. */
export type CharacterBusinessEvent =
  | { readonly type: 'TaskCompleted' }
  | { readonly type: 'ScheduleCompleted' }
  | { readonly type: 'AiScheduleSaved' };

const characterEventByBusinessType = {
  TaskCompleted: { type: 'TASK_COMPLETED' },
  ScheduleCompleted: { type: 'SCHEDULE_COMPLETED' },
  AiScheduleSaved: { type: 'AI_SCHEDULE_SAVED' },
} as const satisfies Record<CharacterBusinessEvent['type'], CharacterEvent>;

/** Translate facts into existing controller events; presentation timing stays with the caller. */
export function reactToBusinessEvent(
  controller: Pick<CharacterController, 'dispatch'>,
  event: CharacterBusinessEvent,
): CharacterSnapshot {
  return controller.dispatch(characterEventByBusinessType[event.type]);
}

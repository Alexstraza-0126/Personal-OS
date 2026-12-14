import type { CharacterClock, CharacterLifeEvent, CharacterSession } from '../contracts';
import { resolveCharacterTimePeriod, type CharacterTimeContext } from './character-experience';
import { CharacterLifeController, createCharacterLifeSource } from './character-controller';
import type { CharacterLifeSnapshot } from './types';
import { CHARACTER_DURATION_TICK_MS } from './character-policy';

/** Application-owned lifecycle. All production dispatches enter through this module. */
export function createCharacterSession(clock: CharacterClock = {
  now: () => performance.now(),
  schedule: (callback, delay) => setTimeout(callback, delay),
  cancel: (handle) => clearTimeout(handle),
}): CharacterSession {
  const controller = new CharacterLifeController(clock.now());
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let disposed = false;
  let requestId: string | null = null;
  const clear = () => {
    generation++;
    if (timer !== null) clock.cancel(timer);
    timer = null;
  };
  const scheduleRecovery = (snapshot: CharacterLifeSnapshot) => {
    clear();
    if (disposed || snapshot.nextUpdateAt === null) return;
    const ticket = generation;
    // Experience boundaries (e.g. listening) may precede the semantic reply deadline.
    const presentationDeadline = snapshot.remainingDuration === null ? null : clock.now() + snapshot.remainingDuration;
    timer = clock.schedule(() => {
      if (disposed || ticket !== generation) return;
      timer = null;
      const previous = controller.getSnapshot();
      const now = clock.now();
      const next = previous.activity === 'speaking' && requestId !== null
        && presentationDeadline !== null && now >= presentationDeadline
        ? controller.dispatch({ type: 'ai_response_end', requestId }, now)
        : previous.visualState === 'idle' && !previous.experience.startupActive
          && previous.remainingDuration === null && previous.nextUpdateAt !== null && now >= previous.nextUpdateAt
          ? controller.dispatch({ type: 'idle_timeout' }, now)
          : controller.advance(now);
      // Early callbacks must re-arm; changed snapshots already re-arm via subscribe.
      if (previous === next) scheduleRecovery(next);
    }, Math.max(0, Math.min(snapshot.nextUpdateAt - clock.now(), snapshot.remainingDuration === null ? Infinity : CHARACTER_DURATION_TICK_MS)));
  };
  const unsubscribe = controller.subscribe(scheduleRecovery);
  scheduleRecovery(controller.getSnapshot());
  return Object.freeze({
    source: createCharacterLifeSource(controller),
    emit: (event: CharacterLifeEvent) => {
      if (disposed) return null;
      const now = clock.now();
      let snapshot = controller.dispatch(event, now);
      if (event.type === 'ai_thinking_start') requestId = event.requestId;
      // Existing semantic lifecycle remains authoritative; these signals only decorate it.
      const companionType = event.type === 'user_message_received' ? 'character_listening'
        : event.type === 'ai_thinking_start' ? 'character_processing'
          : event.type === 'ai_response_start' ? 'character_answering' : null;
      if (companionType && 'requestId' in event && event.requestId) {
        snapshot = controller.dispatch({ type: companionType, requestId: event.requestId }, now);
      }
      return snapshot;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      clear();
      unsubscribe();
      controller.dispose();
    },
  });
}

/** Null/unmounted owners are harmless; callers never access the controller or mood. */
export function emitCharacterEvent(channel: Pick<CharacterSession, 'emit'> | null, event: CharacterLifeEvent): void {
  try { channel?.emit(event); }
  catch { console.warn('Character feedback is temporarily unavailable'); }
}

/** UI-only activity observer; no business state, provider or persistence access. */
export function bindCharacterActivity(channel: Pick<CharacterSession, 'emit'>, target: Window): () => void {
  let lastMovementAt = -Infinity;
  const resume = () => emitCharacterEvent(channel, { type: 'user_activity_resumed' });
  const move = () => {
    const now = target.performance.now();
    if (now - lastMovementAt < 1000) return;
    lastMovementAt = now;
    resume();
  };
  const visible = () => { if (target.document.visibilityState === 'visible') resume(); };
  target.addEventListener('pointerdown', resume, { passive: true });
  target.addEventListener('keydown', resume);
  target.addEventListener('pointermove', move, { passive: true });
  target.addEventListener('focus', resume);
  target.document.addEventListener('visibilitychange', visible);
  return () => {
    target.removeEventListener('pointerdown', resume);
    target.removeEventListener('keydown', resume);
    target.removeEventListener('pointermove', move);
    target.removeEventListener('focus', resume);
    target.document.removeEventListener('visibilitychange', visible);
  };
}

/** Low-priority wall-time facts, refreshed at boundaries and after focus/resume. */
export function bindCharacterTimeContext(channel: Pick<CharacterSession, 'emit'>, target: Window, clock: Readonly<{
  now: () => Date;
  schedule: CharacterClock['schedule']; cancel: CharacterClock['cancel'];
}> = { now: () => new Date(), schedule: (callback, delay) => setTimeout(callback, delay),
  // Browser timer APIs require a global/Window receiver, never the clock object.
  cancel: handle => clearTimeout(handle) }): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let context: CharacterTimeContext | null = null;
  let generation = 0;
  let disposed = false;
  const clear = () => { generation++; if (timer !== null) clock.cancel(timer); timer = null; };
  const sync = () => {
    if (disposed) return;
    clear();
    const period = resolveCharacterTimePeriod(clock.now());
    if (context !== period.context) {
      context = period.context;
      emitCharacterEvent(channel, { type: `${period.context}_period` });
    }
    const ticket = generation;
    timer = clock.schedule(() => { if (!disposed && ticket === generation) sync(); }, period.nextInMs);
  };
  const visible = () => { if (target.document.visibilityState === 'visible') sync(); };
  target.addEventListener('focus', sync);
  target.document.addEventListener('visibilitychange', visible);
  sync();
  return () => {
    disposed = true;
    clear();
    target.removeEventListener('focus', sync);
    target.document.removeEventListener('visibilitychange', visible);
  };
}


import type { CharacterController } from './controller';
import type { CharacterSnapshot } from './types';

/** Entry history only; the controller owns and restores the live base state. */
export type CharacterMoment = Readonly<{
  previousSnapshot: CharacterSnapshot;
  presentationRevision: number;
}>;

/** Owns one presentation timer, without owning character state or choosing reactions. */
export function createCharacterMomentLifecycle(
  controller: Pick<CharacterController, 'getSnapshot' | 'dispatch'>,
) {
  let active: CharacterMoment | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const resolveMoment = (moment: CharacterMoment | null = active): boolean => {
    if (disposed || moment === null || active !== moment) return false;
    active = null;
    clearTimer();
    // AI/base-state events change revision but preserve the active presentation marker.
    if (controller.getSnapshot().presentationRevision !== moment.presentationRevision) return false;
    controller.dispatch({ type: 'MOMENT_RESOLVED' });
    return true;
  };

  /** Enter through an existing reaction/event; return null when the controller drops it. */
  const startMoment = (enter: () => CharacterSnapshot, durationMs: number): CharacterMoment | null => {
    if (disposed) throw new Error('Character moment lifecycle has been disposed');
    if (!Number.isFinite(durationMs) || durationMs < 0) throw new RangeError('Moment duration must be finite and non-negative');
    const previousSnapshot = controller.getSnapshot();
    const snapshot = enter();
    // A dropped lower-priority reaction must leave the current moment and its timer intact.
    if (snapshot.presentationRevision === null || snapshot.presentationRevision === previousSnapshot.presentationRevision) return null;
    if (disposed || controller.getSnapshot().presentationRevision !== snapshot.presentationRevision) return null;
    clearTimer();
    const moment: CharacterMoment = Object.freeze({ previousSnapshot, presentationRevision: snapshot.presentationRevision });
    active = moment;
    timer = setTimeout(() => { resolveMoment(moment); }, durationMs);
    return moment;
  };

  // Cancel also releases the controller's transient; stopping only its timer would leave it stuck.
  const cancelMoment = (moment: CharacterMoment | null = active): boolean => resolveMoment(moment);

  /** Release timers before disposing the separately owned controller. */
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    active = null;
    clearTimer();
  };

  return Object.freeze({ startMoment, resolveMoment, cancelMoment, dispose });
}

export type CharacterMomentLifecycle = ReturnType<typeof createCharacterMomentLifecycle>;

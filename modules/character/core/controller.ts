import type { CharacterEvent, CharacterSnapshot, CharacterState } from './types';

type TransientState = Extract<CharacterState, 'happy' | 'celebrating' | 'reminding'>;
type AiPhase = 'none' | 'thinking' | 'speaking';
type Listener = (snapshot: CharacterSnapshot) => void;

const transientPriority: Record<TransientState, number> = {
  happy: 1,
  celebrating: 2,
  reminding: 3,
};

/** Owns semantic character state; it has no renderer, clock, platform, or app dependencies. */
export class CharacterController {
  private readonly listeners = new Set<Listener>();
  private snapshot: CharacterSnapshot = Object.freeze({
    state: 'idle',
    previousState: null,
    revision: 0,
    presentationRevision: null,
  });
  private interacting = false;
  private aiPhase: AiPhase = 'none';
  private sleeping = false;
  private transient: TransientState | null = null;
  private transientRevision: number | null = null;
  private disposed = false;

  getSnapshot(): CharacterSnapshot {
    return this.snapshot;
  }

  /** Listeners receive later dispatches synchronously; subscribing does not emit. */
  subscribe(listener: Listener): () => void {
    this.assertActive();
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Every accepted event creates a new revision, even if its visible state is unchanged. */
  dispatch(event: CharacterEvent): CharacterSnapshot {
    this.assertActive();
    const revision = this.snapshot.revision + 1;

    switch (event.type) {
      case 'USER_INTERACTION_STARTED':
        this.interacting = true;
        this.sleeping = false;
        break;
      case 'USER_INTERACTION_ENDED':
        this.interacting = false;
        break;
      case 'AI_REQUEST_STARTED':
        this.aiPhase = 'thinking';
        this.sleeping = false;
        break;
      case 'AI_RESPONSE_READY':
        this.aiPhase = 'speaking';
        break;
      case 'AI_RESPONSE_FINISHED':
        if (this.aiPhase === 'speaking') this.aiPhase = 'none';
        break;
      case 'AI_REQUEST_FAILED':
        this.aiPhase = 'none';
        break;
      case 'POSITIVE_FEEDBACK_RECEIVED':
        this.showTransient('happy', revision);
        break;
      case 'TASK_COMPLETED':
      case 'SCHEDULE_COMPLETED':
      case 'AI_SCHEDULE_SAVED':
        this.showTransient('celebrating', revision);
        break;
      case 'REMINDER_TRIGGERED':
        this.showTransient('reminding', revision);
        break;
      case 'USER_ACTIVITY_RESUMED':
        this.sleeping = false;
        break;
      case 'SLEEP_ENTERED':
        this.sleeping = true;
        break;
      case 'IDLE_RESTORED':
        // A broad idle request cannot interrupt an active AI phase or moment.
        if (this.aiPhase === 'none' && !this.transient) {
          this.interacting = false;
          this.sleeping = false;
        }
        break;
      case 'MOMENT_RESOLVED':
        this.clearTransient();
        break;
      default: {
        const unexpected: never = event;
        throw new Error(`Unknown character event: ${String(unexpected)}`);
      }
    }

    const nextSnapshot: CharacterSnapshot = Object.freeze({
      state: this.visibleState(),
      previousState: this.snapshot.state,
      revision,
      presentationRevision: this.transientRevision,
    });
    this.snapshot = nextSnapshot;
    // Listeners added during notification begin with the next snapshot.
    for (const listener of Array.from(this.listeners)) {
      if (this.listeners.has(listener)) listener(nextSnapshot);
    }
    return nextSnapshot;
  }

  /** Idempotent. No timer is created; disposal releases subscriptions and rejects new work. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
  }

  private showTransient(state: TransientState, revision: number): void {
    // Lower-priority moments are dropped rather than queued.
    if (this.transient && transientPriority[state] < transientPriority[this.transient]) return;
    this.transient = state;
    this.transientRevision = revision;
  }

  private clearTransient(): void {
    this.transient = null;
    this.transientRevision = null;
  }

  private visibleState(): CharacterState {
    if (this.transient) return this.transient;
    if (this.aiPhase !== 'none') return this.aiPhase;
    if (this.interacting) return 'listening';
    return this.sleeping ? 'sleepy' : 'idle';
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('CharacterController has been disposed');
  }
}

/** Ephemeral conversation presentation. No prompt, storage, provider or business state. */
export type CharacterConversationPhase = 'none' | 'listening' | 'processing' | 'answering';
export type CharacterConversationSnapshot = Readonly<{
  phase: CharacterConversationPhase;
  requestId: string | null;
  empathy: boolean;
  changedAt: number | null;
}>;
export const CHARACTER_LISTENING_DURATION_MS = 360;
const empty: CharacterConversationSnapshot = Object.freeze({ phase: 'none', requestId: null, empathy: false, changedAt: null });

export class CharacterConversation {
  private snapshot = empty;
  private listeningEndsAt: number | null = null;
  private nextPhase: CharacterConversationPhase = 'none';
  getSnapshot(): CharacterConversationSnapshot { return this.snapshot; }
  receive(requestId: string, empathy: boolean, now: number): void {
    if (requestId === this.snapshot.requestId) return;
    this.snapshot = Object.freeze({ phase: 'none', requestId, empathy, changedAt: now });
    this.listen(requestId, now);
  }
  listen(requestId: string, now: number): void {
    // Listening starts with the received fact. Duplicates cannot rewind later phases.
    if (requestId !== this.snapshot.requestId || this.snapshot.phase !== 'none') return;
    this.listeningEndsAt = now + CHARACTER_LISTENING_DURATION_MS;
    this.nextPhase = 'none';
    this.setPhase('listening', now);
  }
  process(requestId: string, now: number): void { this.present('processing', requestId, now); }
  answer(requestId: string, now: number): void { this.present('answering', requestId, now); }
  startRequest(requestId: string, now: number): void {
    if (requestId !== this.snapshot.requestId) this.clear();
    else this.process(requestId, now);
  }
  clear(): void { this.snapshot = empty; this.listeningEndsAt = null; this.nextPhase = 'none'; }
  advance(now: number): void {
    if (this.listeningEndsAt !== null && now >= this.listeningEndsAt) {
      this.listeningEndsAt = null;
      if (this.nextPhase === 'none') this.clear();
      else this.setPhase(this.nextPhase, now);
    }
  }
  nextUpdateAt(): number | null { return this.listeningEndsAt; }
  private present(phase: 'processing' | 'answering', requestId: string, now: number): void {
    if (requestId !== this.snapshot.requestId || this.snapshot.phase === 'none') return;
    // A late processing signal must not replace an already received answer.
    if (phase === 'processing' && (this.nextPhase === 'answering' || this.snapshot.phase === 'answering')) return;
    this.nextPhase = phase;
    if (this.listeningEndsAt === null || now >= this.listeningEndsAt) {
      this.listeningEndsAt = null;
      this.setPhase(phase, now);
    }
  }
  private setPhase(phase: CharacterConversationPhase, now: number): void {
    if (phase !== this.snapshot.phase) this.snapshot = Object.freeze({ ...this.snapshot, phase, changedAt: now });
  }
}

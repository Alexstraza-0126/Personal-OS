import { CharacterConversation, type CharacterConversationSnapshot } from './character-conversation';
/** Presentation signals share the controller clock; they never assign mood or activity. */
export type CharacterTimeContext = 'morning' | 'daytime' | 'evening';
export type CharacterThinkingStage = 'none' | 'normal' | 'waiting' | 'reassuring';
export type CharacterExperienceSnapshot = Readonly<{
  interactionState: 'none' | 'hovered';
  timeContext: CharacterTimeContext;
  thinkingStage: CharacterThinkingStage;
  startupActive: boolean;
  conversation: CharacterConversationSnapshot;
  clickAcknowledgement: boolean;
}>;
export const CHARACTER_EXPERIENCE_POLICY = Object.freeze({
  startupDurationMs: 900, startupWindowMs: 10_000,
  thinkingWaitingMs: 10_000, thinkingReassuringMs: 30_000,
});
export type CharacterExperienceEventType = 'user_hover_character' | 'user_leave_character'
  | 'system_ready' | 'morning_period' | 'daytime_period' | 'evening_period';

export class CharacterExperience {
  private readonly conversation = new CharacterConversation();
  private snapshot: CharacterExperienceSnapshot = Object.freeze({
    interactionState: 'none', timeContext: 'daytime', thinkingStage: 'none', startupActive: false,
    conversation: this.conversation.getSnapshot(), clickAcknowledgement: false,
  });
  private readySeen = false;
  private startupEndsAt: number | null = null;
  private thinkingStartedAt: number | null = null;
  constructor(private readonly createdAt: number) {}
  getSnapshot(): CharacterExperienceSnapshot { return this.snapshot; }
  dispatch(type: CharacterExperienceEventType, now: number, idle: boolean): void {
    switch (type) {
      case 'user_hover_character':
        this.cancelStartup();
        this.update({ interactionState: 'hovered' });
        break;
      case 'user_leave_character': this.update({ interactionState: 'none' }); break;
      case 'system_ready':
        if (this.readySeen) return;
        // Consume even when busy: a delayed welcome must never replay over a response.
        this.readySeen = true;
        if (idle && this.snapshot.interactionState === 'none' && now - this.createdAt <= CHARACTER_EXPERIENCE_POLICY.startupWindowMs) {
          this.startupEndsAt = now + CHARACTER_EXPERIENCE_POLICY.startupDurationMs;
          this.update({ startupActive: true });
        }
        break;
      case 'morning_period': this.update({ timeContext: 'morning' }); break;
      case 'daytime_period': this.update({ timeContext: 'daytime' }); break;
      case 'evening_period': this.update({ timeContext: 'evening' }); break;
    }
  }
  cancelStartup(): void {
    this.startupEndsAt = null;
    this.update({ startupActive: false });
  }
  receiveMessage(requestId: string, empathy: boolean, now: number): void {
    this.cancelStartup();
    this.conversation.receive(requestId, empathy, now);
    this.update({ conversation: this.conversation.getSnapshot(), clickAcknowledgement: false });
  }
  presentConversation(type: 'character_listening' | 'character_processing' | 'character_answering', requestId: string, now: number): void {
    if (type === 'character_listening') this.conversation.listen(requestId, now);
    else if (type === 'character_processing') this.conversation.process(requestId, now);
    else this.conversation.answer(requestId, now);
    this.update({ conversation: this.conversation.getSnapshot() });
  }
  endConversation(): void {
    this.conversation.clear();
    this.update({ conversation: this.conversation.getSnapshot() });
  }
  acknowledgeClick(active: boolean): void { this.update({ clickAcknowledgement: active }); }
  beginThinking(now: number, requestId: string): void {
    this.cancelStartup();
    this.conversation.startRequest(requestId, now);
    this.thinkingStartedAt = now;
    this.update({ thinkingStage: 'normal', conversation: this.conversation.getSnapshot(), clickAcknowledgement: false });
  }
  endThinking(): void {
    this.thinkingStartedAt = null;
    this.update({ thinkingStage: 'none' });
  }
  advance(now: number): void {
    this.conversation.advance(now);
    this.update({ conversation: this.conversation.getSnapshot() });
    if (this.startupEndsAt !== null && now >= this.startupEndsAt) this.cancelStartup();
    if (this.thinkingStartedAt !== null) {
      const elapsed = now - this.thinkingStartedAt;
      this.update({ thinkingStage: elapsed >= CHARACTER_EXPERIENCE_POLICY.thinkingReassuringMs ? 'reassuring'
        : elapsed >= CHARACTER_EXPERIENCE_POLICY.thinkingWaitingMs ? 'waiting' : 'normal' });
    }
  }
  nextUpdateAt(): number | null {
    const deadlines = [this.conversation.nextUpdateAt(), this.startupEndsAt];
    if (this.thinkingStartedAt !== null) {
      if (this.snapshot.thinkingStage === 'normal') deadlines.push(this.thinkingStartedAt + CHARACTER_EXPERIENCE_POLICY.thinkingWaitingMs);
      if (this.snapshot.thinkingStage === 'waiting') deadlines.push(this.thinkingStartedAt + CHARACTER_EXPERIENCE_POLICY.thinkingReassuringMs);
    }
    const pending = deadlines.filter((deadline): deadline is number => deadline !== null);
    return pending.length ? Math.min(...pending) : null;
  }
  private update(patch: Partial<CharacterExperienceSnapshot>): void {
    const next = { ...this.snapshot, ...patch };
    if (next.interactionState !== this.snapshot.interactionState || next.timeContext !== this.snapshot.timeContext
      || next.thinkingStage !== this.snapshot.thinkingStage || next.startupActive !== this.snapshot.startupActive
      || next.conversation !== this.snapshot.conversation || next.clickAcknowledgement !== this.snapshot.clickAcknowledgement) {
      this.snapshot = Object.freeze(next);
    }
  }
}

/** Local wall time affects atmosphere only; semantic durations always use monotonic time. */
export function resolveCharacterTimePeriod(date: Date): Readonly<{ context: CharacterTimeContext; nextInMs: number }> {
  const hour = date.getHours();
  const context = hour >= 6 && hour < 12 ? 'morning' : hour >= 12 && hour < 18 ? 'daytime' : 'evening';
  const next = new Date(date.getTime());
  if (hour < 6) next.setHours(6, 0, 0, 0);
  else if (hour < 12) next.setHours(12, 0, 0, 0);
  else if (hour < 18) next.setHours(18, 0, 0, 0);
  else { next.setDate(next.getDate() + 1); next.setHours(6, 0, 0, 0); }
  return Object.freeze({ context, nextInMs: Math.max(1, next.getTime() - date.getTime()) });
}

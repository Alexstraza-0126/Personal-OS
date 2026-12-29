import type { CharacterLifeEvent, CharacterLifeSource } from '../contracts';
export type { CharacterLifeSource } from '../contracts';
import { CharacterExperience } from './character-experience';
import {
  CHARACTER_REACTION_POLICY, CHARACTER_SPEAKING_DURATION_MS,
  CHARACTER_IDLE_POLICY, CHARACTER_TRANSITION_DURATION_MS,
  canPresentCharacterReaction, resolveCharacterVisualState, validateCharacterTime,
} from './character-policy';
import type { CharacterReactionEventType } from './character-policy';
import type { CharacterActivity, CharacterLifeSnapshot, CharacterMood } from './types';

type Listener = (snapshot: CharacterLifeSnapshot) => void;
type Moment = Readonly<{ mood: CharacterMood; priority: number; endsAt: number; revision: number }>;
const MAX_TRACKED_REQUEST_IDS = 64;

/** Character state owner. No timer, React, asset, storage or business-module dependency. */
export class CharacterLifeController {
  private readonly listeners = new Set<Listener>();
  private readonly acceptedAt = new Map<CharacterReactionEventType, number>();
  private readonly supersededRequestIds = new Set<string>();
  private readonly endedRequestIds = new Set<string>();
  private experience = new CharacterExperience(0);
  private snapshot: CharacterLifeSnapshot = Object.freeze({
    experience: this.experience.getSnapshot(),
    mood: 'neutral', previousMood: null, transition: null, remainingDuration: null,
    activity: 'idle', visualState: 'idle', previousVisualState: null,
    revision: 0, presentationRevision: null, nextUpdateAt: null,
  });
  private activity: CharacterActivity = 'idle';
  private requestId: string | null = null;
  private speakingEndsAt: number | null = null;
  private sleeping = false;
  private interacting = false;
  private outcome: 'planning_success' | 'planning_failed' | null = null;
  private completed = false;
  private moment: Moment | null = null;
  private lastTime: number | null = null;
  private idleSince: number | null = 0;
  private disposed = false;

  constructor(initialTime = 0) {
    validateCharacterTime(initialTime, null);
    this.lastTime = initialTime;
    this.idleSince = initialTime;
    this.experience = new CharacterExperience(initialTime);
    this.snapshot = Object.freeze({ ...this.snapshot, experience: this.experience.getSnapshot(), nextUpdateAt: initialTime + CHARACTER_IDLE_POLICY.shortAfterMs });
  }

  getSnapshot(): CharacterLifeSnapshot { return this.snapshot; }

  subscribe(listener: Listener): () => void {
    this.assertActive();
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Time comes from an application-owned monotonic clock, shared with advance(). */
  dispatch(event: CharacterLifeEvent, now: number): CharacterLifeSnapshot {
    this.assertActive();
    validateCharacterTime(now, this.lastTime);
    this.validateEvent(event);
    this.lastTime = now;
    const changed = this.expire(now);
    let accepted = true;
    switch (event.type) {
      case 'user_message_received':
        if (this.isStaleRequestId(event.requestId)) { accepted = false; break; }
        this.retireActiveRequests(event.requestId);
        this.experience.receiveMessage(event.requestId, event.empathy, now);
        accepted = this.snapshot.experience !== this.experience.getSnapshot();
        break;
      case 'character_listening':
      case 'character_processing':
      case 'character_answering':
        if ((event.type === 'character_processing' && (event.requestId !== this.requestId || this.activity !== 'thinking'))
          || (event.type === 'character_answering' && (event.requestId !== this.requestId || this.activity !== 'speaking'))) { accepted = false; break; }
        this.experience.presentConversation(event.type, event.requestId, now);
        accepted = this.snapshot.experience !== this.experience.getSnapshot();
        break;
      case 'user_hover_character':
      case 'user_leave_character':
      case 'system_ready':
      case 'morning_period':
      case 'daytime_period':
      case 'evening_period':
        this.experience.dispatch(event.type, now, this.activity === 'idle' && !this.interacting && !this.moment && !this.sleeping);
        accepted = this.snapshot.experience !== this.experience.getSnapshot();
        break;
      case 'ai_thinking_start':
        // A repeated or superseded start cannot reset an in-flight response or extend its presentation.
        if (event.requestId === this.requestId || this.isStaleRequestId(event.requestId)) { accepted = false; break; }
        this.retireActiveRequests(event.requestId);
        this.requestId = event.requestId;
        this.activity = 'thinking';
        this.experience.beginThinking(now, event.requestId);
        this.speakingEndsAt = null;
        this.sleeping = false;
        this.moment = null;
        this.outcome = null;
        this.completed = false;
        break;
      case 'ai_response_start':
        if (event.requestId !== this.requestId || this.activity !== 'thinking') { accepted = false; break; }
        this.activity = 'speaking';
        this.experience.endThinking();
        this.experience.presentConversation('character_answering', event.requestId, now);
        this.speakingEndsAt = now + CHARACTER_SPEAKING_DURATION_MS;
        break;
      case 'ai_response_end':
        if (event.requestId !== this.requestId
          || (this.activity !== 'speaking' && !(this.activity === 'thinking' && this.outcome !== null))) { accepted = false; break; }
        this.endAi(now);
        break;
      case 'ai_request_failed':
        if (event.requestId !== this.requestId) { accepted = false; break; }
        this.outcome = 'planning_failed';
        this.endAi(now);
        break;
      case 'user_clicked_character':
        this.experience.cancelStartup();
        // Even a cooldown-suppressed click is user activity and wakes the base state.
        this.sleeping = false;
        this.idleSince = null;
        this.presentReaction(event.type, now);
        break;
      case 'planning_success':
      case 'planning_failed':
        if (event.requestId !== undefined) {
          if (event.requestId !== this.requestId) { accepted = false; break; }
          // A single current-request result waits for the reply's display to finish.
          this.outcome = event.type;
          break;
        }
        accepted = this.presentReaction(event.type, now);
        break;
      case 'business_completed':
        // Actual saved facts are retained until the current AI presentation finishes.
        if (this.activity !== 'idle') { this.completed = true; break; }
        accepted = this.presentReaction(event.type, now);
        break;
      case 'suggestion_found':
        accepted = this.presentReaction(event.type, now);
        break;
      case 'idle_timeout':
        // A timeout sent during real activity must not later put the character to sleep.
        if (this.activity !== 'idle' || this.interacting || this.moment !== null) { accepted = false; break; }
        this.checkIdle(now);
        break;
      case 'user_activity_resumed': {
        const wasSleeping = this.sleeping;
        const hadIdle = this.idleSince !== null && this.idleSince !== now;
        this.sleeping = false;
        this.idleSince = null;
        accepted = wasSleeping || hadIdle;
        break;
      }
      case 'user_interaction_started':
        this.experience.cancelStartup();
        this.interacting = true;
        this.sleeping = false;
        break;
      case 'user_interaction_ended':
        this.interacting = false;
        break;
      default: {
        const unreachable: never = event;
        throw new Error(`Unknown character life event: ${String(unreachable)}`);
      }
    }
    this.updateIdleClock(now);
    return accepted || changed || this.stateChanged(now) ? this.publish(now) : this.snapshot;
  }

  /** The owner schedules nextUpdateAt. Late callbacks re-evaluate the current deadline. */
  advance(now: number): CharacterLifeSnapshot {
    this.assertActive();
    validateCharacterTime(now, this.lastTime);
    this.lastTime = now;
    const changed = this.expire(now);
    return changed || this.durationChanged(now) ? this.publish(now) : this.snapshot;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.acceptedAt.clear();
    this.moment = null;
    this.outcome = null;
    this.completed = false;
    this.endAi(this.lastTime ?? 0);
    this.supersededRequestIds.clear();
    this.endedRequestIds.clear();
  }

  private presentReaction(type: CharacterReactionEventType, now: number): boolean {
    const reaction = CHARACTER_REACTION_POLICY[type];
    if (!canPresentCharacterReaction(reaction, this.activity, this.moment?.priority ?? null, this.acceptedAt.get(type), now)) return false;
    this.acceptedAt.set(type, now);
    this.experience.cancelStartup();
    this.experience.acknowledgeClick(type === 'user_clicked_character');
    this.moment = Object.freeze({
      mood: reaction.mood, priority: reaction.priority, endsAt: now + reaction.durationMs,
      revision: this.snapshot.revision + 1,
    });
    return true;
  }

  private expire(now: number): boolean {
    this.experience.advance(now);
    let changed = false;
    if (this.moment && now >= this.moment.endsAt) {
      this.moment = null;
      this.experience.acknowledgeClick(false);
      changed = true;
    }
    if (this.speakingEndsAt !== null && now >= this.speakingEndsAt) { this.endAi(now); changed = true; }
    this.updateIdleClock(now);
    if (this.checkIdle(now)) changed = true;
    return changed;
  }

  private updateIdleClock(now: number): void {
    if (this.activity !== 'idle' || this.interacting || this.moment || this.sleeping) this.idleSince = null;
    else if (this.idleSince === null) this.idleSince = now;
  }

  private checkIdle(now: number): boolean {
    if (!this.sleeping && this.idleSince !== null && now - this.idleSince >= CHARACTER_IDLE_POLICY.sleepyAfterMs) {
      this.sleeping = true;
      this.idleSince = null;
      return true;
    }
    return false;
  }

  private presentationEndsAt(): number | null { return this.moment?.endsAt ?? this.speakingEndsAt; }

  private nextUpdateAt(now: number): number | null {
    const end = this.presentationEndsAt();
    const semantic = end ?? (this.idleSince === null ? null : this.idleSince + (now - this.idleSince < CHARACTER_IDLE_POLICY.shortAfterMs
      ? CHARACTER_IDLE_POLICY.shortAfterMs : CHARACTER_IDLE_POLICY.sleepyAfterMs));
    const experience = this.experience.nextUpdateAt();
    return semantic === null ? experience : experience === null ? semantic : Math.min(semantic, experience);
  }

  private remainingDuration(now: number): number | null {
    const end = this.presentationEndsAt();
    return end === null ? null : Math.max(0, end - now);
  }

  private stateChanged(now: number): boolean {
    return this.snapshot.experience !== this.experience.getSnapshot()
      || this.snapshot.nextUpdateAt !== this.nextUpdateAt(now);
  }

  private durationChanged(now: number): boolean {
    return this.stateChanged(now) || this.snapshot.remainingDuration !== this.remainingDuration(now);
  }

  private endAi(now: number): void {
    this.trackRequestId(this.endedRequestIds, this.requestId);
    this.experience.endThinking();
    this.experience.endConversation();
    this.activity = 'idle';
    this.requestId = null;
    this.speakingEndsAt = null;
    const outcome = this.outcome;
    this.outcome = null;
    const completed = this.completed;
    this.completed = false;
    if (completed) this.presentReaction('business_completed', now);
    else if (outcome) this.presentReaction(outcome, now);
  }

  private retireActiveRequests(nextRequestId: string): void {
    this.endedRequestIds.delete(nextRequestId);
    const activeConversationId = this.experience.getSnapshot().conversation.requestId;
    if (activeConversationId !== null && activeConversationId !== nextRequestId) {
      this.trackRequestId(this.supersededRequestIds, activeConversationId);
    }
    if (this.requestId !== null && this.requestId !== nextRequestId) {
      this.trackRequestId(this.supersededRequestIds, this.requestId);
    }
  }

  private trackRequestId(target: Set<string>, requestId: string | null): void {
    if (!requestId) return;
    target.delete(requestId);
    target.add(requestId);
    if (target.size > MAX_TRACKED_REQUEST_IDS) {
      const oldest = target.values().next().value;
      if (oldest !== undefined) target.delete(oldest);
    }
  }

  private isStaleRequestId(requestId: string): boolean {
    return this.supersededRequestIds.has(requestId)
      || ((this.activity !== 'idle' || this.experience.getSnapshot().conversation.requestId !== null)
        && this.endedRequestIds.has(requestId));
  }

  private publish(now: number): CharacterLifeSnapshot {
    const activity = this.activity !== 'idle' ? this.activity
      : this.moment ? 'idle' : this.interacting ? 'listening' : 'idle';
    const mood: CharacterMood = this.activity === 'thinking' ? 'thinking'
      : this.activity === 'speaking' ? 'neutral' : this.moment?.mood ?? (this.sleeping ? 'sleepy' : 'neutral');
    const visualState = resolveCharacterVisualState(mood, activity);
    const transitioned = this.snapshot.visualState !== visualState || this.snapshot.mood !== mood;
    const next: CharacterLifeSnapshot = Object.freeze({
      experience: this.experience.getSnapshot(),
      mood, activity, visualState,
      previousMood: transitioned ? this.snapshot.mood : this.snapshot.previousMood,
      previousVisualState: transitioned ? this.snapshot.visualState : this.snapshot.previousVisualState,
      transition: transitioned ? Object.freeze({ previousState: this.snapshot.visualState, currentState: visualState,
        startedAt: now, durationMs: CHARACTER_TRANSITION_DURATION_MS }) : this.snapshot.transition,
      remainingDuration: this.remainingDuration(now), revision: this.snapshot.revision + 1,
      presentationRevision: this.moment?.revision ?? null,
      nextUpdateAt: this.nextUpdateAt(now),
    });
    this.snapshot = next;
    for (const listener of Array.from(this.listeners)) {
      if (this.listeners.has(listener)) listener(next);
    }
    return next;
  }

  private validateEvent(event: CharacterLifeEvent): void {
    switch (event.type) {
      case 'ai_thinking_start':
      case 'ai_response_start':
      case 'ai_response_end':
      case 'ai_request_failed':
      case 'user_message_received':
      case 'character_listening':
      case 'character_processing':
      case 'character_answering':
        if (typeof event.requestId !== 'string' || !event.requestId.trim()) throw new TypeError('Character AI event needs a requestId');
        if (event.type === 'user_message_received' && typeof event.empathy !== 'boolean') throw new TypeError('Character empathy cue needs a boolean');
        return;
      case 'planning_success':
      case 'planning_failed':
        if (event.requestId !== undefined && (typeof event.requestId !== 'string' || !event.requestId.trim())) throw new TypeError('Character planning event needs a valid requestId');
        return;
      case 'user_clicked_character':
      case 'suggestion_found':
      case 'idle_timeout':
      case 'user_activity_resumed':
      case 'user_interaction_started':
      case 'user_interaction_ended':
      case 'business_completed': return;
      case 'user_hover_character':
      case 'user_leave_character':
      case 'system_ready':
      case 'morning_period':
      case 'daytime_period':
      case 'evening_period': return;
      default: throw new TypeError('Unknown character life event');
    }
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('CharacterLifeController has been disposed');
  }
}

/** A separate frozen bridge keeps dispatch, advance and dispose inaccessible to views. */
export function createCharacterLifeSource(controller: CharacterLifeController): CharacterLifeSource {
  return Object.freeze({
    getSnapshot: () => controller.getSnapshot(),
    subscribe: (listener: Listener) => controller.subscribe(listener),
  });
}

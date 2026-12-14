'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { bindCharacterActivity, bindCharacterTimeContext, createCharacterSession, emitCharacterEvent, type CharacterSession } from '../../modules/character';
import { createCharacterReaction } from './character-reaction';

const empty = () => null;

function createHostCharacter() {
  let session: CharacterSession | null = null;
  let ready = false;
  const listeners = new Set<() => void>();
  const publish = () => { for (const listener of listeners) listener(); };
  return {
    getSnapshot: () => session?.source ?? null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    reaction: createCharacterReaction(() => session),
    mount(target: Window) {
      const active = createCharacterSession();
      session = active;
      const stopActivity = bindCharacterActivity(active, target);
      const stopTime = bindCharacterTimeContext(active, target);
      publish();
      return () => {
        stopActivity();
        stopTime();
        active.dispose();
        if (session === active) {
          session = null;
          ready = false;
          publish();
        }
      };
    },
    markReady() {
      if (!session || ready) return;
      ready = true;
      emitCharacterEvent(session, { type: 'system_ready' });
    },
  };
}

export function useCharacter(loaded: boolean, showing: boolean) {
  const [host] = useState(createHostCharacter);
  const firstReady = useRef(false);
  const source = useSyncExternalStore(host.subscribe, host.getSnapshot, empty);
  useEffect(() => host.mount(window), [host]);
  useEffect(() => {
    if (loaded) firstReady.current = true;
    if (firstReady.current) host.markReady();
  }, [host, loaded]);
  useEffect(() => {
    if (!showing) return;
    // Removing the focused input does not reliably produce a blur event.
    return () => { host.reaction.inputEnded(); host.reaction.leave(); };
  }, [host, showing]);
  return { source, reaction: host.reaction };
}

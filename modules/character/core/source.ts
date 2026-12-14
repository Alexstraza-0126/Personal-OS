import type { CharacterController } from './controller';
import type { CharacterSnapshot } from './types';

/** The read-only character store surface available to views and renderers. */
export interface CharacterSource {
  getSnapshot(): CharacterSnapshot;
  subscribe(listener: (snapshot: CharacterSnapshot) => void): () => void;
}

/** A separate object keeps dispatch and dispose inaccessible at runtime. */
export function createCharacterSource(controller: CharacterController): CharacterSource {
  const source: CharacterSource = {
    getSnapshot: () => controller.getSnapshot(),
    subscribe: (listener) => controller.subscribe(listener),
  };
  return Object.freeze(source);
}

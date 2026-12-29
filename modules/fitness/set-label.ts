import type { WorkoutSet } from './health';

export function setLabel(set: WorkoutSet) {
  const value = `${set.reps} 次 × ${set.weight} kg`;
  return set.rpe == null ? value : `${value} · RPE ${set.rpe}`;
}

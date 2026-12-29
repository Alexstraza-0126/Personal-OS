import type { WorkoutSession } from './health';

export function openingCurrentPlan(draft: WorkoutSession | null, target: WorkoutSession) {
  return draft?.id === target.id;
}

export function hasWorkoutChanges(draft: WorkoutSession | null, baseline: string) {
  return Boolean(draft && JSON.stringify(draft) !== baseline);
}

export async function saveBeforeSwitch(draft: WorkoutSession,
  current: () => WorkoutSession | null, save: (item: WorkoutSession, place: boolean) => boolean | Promise<boolean>) {
  if (!(await save(draft, false))) return false;
  return current() === draft;
}

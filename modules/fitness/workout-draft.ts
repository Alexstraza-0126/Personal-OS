import { normalizeWorkout, type WorkoutSession } from './health';

export const workoutDraftKey = 'qishi-workout-draft-v1';

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function readWorkoutDraft(
  initialWorkoutId: string | undefined,
  workouts: WorkoutSession[],
  storage?: DraftStorage,
  now = Date.now(),
) {
  const existing = workouts.find((entry) => entry.id === initialWorkoutId);
  const fallback = existing ? normalizeWorkout(existing) : null;
  const baseline = fallback ? JSON.stringify(fallback) : '';
  try {
    const target = storage ?? globalThis.localStorage;
    const raw = target?.getItem(workoutDraftKey);
    if (!raw) return { draft: fallback, recovered: false, baseline };
    const stored = JSON.parse(raw) as { version?: unknown; savedAt?: unknown; draft?: unknown };
    const savedAt = typeof stored.savedAt === 'string' ? Date.parse(stored.savedAt) : Number.NaN;
    if (
      stored.version !== 1 ||
      !Number.isFinite(savedAt) ||
      now - savedAt > 30 * 86400000 ||
      !stored.draft ||
      typeof stored.draft !== 'object'
    )
      return { draft: fallback, recovered: false, baseline };
    const candidate = normalizeWorkout(stored.draft as WorkoutSession);
    if (!candidate.id || (initialWorkoutId && candidate.id !== initialWorkoutId))
      return { draft: fallback, recovered: false, baseline };
    const persisted = workouts.find((entry) => entry.id === candidate.id);
    return {
      draft: candidate,
      recovered: true,
      baseline: persisted ? JSON.stringify(normalizeWorkout(persisted)) : '',
    };
  } catch {
    return { draft: fallback, recovered: false, baseline };
  }
}

export function writeWorkoutDraft(
  draft: WorkoutSession,
  baseline: string,
  storage?: DraftStorage,
) {
  const serialized = JSON.stringify(draft);
  if (serialized === baseline) {
    clearWorkoutDraft(storage);
    return true;
  }
  try {
    const target = storage ?? globalThis.localStorage;
    target?.setItem(workoutDraftKey, JSON.stringify({ version: 1, savedAt: new Date().toISOString(), draft }));
    return true;
  } catch {
    return false;
  }
}

export function clearWorkoutDraft(storage?: Pick<Storage, 'removeItem'>) {
  try { (storage ?? globalThis.localStorage)?.removeItem(workoutDraftKey); } catch { /* The explicit save path remains available. */ }
}

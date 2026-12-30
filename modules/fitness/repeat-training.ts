import type { WorkoutSession } from './health';

function repeatSource(record: WorkoutSession) {
  return record.plannedSession?.exerciseEntries?.length ? record.plannedSession : record;
}

// Older clients persisted inferred entries while saving unrelated plans. A genuine
// exercise with the same shape stays selectable, never silently deleted.
export function uncertainActions(record: WorkoutSession) {
  const source = repeatSource(record);
  const labels = (source.exercises || '').split(/[、，,\n]/).filter(Boolean);
  const actions = source.exerciseEntries ?? [];
  return labels.length === actions.length && actions.every((item, i) => labels[i]?.trim() === item.name) &&
    actions.some((item, i) =>
    item.id === `exercise-${i}-${item.name}` && !item.done && !item.sets.length &&
    item.targetSets === 2 && item.minReps === 8 && item.maxReps === 10 &&
    item.targetWeight === 0 && item.targetRPE === 7 && item.restSeconds === 90)
    ? actions : null;
}

export function repeatTraining(record: WorkoutSession, today: string, id: string, selected?: string[]): WorkoutSession | null {
  const source = record.plannedSession ?? record;
  const candidates = uncertainActions(record);
  const actions = candidates
    ? candidates.filter(item => selected?.includes(item.id))
    : repeatSource(record).exerciseEntries;
  if (!actions?.length || actions.some(item => !item.name.trim())) return null;
  const entries = actions
    .map((item, order) => ({
      id: `${id}-exercise-${order}`, name: item.name, order,
      targetSets: item.targetSets, minReps: item.minReps, maxReps: item.maxReps,
      targetWeight: item.targetWeight, targetRPE: item.targetRPE, targetRIR: item.targetRIR,
      restSeconds: item.restSeconds, sets: [], done: false,
    }));
  return {
    id, title: source.title, date: today, startTime: source.startTime, duration: source.duration,
    status: 'planned', completed: false, workoutType: source.workoutType, intensity: source.intensity,
    mode: 'full', exercises: entries.map(item => item.name).join('、'), exerciseEntries: entries,
  };
}

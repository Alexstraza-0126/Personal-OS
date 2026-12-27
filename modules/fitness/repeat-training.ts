import { normalizeWorkout, type WorkoutSession } from './health';

export function repeatTraining(record: WorkoutSession, today: string, id: string): WorkoutSession {
  const source = record.plannedSession ?? record;
  const actions = normalizeWorkout(source).exerciseEntries ?? [];
  const entries = (actions.length ? actions : normalizeWorkout(record).exerciseEntries ?? [])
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

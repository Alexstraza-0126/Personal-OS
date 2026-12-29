import type { WorkoutSession } from './health';

export function repeatTraining(record: WorkoutSession, today: string, id: string): WorkoutSession | null {
  const source = record.plannedSession ?? record;
  // Normalizing legacy free text here could turn notes or recorded weights into action names.
  const actions = source.exerciseEntries?.length ? source.exerciseEntries : record.exerciseEntries;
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

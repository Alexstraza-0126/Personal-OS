import { exercise, exerciseKey, HEALTH_RULES, type WorkoutExercise, type WorkoutSet } from './health';

type LogEntry = { exercise: string; sets: WorkoutSet[] };
export type MergeAction = 'keep' | 'append' | 'replace';
export type MergeChoices = Record<string, MergeAction>;

export function groupLog(records: LogEntry[]) {
  const groups = new Map<string, LogEntry>();
  for (const entry of records) {
    const key = exerciseKey(entry.exercise);
    const group = groups.get(key);
    if (group) group.sets.push(...entry.sets);
    else groups.set(key, { exercise: entry.exercise, sets: [...entry.sets] });
  }
  return [...groups.values()];
}

export function mergeLog(existing: WorkoutExercise[], records: LogEntry[], choices: MergeChoices) {
  const entries = [...existing];
  for (const record of groupLog(records)) {
    const key = exerciseKey(record.exercise);
    const index = entries.findIndex(item => exerciseKey(item.name) === key);
    const target = index >= 0 ? entries[index] : exercise(record.exercise, entries.length);
    const action = target.sets.length && Object.hasOwn(choices, key) ? choices[key] : target.sets.length ? 'keep' : 'replace';
    if (action === 'keep') continue;
    const sets = action === 'append' ? [...target.sets, ...record.sets] : record.sets;
    if (sets.length > HEALTH_RULES.training.maxSets) {
      throw new Error(`${target.name} 超过 ${HEALTH_RULES.training.maxSets} 组，未应用任何记录`);
    }
    const next = { ...target, sets, done: true };
    if (index >= 0) entries[index] = next;
    else entries.push(next);
  }
  if (entries.length > HEALTH_RULES.training.maxExercises) throw new Error('动作过多，未应用任何记录');
  return entries;
}

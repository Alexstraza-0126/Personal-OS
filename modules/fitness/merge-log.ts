import { exercise, exerciseKey, HEALTH_RULES, type WorkoutExercise, type WorkoutSet } from './health';

type LogEntry = { exercise: string; sets: WorkoutSet[] };
export type MergeAction = 'keep' | 'append' | 'replace';
export type MergeChoices = Record<string, MergeAction>;
export type MergeTargets = Record<string, string>;

export function candidateRows(entries: WorkoutExercise[] = []) {
  return JSON.stringify(entries.map(item => [item.id, exerciseKey(item.name)]));
}

export function logTarget(entries: WorkoutExercise[], key: string, targets: MergeTargets) {
  const matches = entries.filter(item => exerciseKey(item.name) === key);
  const selected = Object.hasOwn(targets, key) ? targets[key] : '';
  const target = selected || matches.length > 1 ? matches.find(item => item.id === selected) : matches[0];
  return { matches, target, unresolved: Boolean(selected || matches.length > 1) && !target };
}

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

export function mergeLog(existing: WorkoutExercise[], records: LogEntry[], choices: MergeChoices, targets: MergeTargets = {}) {
  const entries = [...existing];
  for (const record of groupLog(records)) {
    const key = exerciseKey(record.exercise);
    const selection = logTarget(entries, key, targets);
    if (selection.unresolved) throw new Error(`请选择「${record.exercise}」的目标动作行`);
    const target = selection.target ?? exercise(record.exercise, entries.length);
    const index = entries.indexOf(target);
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

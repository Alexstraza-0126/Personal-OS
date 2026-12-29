import { workoutHistory } from './workout-records';
import type { WorkoutSession } from './health';

export function historyPeriod(workouts: WorkoutSession[], today: string, from: string, to: string, type: string) {
  const history = workoutHistory(workouts, today);
  const types = [...new Set(history.records.map(item => item.workoutType || '未分类'))];
  const activeType = types.includes(type) ? type : '';
  const records = history.records.filter(item =>
    (!from || item.date >= from) && (!to || item.date <= to) && (!activeType || (item.workoutType || '未分类') === activeType));
  const minutes = records.reduce((sum, item) => sum + (item.actualDuration ?? item.duration), 0);
  return { types, activeType, records, minutes, count: records.length,
    recent: { count: history.count, minutes: history.minutes } };
}

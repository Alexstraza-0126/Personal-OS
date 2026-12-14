import { shanghaiClock } from '../../shared/time/clock';
import { validateWorkout, workoutStatus, shiftDate, type WorkoutSession } from './health';

export const isActualWorkout = (item: WorkoutSession) => ['completed', 'partial'].includes(workoutStatus(item));
export function saveWorkoutRecord(workouts: WorkoutSession[], input: WorkoutSession, now = new Date()) {
  const problem = validateWorkout(input);
  if (problem) throw new Error(problem);
  const actualAt = Date.parse(`${input.date}T${input.startTime}:00+08:00`);
  if (actualAt > now.getTime()) throw new Error('实际锻炼不能记录在未来，请核对日期和时间');
  if (!isActualWorkout(input) || !Number.isFinite(input.actualDuration) || input.actualDuration! <= 0) throw new Error('请填写实际训练时长（1–360 分钟）');
  const existing = workouts.find(item => item.id === input.id);
  // The same plan ID is reused, so repeated saves replace one observation.
  const saved: WorkoutSession = { ...input, recordKind: 'actual',
    plannedSession: existing?.plannedSession || (existing && !isActualWorkout(existing) ? { ...existing } : undefined),
    createdAt: existing && isActualWorkout(existing) && existing.createdAt ? existing.createdAt : now.toISOString(), updatedAt: now.toISOString() };
  return [...workouts.filter(item => item.id !== saved.id), saved];
}
export function deleteWorkoutRecord(workouts: WorkoutSession[], id: string) {
  const item = workouts.find(value => value.id === id);
  if (!item || !isActualWorkout(item)) throw new Error('训练记录不存在');
  // Remove the observation, retaining a previously associated plan and its calendar link.
  return workouts.flatMap(value => value.id !== id ? [value] : value.plannedSession ? [value.plannedSession] : []);
}
export function workoutHistory(workouts: WorkoutSession[], today: string) {
  const records = [...new Map(workouts.filter(isActualWorkout).map(item => [item.id, item])).values()]
    .sort((a, b) => `${b.date} ${b.startTime}`.localeCompare(`${a.date} ${a.startTime}`));
  const recent = records.filter(item => item.date >= shiftDate(today, -6) && item.date <= today);
  return { records, count: recent.length, minutes: recent.reduce((sum, item) => sum + (item.actualDuration ?? item.duration), 0) };
}
export function nutritionTrainingContext(workouts: WorkoutSession[], now = new Date()) {
  const today = shanghaiClock(now).date;
  const history = workoutHistory(workouts, today);
  const recent = history.records.filter(item => item.date >= shiftDate(today, -6) && item.date <= today);
  return `近7天已记录训练${history.count}次，共${history.minutes}分钟。${recent.map(item => `${item.date} ${item.workoutType || '未分类'} ${item.actualDuration ?? item.duration}分钟${item.fatigue ? `，主观疲劳${item.fatigue}/5` : ''}`).join('；') || '暂无训练记录，不能推断实际未运动'}。以上为用户记录，饮食数值可能为估算；缺少数据时请明确说明。不推算精确运动消耗，不修改饮食目标、训练计划或日历。`;
}

import type { CalendarEvent, ScheduleBlock } from '../calendar/index';
import { normalizeWorkout, validateWorkout, workoutStatus, type HealthData, type WorkoutSession } from './health';
import { validateWorkoutPlacement, workoutEnd } from './training-coach';

export function prepareTraining(raw: WorkoutSession, place: boolean, linkedWorkouts: WorkoutSession[], customEvents: CalendarEvent[],
  healthData: HealthData, healthBlocks: ScheduleBlock[], positionForDate: (date: string) => { week: number; day: number },
  newEventId: () => string, now = new Date()) {
  const workout = normalizeWorkout(raw);
  const validation = validateWorkout(workout);
  if (validation) throw new Error(validation);
  const existing = linkedWorkouts.find((item) => item.id === workout.id);
  if (existing && (existing.recordKind === 'actual' || ['completed', 'partial'].includes(workoutStatus(existing)))
      && !['completed', 'partial'].includes(workoutStatus(workout))) {
    throw new Error('训练已记录实绩，不能用旧计划覆盖。请重新打开历史记录核对。');
  }
  const oldEvent = customEvents.find((item) => item.id === existing?.scheduleEventId);
  const changedTime = existing && (existing.date !== workout.date || existing.startTime !== workout.startTime || existing.duration !== workout.duration);
  if (oldEvent?.fixed && (changedTime || existing?.title !== workout.title)) throw new Error('该训练日程已固定，请先在日程详情中解锁');
  if (!place && changedTime && oldEvent) throw new Error('时间已修改，请先点击“更新日程”再保存记录');
  let schedule = oldEvent;
  if (place) {
    const problem = oldEvent && !changedTime ? '' : validateWorkoutPlacement({ ...workout, scheduleEventId: oldEvent?.id }, healthBlocks, now);
    if (problem) throw new Error(problem);
    const position = positionForDate(workout.date);
    schedule = { ...oldEvent, id: oldEvent?.id || newEventId(), title: `健身 · ${workout.title}`, note: workout.exercises || '训练计划', date: workout.date, startTime: workout.startTime, endTime: workoutEnd(workout), day: position.day, week: position.week, row: 1 };
  }
  const terminal = workoutStatus(workout) !== 'planned';
  const saved = { ...workout, scheduleEventId: schedule?.id };
  const workouts = [...linkedWorkouts.filter(item => item.id !== saved.id), saved];
  const health = { ...healthData, advice: healthData.advice.filter(item => item.date !== saved.date) };
  const events = schedule && [...customEvents.filter(item => item.id !== schedule.id), { ...schedule, completed: terminal }];
  return { workouts, events, health, terminal };
}

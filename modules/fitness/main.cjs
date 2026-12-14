// Called only inside the Calendar transaction for the events that actually changed.
function reconcileScheduledTraining(workouts, changes) {
  return workouts.map(workout => {
    if (!changes.has(workout.scheduleEventId)) return workout;
    const event = changes.get(workout.scheduleEventId);
    if (!event) {
      const next = { ...workout };
      delete next.scheduleEventId;
      if (next.plannedSession) {
        next.plannedSession = { ...next.plannedSession };
        delete next.plannedSession.scheduleEventId;
      }
      return next;
    }
    const status = workout.status || (workout.completed ? 'completed' : 'planned');
    if (workout.recordKind === 'actual' || status === 'completed' || status === 'partial') return workout;
    const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
    return { ...workout, date: event.date, startTime: event.startTime,
      duration: minutes(event.endTime) - minutes(event.startTime), title: event.title.replace(/^健身\s*·\s*/, '') };
  });
}
function assertFitnessWrite(patch, previous) {
  if (patch.health && (patch.health.version !== 1 || !Array.isArray(patch.health.advice))) throw new Error('训练健康文档无效');
  if (!patch.workouts) return;
  const old = new Map((previous.workouts ?? []).map(workout => [workout.id, JSON.stringify(workout)]));
  const ids = new Set();
  for (const workout of patch.workouts) {
    if (!workout || typeof workout.id !== 'string' || !workout.id || ids.has(workout.id)) throw new Error('训练编号无效');
    ids.add(workout.id);
    if (old.get(workout.id) === JSON.stringify(workout)) continue;
    if (typeof workout.title !== 'string' || !workout.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(workout.date) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(workout.startTime) || !Number.isInteger(workout.duration) || workout.duration < 1 || workout.duration > 360) throw new Error('训练日期、时间或时长无效');
    if (workout.recordKind === 'actual' && (!['completed', 'partial'].includes(workout.status) ||
        !Number.isFinite(workout.actualDuration) || workout.actualDuration <= 0)) throw new Error('请核对训练实绩');
  }
}
module.exports = { reconcileScheduledTraining, assertFitnessWrite };

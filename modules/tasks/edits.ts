import type { StudyTask } from './contracts';

export function saveTask(tasks: readonly StudyTask[], task: StudyTask) {
  return tasks.some(item => item.id === task.id)
    ? tasks.map(item => item.id === task.id ? task : item)
    : [...tasks, task];
}

export function changeTaskCompletion(tasks: readonly StudyTask[], id: string, now: Date, completeOnly = false) {
  const task = tasks.find(item => item.id === id);
  if (!task) throw new Error('任务已不存在，请重新打开任务板');
  if (completeOnly && task.status === 'done') return null;
  if (completeOnly && task.status === 'cancelled') throw new Error('任务已取消，请先在任务板核对');
  const completed = completeOnly || task.status !== 'done';
  const updated: StudyTask = { ...task, status: completed ? 'done' : 'in_progress', completedAt: completed ? now.toISOString() : undefined };
  return { completed, tasks: saveTask(tasks, updated) };
}

export function unlinkRemovedSchedule(tasks: readonly StudyTask[], event: { id: string; taskId?: string }) {
  return tasks.map(task => task.id === event.taskId || task.scheduledEventId === event.id
    ? { ...task, status: task.status === 'scheduled' ? 'inbox' as const : task.status, scheduledEventId: undefined }
    : task);
}

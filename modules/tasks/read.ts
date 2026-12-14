import type { TaskFilter, TaskSnapshot } from './contracts';

export function listTasks(snapshot: TaskSnapshot, { id, status, dueBefore }: TaskFilter = {}) {
  const cutoff = dueBefore === undefined ? null : Date.parse(dueBefore);
  if (cutoff !== null && !Number.isFinite(cutoff)) throw new Error('截止时间无效');
  return {
    revision: snapshot.revision,
    tasks: snapshot.tasks.filter(task => (id === undefined || task.id === id)
      && (status === undefined || task.status === status)
      && (cutoff === null || !!task.dueAt && Date.parse(task.dueAt) <= cutoff)),
  };
}

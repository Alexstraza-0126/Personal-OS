import type { StudyTask } from '../domain.mjs';

export type TaskBoardFilter =
  | 'unfinished'
  | 'all'
  | 'pending'
  | 'active'
  | 'done';
export const TASK_FILTER_KEY = 'qishi-task-board-filter';
export const TASK_FILTERS = [
  ['unfinished', '未完成'],
  ['pending', '待接取'],
  ['active', '进行中'],
  ['done', '已完成'],
  ['all', '全部'],
] as const;
export function readTaskBoardFilter(value: string | null): TaskBoardFilter {
  return TASK_FILTERS.some(([key]) => key === value)
    ? (value as TaskBoardFilter)
    : 'unfinished';
}
export function taskMatchesFilter(
  task: Pick<StudyTask, 'status'>,
  filter: TaskBoardFilter,
) {
  const pending = ['inbox', 'ready', 'scheduled', 'blocked'].includes(
    task.status,
  );
  return (
    filter === 'all' ||
    (filter === 'unfinished' && (pending || task.status === 'in_progress')) ||
    (filter === 'pending' && pending) ||
    (filter === 'active' && task.status === 'in_progress') ||
    (filter === 'done' && task.status === 'done')
  );
}

import type { TaskStatus } from '../../../lib/personal-os-model';
import type { TaskContext, TaskContextItem, TaskReadOptions, TaskSnapshot } from './context-types';
import { ContextReadError, freezeContext, readMetadata, readTimestamp, requireContext, requireId, requireUniqueIds } from './context-validation';

const statuses: readonly TaskStatus[] = ['inbox', 'ready', 'in_progress', 'blocked', 'done', 'cancelled'];

/** Null stays unknown; zero stays zero. No inferred estimates, deadlines or completion. */
export function readTaskContext(snapshot: TaskSnapshot, options: TaskReadOptions = {}): TaskContext {
  const metadata = readMetadata(snapshot);
  requireContext(snapshot.format === 'records' || snapshot.format === 'legacy', '任务快照格式无效');
  requireContext(Array.isArray(snapshot.tasks), '需要完整的任务列表');
  requireUniqueIds(snapshot.tasks);
  const limit = options.limit ?? 30;
  requireContext(Number.isInteger(limit) && limit >= 1 && limit <= 100, '任务读取数量必须为 1–100');
  requireContext(options.includeCompleted === undefined || typeof options.includeCompleted === 'boolean', '任务筛选条件无效');
  if (options.taskIds !== undefined) {
    requireContext(Array.isArray(options.taskIds), '所选任务列表无效');
    options.taskIds.forEach(requireId);
    for (const id of options.taskIds) {
      if (!snapshot.tasks.some((task) => task.id === id)) throw new ContextReadError('MISSING_TASK', '所选任务不存在，请重新读取');
    }
  }
  const links = new Map<string, string[]>();
  if (snapshot.format === 'records') {
    requireContext(Array.isArray(snapshot.calendarBlocks), '需要完整的任务日程关联列表');
    requireUniqueIds(snapshot.calendarBlocks);
    const ids = new Set(snapshot.tasks.map((task) => task.id));
    for (const block of snapshot.calendarBlocks) {
      if (block.taskId === null) continue;
      requireId(block.taskId);
      requireContext(ids.has(block.taskId), '任务日程关联指向不存在的任务');
      links.set(block.taskId, [...(links.get(block.taskId) ?? []), block.id]);
    }
  }
  const tasks: TaskContextItem[] = snapshot.format === 'records'
    ? snapshot.tasks.map((task) => {
      requireContext(typeof task.title === 'string' && typeof task.source === 'string' && statuses.includes(task.status), '任务内容或状态无效');
      requireContext(Number.isSafeInteger(task.revision) && task.revision >= 0, '任务版本无效');
      for (const value of [task.estimatedMinutes, task.remainingMinutes]) requireContext(value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0), '任务时长无效');
      if (task.dueAt !== null) readTimestamp(task.dueAt);
      return { id: task.id, title: task.title, status: task.status, source: task.source, revision: task.revision,
        estimatedMinutes: task.estimatedMinutes, remainingMinutes: task.remainingMinutes, dueAt: task.dueAt,
        calendarBlockIds: [...(links.get(task.id) ?? [])], legacyScheduledEventId: null };
    })
    : snapshot.tasks.map((task) => {
      requireContext(typeof task.title === 'string' && typeof task.source === 'string'
        && ['inbox', 'scheduled', 'done'].includes(task.status), '旧任务内容或状态无效');
      if (task.scheduledEventId !== undefined) requireId(task.scheduledEventId);
      return { id: task.id, title: task.title, status: task.status === 'scheduled' ? 'ready' : task.status,
        source: task.source, revision: null, estimatedMinutes: null, remainingMinutes: null, dueAt: null,
        calendarBlockIds: null, legacyScheduledEventId: task.scheduledEventId ?? null };
    });
  const selected = options.taskIds === undefined ? null : new Set(options.taskIds);
  const matching = tasks.filter((task) => (!selected || selected.has(task.id))
    && (options.includeCompleted || (task.status !== 'done' && task.status !== 'cancelled')));
  const truncated = matching.length > limit;
  return freezeContext({ ...metadata, format: snapshot.format, tasks: matching.slice(0, limit), totalMatching: matching.length, complete: !truncated, truncated });
}

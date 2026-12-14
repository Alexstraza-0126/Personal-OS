import { validateSuggestionTimestamp } from '../suggestion-validation';
import { TASK_RISK_MAX_CONTEXT_AGE_MINUTES, TASK_RISK_MAX_TASKS } from './task-risk-policy';
import { TaskRiskError } from './types';
import type { ValidatedTaskRiskContext, ValidatedTaskRiskTask } from './types';

function invalid(message: string): never { throw new TaskRiskError('INVALID_INPUT', message); }
function insufficient(message: string): never { throw new TaskRiskError('INSUFFICIENT_CONTEXT', message); }
function object(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid('Task Context 必须是普通对象');
  const data = value as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(data).length || Object.getOwnPropertyNames(data).some(name => !allowed.includes(name))
    || Object.values(Object.getOwnPropertyDescriptors(data)).some(descriptor => !('value' in descriptor))) invalid('Task Context 包含不支持的字段');
  return data;
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value || value.length > 100) invalid('Task 或关联 ID 无效');
  try { if (`task-risk:${encodeURIComponent(value)}`.length > 160) invalid('Task ID 超过去重键范围'); }
  catch { invalid('Task ID 编码无效'); }
  return value;
}
export function normalizeTaskRiskTimestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) invalid('截止和时钟必须是明确且含时区的 ISO 时间');
  const date = value.slice(0, 10), midnight = Date.parse(`${date}T00:00:00.000Z`), instant = Date.parse(value);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date || !Number.isFinite(instant)) invalid('截止或时钟日期无效');
  return validateSuggestionTimestamp(new Date(instant).toISOString());
}
export function validateTaskRiskContext(value: unknown, now: string): ValidatedTaskRiskContext {
  const data = object(value, ['source', 'capturedAt', 'calendarRevision', 'complete', 'timeZone', 'format', 'tasks', 'totalMatching', 'truncated']);
  if (!['desktop', 'local-preview'].includes(data.source as string) || !['records', 'legacy'].includes(data.format as string)
    || data.timeZone !== 'Asia/Shanghai' || typeof data.complete !== 'boolean' || typeof data.truncated !== 'boolean') invalid('Task Context 来源、格式或完整性标记无效');
  if (data.source !== 'desktop' || data.format !== 'records' || !data.complete || data.truncated) insufficient('需要完整的桌面正式 Task Context，未生成风险建议');
  if (!Number.isSafeInteger(data.calendarRevision) || Number(data.calendarRevision) < 0) insufficient('缺少日程关联版本，未判断任务未排期');
  const capturedAt = normalizeTaskRiskTimestamp(data.capturedAt), clock = normalizeTaskRiskTimestamp(now);
  if (capturedAt > clock || Date.parse(clock) - Date.parse(capturedAt) > TASK_RISK_MAX_CONTEXT_AGE_MINUTES * 60000) insufficient('Task Context 已过时或来自未来，请重新读取');
  if (!Array.isArray(data.tasks) || !Number.isSafeInteger(data.totalMatching) || Number(data.totalMatching) < 0) invalid('Task Context 列表或数量无效');
  if (data.tasks.length > TASK_RISK_MAX_TASKS || data.totalMatching !== data.tasks.length) insufficient('Task Context 超过范围或读取数量不完整');
  const seen = new Set<string>();
  const tasks = Array.from(data.tasks, value => {
    const task = object(value, ['id', 'title', 'status', 'estimatedMinutes', 'remainingMinutes', 'dueAt', 'source', 'revision', 'calendarBlockIds', 'legacyScheduledEventId']);
    const id = identifier(task.id);
    if (seen.has(id)) invalid('Task Context 含重复 Task ID');
    seen.add(id);
    if (typeof task.title !== 'string' || !task.title.trim() || task.title.length > 10000) invalid('Task 标题无效');
    if (!['inbox', 'ready', 'in_progress', 'blocked', 'done', 'completed', 'cancelled'].includes(task.status as string)) invalid('Task 状态无效');
    if (!Number.isSafeInteger(task.revision) || Number(task.revision) < 0) insufficient('Task 缺少可靠版本');
    if (task.calendarBlockIds === null) insufficient('Task 关联未知，不能当作尚未排期');
    if (!Array.isArray(task.calendarBlockIds)) invalid('Task 关联格式无效');
    const ids = Array.from(task.calendarBlockIds, identifier);
    if (new Set(ids).size !== ids.length) invalid('Task 关联 ID 重复');
    // Workload fields are intentionally neither read nor estimated.
    return Object.freeze({ id, title: task.title, status: task.status === 'completed' ? 'done' : task.status,
      deadline: task.dueAt === null ? null : normalizeTaskRiskTimestamp(task.dueAt),
      revision: task.revision as number, hasLinkedSchedule: ids.length > 0 }) as ValidatedTaskRiskTask;
  });
  return Object.freeze({ tasks: Object.freeze(tasks), basis: Object.freeze({ source: 'desktop', timeZone: 'Asia/Shanghai',
    capturedAt, calendarRevision: data.calendarRevision as number }) });
}

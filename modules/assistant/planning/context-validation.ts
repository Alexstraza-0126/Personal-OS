import { shiftDate, validDate, validTime } from '../../calendar/domain.mjs';
import { AGENT_TIME_ZONE, MAX_CONTEXT_DAYS } from './context-types';
import type { ContextMetadata, DateRange, SnapshotMetadata } from './context-types';

export class ContextReadError extends Error {
  constructor(public readonly code: 'INVALID_INPUT' | 'INCOMPLETE_SNAPSHOT' | 'INVALID_RANGE' | 'MISSING_TASK', message: string) {
    super(message);
    this.name = 'ContextReadError';
  }
}

export function requireContext(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ContextReadError('INVALID_INPUT', message);
}

export function readTimestamp(value: string): number {
  requireContext(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && validDate(value.slice(0, 10)) && validTime(value.slice(11, 16)) && Number(value.slice(17, 19)) < 60
    && Number.isFinite(Date.parse(value)), '时间戳必须是包含时区的有效 ISO 时间');
  return Date.parse(value);
}

export function readMetadata(snapshot: SnapshotMetadata): ContextMetadata {
  if (!snapshot || snapshot.complete !== true) throw new ContextReadError('INCOMPLETE_SNAPSHOT', '需要完整且成功读取的数据快照');
  requireContext(snapshot.source === 'desktop' || snapshot.source === 'local-preview', '数据来源无效');
  const revision = snapshot.calendarRevision;
  requireContext((Number.isSafeInteger(revision) && Number(revision) >= 0) || (snapshot.source === 'local-preview' && revision === null), '缺少有效日程版本');
  return { source: snapshot.source, capturedAt: new Date(readTimestamp(snapshot.capturedAt)).toISOString(), calendarRevision: revision, complete: true, timeZone: AGENT_TIME_ZONE };
}

export function readRange(range: DateRange): { range: DateRange; start: number; end: number } {
  if (!range || !validDate(range.startDate) || !validDate(range.endDate) || range.endDate < range.startDate
    || (Date.parse(range.endDate) - Date.parse(range.startDate)) / 86400000 >= MAX_CONTEXT_DAYS) {
    throw new ContextReadError('INVALID_RANGE', `日期范围必须为连续 1–${MAX_CONTEXT_DAYS} 个自然日`);
  }
  return {
    range: { startDate: range.startDate, endDate: range.endDate },
    start: Date.parse(`${range.startDate}T00:00:00+08:00`),
    end: Date.parse(`${shiftDate(range.endDate, 1)}T00:00:00+08:00`),
  };
}

export function requireId(value: unknown): asserts value is string {
  requireContext(typeof value === 'string' && value.trim().length > 0, '记录 ID 无效');
}

export function requireUniqueIds(items: readonly { readonly id: string }[]): void {
  const seen = new Set<string>();
  for (const item of items) {
    requireContext(item && typeof item === 'object', '记录格式无效');
    requireId(item.id);
    requireContext(!seen.has(item.id), '记录 ID 重复');
    seen.add(item.id);
  }
}

/** Only freeze newly constructed DTOs; never freeze caller-owned snapshots. */
export function freezeContext<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeContext);
    Object.freeze(value);
  }
  return value;
}

import { MemoryError } from './types';
import type { CreateMemoryInput, MemoryPreference, MemoryRecord, MemorySnapshot, MemoryVersion, MemoryWriteOptions, UpdateMemoryInput } from './types';

function invalid(message: string): never { throw new MemoryError('INVALID_INPUT', message); }

function object(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid('偏好数据必须是普通对象');
  const data = value as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(data).length || Object.getOwnPropertyNames(data).some(key => !allowed.includes(key))
    || Object.values(Object.getOwnPropertyDescriptors(data)).some(descriptor => !('value' in descriptor))) {
    invalid('偏好数据包含不支持的字段');
  }
  return data;
}

export function validateMemoryId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) invalid('偏好 ID 无效');
  return value;
}

export function validateMemoryTimestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalid('偏好时间戳无效');
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid('偏好开关必须是布尔值');
  return value;
}

function source(value: unknown): 'user_confirmed' {
  if (value !== 'user_confirmed') invalid('仅允许用户确认的偏好来源');
  return value;
}

function minutes(value: unknown, allowMidnight: boolean): number {
  if (typeof value !== 'string') invalid('偏好时段格式无效');
  if (allowMidnight && value === '24:00') return 1440;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) invalid('偏好时段格式无效');
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

function preference(category: unknown, key: unknown, value: unknown): MemoryPreference {
  if (category === 'schedule_preference' && key === 'preferred_planning_window') {
    const data = object(value, ['startTime', 'endTime', 'timeZone', 'weekend']);
    let weekend;
    if (Object.hasOwn(data, 'weekend')) {
      const pair = object(data.weekend, ['startTime', 'endTime']);
      if (minutes(pair.endTime, true) <= minutes(pair.startTime, false)) invalid('周末时段无效');
      weekend = Object.freeze({ startTime: pair.startTime as string, endTime: pair.endTime as string });
    }
    if (data.timeZone !== 'Asia/Shanghai' || minutes(data.endTime, true) <= minutes(data.startTime, false)) invalid('偏好时段或时区无效');
    return { category, key, value: Object.freeze({ startTime: data.startTime as string, endTime: data.endTime as string, timeZone: data.timeZone, ...(weekend && { weekend }) }) };
  }
  if (category === 'task_preference' && key === 'preferred_focus_minutes') {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 1440) invalid('专注时长必须为 1–1440 的整数分钟');
    return { category, key, value };
  }
  if (category === 'interaction_preference' && key === 'response_detail') {
    if (value !== 'concise' && value !== 'standard' && value !== 'detailed') invalid('回复详略偏好无效');
    return { category, key, value };
  }
  return invalid('偏好类别或 key 不受支持');
}

export function validateCreateMemory(value: unknown): CreateMemoryInput {
  const data = object(value, ['category', 'key', 'value', 'source', 'enabled']);
  return Object.freeze({ ...preference(data.category, data.key, data.value), source: source(data.source),
    ...(Object.hasOwn(data, 'enabled') ? { enabled: boolean(data.enabled) } : {}) });
}

export function validateMemoryRecord(value: unknown): MemoryRecord {
  const data = object(value, ['id', 'category', 'key', 'value', 'source', 'enabled', 'createdAt', 'updatedAt']);
  const createdAt = validateMemoryTimestamp(data.createdAt), updatedAt = validateMemoryTimestamp(data.updatedAt);
  if (updatedAt < createdAt) invalid('偏好更新时间不能早于创建时间');
  return Object.freeze({ ...preference(data.category, data.key, data.value), id: validateMemoryId(data.id),
    source: source(data.source), enabled: boolean(data.enabled), createdAt, updatedAt });
}

export function validateUpdateMemory(current: MemoryRecord, value: unknown): UpdateMemoryInput {
  const data = object(value, ['source', 'value', 'enabled']);
  if (!Object.hasOwn(data, 'value') && !Object.hasOwn(data, 'enabled')) invalid('请指定要修改的偏好值或开关');
  return Object.freeze({ source: source(data.source),
    ...(Object.hasOwn(data, 'value') ? { value: preference(current.category, current.key, data.value).value } : {}),
    ...(Object.hasOwn(data, 'enabled') ? { enabled: boolean(data.enabled) } : {}) });
}

export function validateMemoryVersion(value: unknown): MemoryVersion {
  const data = object(value, ['generation', 'revision']);
  const generation = data.generation === null ? null : validateMemoryId(data.generation);
  if (typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 0
    || (generation === null && data.revision !== 0) || (generation !== null && data.revision === 0)) invalid('偏好版本无效');
  return Object.freeze({ generation, revision: data.revision });
}

export function validateMemoryWriteOptions(value: unknown): MemoryWriteOptions {
  const data = object(value, ['expectedVersion', 'userConfirmed']);
  if (data.userConfirmed !== true) throw new MemoryError('CONFIRMATION_REQUIRED', '保存或修改偏好需要用户明确确认');
  return Object.freeze({ userConfirmed: true, expectedVersion: validateMemoryVersion(data.expectedVersion) });
}

export function emptyMemorySnapshot(): MemorySnapshot {
  return Object.freeze({ schemaVersion: 1, generation: null, revision: 0, enabled: false, memories: Object.freeze([]) });
}

export function validateMemorySnapshot(value: unknown): MemorySnapshot {
  const data = object(value, ['schemaVersion', 'generation', 'revision', 'enabled', 'memories']);
  if (data.schemaVersion !== 1 || !Array.isArray(data.memories) || data.memories.length > 3) invalid('偏好快照格式或版本不受支持');
  const version = validateMemoryVersion({ generation: data.generation, revision: data.revision });
  const enabled = boolean(data.enabled);
  if (version.generation === null && (enabled || data.memories.length)) invalid('未初始化偏好快照必须为空且关闭');
  const memories = Array.from(data.memories, validateMemoryRecord);
  if (new Set(memories.map(record => record.id)).size !== memories.length
    || new Set(memories.map(record => `${record.category}:${record.key}`)).size !== memories.length) invalid('偏好 ID 或 key 重复');
  return Object.freeze({ schemaVersion: 1, ...version, enabled, memories: Object.freeze(memories) });
}

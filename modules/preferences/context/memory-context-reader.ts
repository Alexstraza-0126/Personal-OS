import type { AgentIntent } from '../../../lib/agent/request-types';
import { MemoryError } from '../types';
import type { MemoryRecord, MemorySnapshot } from '../types';
import { validateMemorySnapshot, validateMemoryTimestamp } from '../memory-validation';
import { MemoryContextError } from './memory-context-types';
import type { ContextPreference, MemoryContextReader, MemoryContextReaderOptions, MemoryContextReadOptions,
  MemoryContextSource, MemoryPreferenceContext } from './memory-context-types';
import { getMemoryPolicy } from './memory-policy';

function notRequested(intent: AgentIntent): MemoryPreferenceContext {
  return Object.freeze({ intent, status: 'not_requested', preferences: Object.freeze([]), basis: null });
}

function timestamp(value: unknown): string {
  try { return validateMemoryTimestamp(value); }
  catch { throw new MemoryContextError('INVALID_INPUT', 'Memory Context 读取时间无效'); }
}

function toPreference(record: MemoryRecord): ContextPreference {
  const identity = { id: record.id, source: record.source };
  switch (record.category) {
    case 'schedule_preference':
      return Object.freeze({ ...identity, category: record.category, key: record.key, value: record.value });
    case 'task_preference':
      return Object.freeze({ ...identity, category: record.category, key: record.key, value: record.value });
    case 'interaction_preference':
      return Object.freeze({ ...identity, category: record.category, key: record.key, value: record.value });
  }
}

/** Pure conversion; accepts no PlanningRequest, business Context or mutable destination. */
export function readMemoryContext(value: unknown, options: MemoryContextReadOptions): MemoryPreferenceContext {
  const policy = getMemoryPolicy(options?.intent);
  if (!policy.allowedKeys.length) return notRequested(policy.intent);
  const capturedAt = timestamp(options.now);
  let snapshot: MemorySnapshot;
  try { snapshot = validateMemorySnapshot(value); }
  catch { throw new MemoryContextError('INVALID_MEMORY', 'Memory 数据无效，未生成偏好 Context'); }
  const preferences: readonly ContextPreference[] = Object.freeze(snapshot.enabled
    ? snapshot.memories.filter(record => record.enabled && policy.allowedKeys.includes(record.key))
      .map(toPreference)
    : []);
  return Object.freeze({ intent: policy.intent, status: snapshot.enabled ? 'ready' : 'disabled', preferences,
    basis: Object.freeze({ generation: snapshot.generation, revision: snapshot.revision, enabled: snapshot.enabled, capturedAt }) });
}

/** Every permitted call reads a fresh snapshot. No cache, writes, fallback or model invocation. */
export function createMemoryContextReader(source: MemoryContextSource, options: MemoryContextReaderOptions = {}): MemoryContextReader {
  if (!source || typeof source.read !== 'function') throw new MemoryContextError('INVALID_INPUT', '缺少只读 Memory 来源');
  const now = options.now ?? (() => new Date().toISOString());
  return intent => {
    const policy = getMemoryPolicy(intent);
    if (!policy.allowedKeys.length) return notRequested(intent);
    let capturedAt: string;
    try { capturedAt = timestamp(now()); }
    catch { throw new MemoryContextError('INVALID_INPUT', 'Memory Context 读取时间无效'); }
    let snapshot: unknown;
    try { snapshot = source.read(); }
    catch (error) {
      if (error instanceof MemoryError && error.code === 'CORRUPT_STORAGE') {
        throw new MemoryContextError('INVALID_MEMORY', 'Memory 存储内容无效，未生成偏好 Context');
      }
      throw new MemoryContextError('READ_FAILED', 'Memory 读取失败，未使用旧偏好或空数据替代');
    }
    return readMemoryContext(snapshot, { intent, now: capturedAt });
  };
}

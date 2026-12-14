import { validateCreateMemory, validateMemoryId, validateMemoryTimestamp, validateMemoryVersion } from '../../../preferences/index';
import type { ContextPreference, MemoryPreferenceContext } from '../../../../lib/memory/context/memory-context-types';
import { PlanningMemoryError } from './types';

export function memoryObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new PlanningMemoryError('INVALID_MEMORY', 'Memory 规划依据格式无效');
  }
  const data = value as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(data).length || Object.getOwnPropertyNames(data).some(key => !keys.includes(key))
    || Object.values(Object.getOwnPropertyDescriptors(data)).some(item => !('value' in item))) {
    throw new PlanningMemoryError('INVALID_MEMORY', 'Memory 规划依据包含不支持的字段');
  }
  return data;
}

/** Validate the E.6.2 DTO, then narrow it to the single category authorized for E.6.4. */
export function restrictPlanningMemoryContext(value: unknown): MemoryPreferenceContext {
  try {
    const data = memoryObject(value, ['intent', 'status', 'preferences', 'basis']);
    if (data.intent !== 'schedule_planning' || !Array.isArray(data.preferences) || data.preferences.length > 3) throw new Error('Invalid scope');
    if (data.status === 'not_requested') {
      if (data.basis !== null || data.preferences.length) throw new Error('Invalid unread context');
      return Object.freeze({ intent: 'schedule_planning', status: 'not_requested', preferences: Object.freeze([]), basis: null });
    }
    const rawBasis = memoryObject(data.basis, ['generation', 'revision', 'enabled', 'capturedAt']);
    const version = validateMemoryVersion({ generation: rawBasis.generation, revision: rawBasis.revision });
    if (typeof rawBasis.enabled !== 'boolean' || (data.status !== 'ready' && data.status !== 'disabled')
      || (data.status === 'ready') !== rawBasis.enabled || (rawBasis.enabled && version.generation === null)
      || (!rawBasis.enabled && data.preferences.length)) throw new Error('Invalid enabled state');
    const preferences: ContextPreference[] = Array.from(data.preferences, value => {
      const record = memoryObject(value, ['id', 'category', 'key', 'value', 'source']);
      const preference = validateCreateMemory({ category: record.category, key: record.key, value: record.value, source: record.source });
      return Object.freeze({ ...preference, id: validateMemoryId(record.id) });
    });
    if (new Set(preferences.map(item => item.id)).size !== preferences.length
      || new Set(preferences.map(item => item.key)).size !== preferences.length) throw new Error('Duplicate preferences');
    return Object.freeze({ intent: 'schedule_planning', status: data.status,
      preferences: Object.freeze(preferences.filter(item => item.category === 'schedule_preference' && item.key === 'preferred_planning_window')),
      basis: Object.freeze({ ...version, enabled: rawBasis.enabled, capturedAt: validateMemoryTimestamp(rawBasis.capturedAt) }) });
  } catch {
    throw new PlanningMemoryError('INVALID_MEMORY', '无法取得有效的排期偏好，未使用旧缓存或默认偏好替代');
  }
}

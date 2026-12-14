import { validateMemorySnapshot } from './memory-validation';

export type ResponseDetail = 'concise' | 'standard' | 'detailed';

/** Read through the existing preference API each turn; disabled/deleted memories cannot linger. */
export function readResponseDetail(snapshot: unknown): ResponseDetail {
  try {
    const memory = validateMemorySnapshot(snapshot);
    if (!memory.enabled) return 'standard';
    const preference = memory.memories.find(item => item.enabled && item.category === 'interaction_preference' && item.key === 'response_detail');
    return preference?.value === 'concise' || preference?.value === 'detailed' ? preference.value : 'standard';
  } catch {
    return 'standard';
  }
}


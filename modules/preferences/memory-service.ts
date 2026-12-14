import { MemoryError } from './types';
import type { MemoryRecord, MemoryService, MemoryServiceOptions, MemorySnapshot, MemoryStore, MemoryWriteOptions } from './types';
import { validateCreateMemory, validateMemoryId, validateMemoryRecord, validateMemorySnapshot,
  validateMemoryTimestamp, validateMemoryWriteOptions, validateUpdateMemory } from './memory-validation';

/** Independent explicit commands; no conversation, model, Agent or business imports. */
export function createMemoryService(store: MemoryStore, options: MemoryServiceOptions = {}): MemoryService {
  const now = options.now ?? (() => new Date().toISOString());
  const createId = options.createId ?? (() => globalThis.crypto.randomUUID());
  const id = () => validateMemoryId(createId());
  const read = () => validateMemorySnapshot(store.read());
  const find = (snapshot: MemorySnapshot, memoryId: string): MemoryRecord => {
    const record = snapshot.memories.find(memory => memory.id === memoryId);
    if (!record) throw new MemoryError('NOT_FOUND', '偏好不存在');
    return record;
  };
  function write(writeOptions: MemoryWriteOptions, change: (current: MemorySnapshot) => MemorySnapshot): MemorySnapshot {
    const confirmed = validateMemoryWriteOptions(writeOptions);
    return store.transact(confirmed.expectedVersion, current => {
      const snapshot = validateMemorySnapshot(current);
      if (snapshot.revision === Number.MAX_SAFE_INTEGER) throw new MemoryError('INVALID_INPUT', '偏好版本已超出范围');
      return validateMemorySnapshot({ ...change(snapshot), generation: snapshot.generation ?? id(), revision: snapshot.revision + 1 });
    });
  }
  function update(memoryId: string, input: unknown, writeOptions: MemoryWriteOptions): MemoryRecord {
    validateMemoryId(memoryId);
    const next = write(writeOptions, snapshot => {
      const current = find(snapshot, memoryId), patch = validateUpdateMemory(current, input);
      const updatedAt = validateMemoryTimestamp(now());
      if (updatedAt < current.updatedAt) throw new MemoryError('INVALID_INPUT', '时钟早于偏好更新时间，请核对后重试');
      const updated = validateMemoryRecord({ ...current, ...patch, updatedAt });
      return { ...snapshot, memories: snapshot.memories.map(record => record.id === memoryId ? updated : record) };
    });
    return find(next, memoryId);
  }

  return Object.freeze({
    getSnapshot: read,
    listMemories: () => read().memories,
    getMemory: memoryId => {
      validateMemoryId(memoryId);
      return read().memories.find(record => record.id === memoryId) ?? null;
    },
    createMemory: (input, writeOptions) => {
      const data = validateCreateMemory(input);
      let memoryId = '';
      const next = write(writeOptions, snapshot => {
        if (snapshot.memories.some(record => record.category === data.category && record.key === data.key)) {
          throw new MemoryError('DUPLICATE_MEMORY', '此偏好已存在，请明确编辑原条目');
        }
        memoryId = id();
        if (snapshot.memories.some(record => record.id === memoryId)) throw new MemoryError('DUPLICATE_MEMORY', '偏好 ID 重复');
        const createdAt = validateMemoryTimestamp(now());
        const record = validateMemoryRecord({ ...data, enabled: data.enabled ?? true, id: memoryId, createdAt, updatedAt: createdAt });
        return { ...snapshot, memories: [...snapshot.memories, record] };
      });
      return find(next, memoryId);
    },
    updateMemory: update,
    deleteMemory: (memoryId, writeOptions) => {
      validateMemoryId(memoryId);
      write(writeOptions, snapshot => {
        find(snapshot, memoryId);
        return { ...snapshot, memories: snapshot.memories.filter(record => record.id !== memoryId) };
      });
    },
    disableMemory: (memoryId, writeOptions) => update(memoryId, { source: 'user_confirmed', enabled: false }, writeOptions),
    setMemoryEnabled: (enabled, writeOptions) => {
      if (typeof enabled !== 'boolean') throw new MemoryError('INVALID_INPUT', 'Memory 开关必须为布尔值');
      return write(writeOptions, snapshot => ({ ...snapshot, enabled }));
    },
    restoreMemories: (value, writeOptions) => {
      const restored = validateMemorySnapshot(value);
      const confirmed = validateMemoryWriteOptions(writeOptions);
      return store.transact(confirmed.expectedVersion, current => {
        const snapshot = validateMemorySnapshot(current);
        if (snapshot.revision === Number.MAX_SAFE_INTEGER) throw new MemoryError('INVALID_INPUT', '偏好版本已超出范围');
        const generation = id();
        if (generation === snapshot.generation || generation === restored.generation) throw new MemoryError('INVALID_INPUT', '恢复需要新的存储生命周期 ID');
        return validateMemorySnapshot({ ...restored, enabled: false, generation, revision: snapshot.revision + 1 });
      });
    },
  } satisfies MemoryService);
}

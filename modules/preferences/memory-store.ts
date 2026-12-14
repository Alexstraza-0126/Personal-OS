import { MemoryError } from './types';
import type { MemorySnapshot, MemoryStore, MemoryVersion } from './types';
import { emptyMemorySnapshot, validateMemorySnapshot, validateMemoryVersion } from './memory-validation';

export const MEMORY_DOCUMENT_KEY = 'preferenceMemory';
/** Inject PersonalOsStore.db in a trusted desktop host; this module never opens a database. */
export type MemoryDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    get: (...params: string[]) => unknown;
    run: (...params: string[]) => unknown;
  };
};

function storageError(error: unknown): never {
  if (error instanceof MemoryError) throw error;
  throw new MemoryError('STORAGE_ERROR', '偏好存储操作失败，未确认保存成功');
}

export function createSqliteMemoryStore(database: MemoryDatabase): MemoryStore {
  function read(): MemorySnapshot {
    let row: unknown;
    try { row = database.prepare('SELECT value FROM documents WHERE key=?').get(MEMORY_DOCUMENT_KEY); }
    catch (error) { return storageError(error); }
    if (row === undefined) return emptyMemorySnapshot();
    try {
      const raw = (row as { value: unknown })?.value;
      if (typeof raw !== 'string' || raw.length > 32768) throw new Error('Invalid saved document');
      return validateMemorySnapshot(JSON.parse(raw));
    } catch { throw new MemoryError('CORRUPT_STORAGE', '偏好存储内容无效，未重置或覆盖原数据'); }
  }

  function transact(expected: MemoryVersion, change: (current: MemorySnapshot) => MemorySnapshot): MemorySnapshot {
    const expectedVersion = validateMemoryVersion(expected);
    let started = false;
    try {
      database.exec('BEGIN IMMEDIATE'); started = true;
      const current = read();
      if (current.generation !== expectedVersion.generation || current.revision !== expectedVersion.revision) {
        throw new MemoryError('VERSION_CONFLICT', '偏好已变化，请重新读取并核对后保存');
      }
      const next = validateMemorySnapshot(change(current));
      if (next.generation === null || next.revision !== current.revision + 1) {
        throw new MemoryError('INVALID_INPUT', '偏好写入必须生成新的有效版本');
      }
      database.prepare('INSERT INTO documents(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run(MEMORY_DOCUMENT_KEY, JSON.stringify(next));
      database.exec('COMMIT'); started = false;
      return next;
    } catch (error) {
      if (started) {
        try { database.exec('ROLLBACK'); }
        catch { throw new MemoryError('STORAGE_ERROR', '偏好事务回滚失败，请重新打开存储后检查'); }
      }
      return storageError(error);
    }
  }

  return Object.freeze({ read, transact });
}

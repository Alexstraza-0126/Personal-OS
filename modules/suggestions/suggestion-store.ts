import { SuggestionError } from './types';
import type { SuggestionSnapshot, SuggestionStore, SuggestionVersion } from './types';
import { emptySuggestionSnapshot, validateSuggestionSnapshot, validateSuggestionVersion } from './suggestion-validation';

export const SUGGESTION_DOCUMENT_KEY = 'proactiveSuggestions';
export const MAX_SUGGESTION_DOCUMENT_LENGTH = 1048576;
/** Inject the existing desktop connection; no database opening or schema creation. */
export type SuggestionDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => { get: (...params: string[]) => unknown; run: (...params: string[]) => unknown };
};
function storageError(error: unknown): never {
  if (error instanceof SuggestionError) throw error;
  throw new SuggestionError('STORAGE_ERROR', '主动辅助存储操作失败，未确认保存成功');
}
export function createSqliteSuggestionStore(database: SuggestionDatabase): SuggestionStore {
  function read(): SuggestionSnapshot {
    let row: unknown;
    try { row = database.prepare('SELECT value FROM documents WHERE key=?').get(SUGGESTION_DOCUMENT_KEY); }
    catch (error) { return storageError(error); }
    if (row === undefined) return emptySuggestionSnapshot();
    try {
      const raw = (row as { value: unknown })?.value;
      if (typeof raw !== 'string' || raw.length > MAX_SUGGESTION_DOCUMENT_LENGTH) throw new Error('Invalid saved document');
      return validateSuggestionSnapshot(JSON.parse(raw));
    } catch { throw new SuggestionError('CORRUPT_STORAGE', '主动辅助存储内容无效，未重置或覆盖原数据'); }
  }
  function transact(expected: SuggestionVersion, change: (current: SuggestionSnapshot) => SuggestionSnapshot): SuggestionSnapshot {
    const version = validateSuggestionVersion(expected);
    let started = false;
    try {
      database.exec('BEGIN IMMEDIATE'); started = true;
      const current = read();
      if (current.generation !== version.generation || current.revision !== version.revision) {
        throw new SuggestionError('VERSION_CONFLICT', '主动辅助记录已变化，请重新读取后操作');
      }
      const next = validateSuggestionSnapshot(change(current)), raw = JSON.stringify(next);
      if (raw !== JSON.stringify(current)) {
        if (next.generation === null || (current.generation !== null && next.generation !== current.generation)
          || next.revision !== current.revision + 1 || next.lastMutationAt === null
          || (current.lastMutationAt !== null && next.lastMutationAt < current.lastMutationAt)) {
          throw new SuggestionError('INVALID_INPUT', '主动辅助写入必须推进有效版本并保持存储生命周期');
        }
        if (raw.length > MAX_SUGGESTION_DOCUMENT_LENGTH) throw new SuggestionError('CAPACITY_REACHED', '主动辅助记录达到存储上限');
        database.prepare('INSERT INTO documents(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
          .run(SUGGESTION_DOCUMENT_KEY, raw);
      }
      database.exec('COMMIT'); started = false;
      return next;
    } catch (error) {
      if (started) {
        try { database.exec('ROLLBACK'); }
        catch { throw new SuggestionError('STORAGE_ERROR', '主动辅助事务回滚失败，请重新打开存储后检查'); }
      }
      return storageError(error);
    }
  }
  return Object.freeze({ read, transact });
}

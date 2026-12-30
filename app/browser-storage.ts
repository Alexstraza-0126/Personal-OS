import { persistSnapshot } from '../lib/persistence';

export const BROWSER_BACKUP_DOMAINS = [
  'events',
  'meals',
  'nutritionGoals',
  'materialCollections',
  'reviews',
  'tasks',
  'workouts',
  'health',
  'bodyProfile',
] as const;

export type BrowserBackupDomain = (typeof BROWSER_BACKUP_DOMAINS)[number];
export type BrowserBackupPatch = Record<BrowserBackupDomain, unknown>;
export type BrowserStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function getBrowserStorage(): BrowserStorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveRequiredStorage(storage?: BrowserStorageLike | null): BrowserStorageLike {
  if (storage !== undefined) {
    if (!storage) throw new Error('本地存储不可用');
    return storage;
  }
  if (typeof window === 'undefined') throw new Error('本地存储不可用');
  const target = window.localStorage;
  if (!target) throw new Error('本地存储不可用');
  return target;
}

export function safeReadStorage(key: string, fallback: string): string;
export function safeReadStorage(key: string, fallback: null): string | null;
export function safeReadStorage(key: string, fallback: string | null = ''): string | null {
  const storage = getBrowserStorage();
  if (!storage) return fallback;
  try {
    const value = storage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

export function safeWriteStorage(key: string, value: string): boolean {
  const storage = getBrowserStorage();
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeRemoveStorage(key: string): boolean {
  const storage = getBrowserStorage();
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export type BrowserBackupRollbackErrorCode = 'CONCURRENT_STORAGE_CHANGE' | 'ROLLBACK_INCOMPLETE';

export class BrowserBackupRollbackError extends Error {
  readonly code: BrowserBackupRollbackErrorCode;
  readonly preservedKeys: readonly string[];
  readonly failedKeys: readonly string[];

  constructor(
    message: string,
    options: {
      code: BrowserBackupRollbackErrorCode;
      preservedKeys: readonly string[];
      failedKeys: readonly string[];
      cause?: unknown;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = 'BrowserBackupRollbackError';
    this.code = options.code;
    this.preservedKeys = [...options.preservedKeys];
    this.failedKeys = [...options.failedKeys];
  }
}

interface WrittenStorageEntry {
  key: string;
  previousValue: string | null;
  writtenValue: string;
}

interface RollbackOutcome {
  preservedKeys: string[];
  failedKeys: string[];
}

function rollbackStorageEntries(
  target: BrowserStorageLike,
  writtenEntries: ReadonlyArray<WrittenStorageEntry>,
): RollbackOutcome {
  // Pass 1 removes newly-created keys and restores keys that grew, freeing quota
  // before Pass 2 restores any keys that shrank during the failed write.
  // Only keys whose current value still matches what this import wrote are rolled back;
  // values modified concurrently by another window are preserved as-is.
  const preservedSet = new Set<string>();
  const failedSet = new Set<string>();
  const deferred: WrittenStorageEntry[] = [];

  for (let index = writtenEntries.length - 1; index >= 0; index -= 1) {
    const entry = writtenEntries[index];
    const { key: storageKey, previousValue, writtenValue } = entry;
    try {
      const currentValue = target.getItem(storageKey);
      if (currentValue !== writtenValue) {
        preservedSet.add(storageKey);
        continue;
      }
      if (previousValue === writtenValue) continue;
      if (previousValue === null) {
        target.removeItem(storageKey);
      } else if (previousValue.length <= currentValue.length) {
        target.setItem(storageKey, previousValue);
      } else {
        deferred.push(entry);
      }
    } catch {
      failedSet.add(storageKey);
    }
  }

  for (const { key: storageKey, previousValue, writtenValue } of deferred) {
    if (previousValue === null) continue;
    try {
      const currentValue = target.getItem(storageKey);
      if (currentValue !== writtenValue) {
        preservedSet.add(storageKey);
        continue;
      }
      if (currentValue !== previousValue) {
        target.setItem(storageKey, previousValue);
      }
    } catch {
      failedSet.add(storageKey);
    }
  }

  return {
    preservedKeys: writtenEntries.map((entry) => entry.key).filter((key) => preservedSet.has(key)),
    failedKeys: writtenEntries.map((entry) => entry.key).filter((key) => failedSet.has(key)),
  };
}

function buildRollbackError(
  originalError: unknown,
  outcome: RollbackOutcome,
): BrowserBackupRollbackError {
  const reason =
    originalError instanceof Error
      ? originalError.message.trim()
      : typeof originalError === 'string'
        ? originalError.trim()
        : '';
  const suffix = reason ? `（${reason}）` : '';
  if (outcome.preservedKeys.length > 0 && outcome.failedKeys.length > 0) {
    return new BrowserBackupRollbackError(
      `导入未完成：检测到其他窗口保存了更新的数据，已保留这些最新保存，且部分项未能自动回滚，请刷新并重新核对当前数据${suffix}`,
      {
        code: 'CONCURRENT_STORAGE_CHANGE',
        preservedKeys: outcome.preservedKeys,
        failedKeys: outcome.failedKeys,
        cause: originalError,
      },
    );
  }
  if (outcome.preservedKeys.length > 0) {
    return new BrowserBackupRollbackError(
      `导入未完成：检测到其他窗口保存了更新的数据，已保留这些最新保存，请刷新并重新核对当前数据${suffix}`,
      {
        code: 'CONCURRENT_STORAGE_CHANGE',
        preservedKeys: outcome.preservedKeys,
        failedKeys: outcome.failedKeys,
        cause: originalError,
      },
    );
  }
  return new BrowserBackupRollbackError(
    `导入失败且部分本地数据未能自动回滚，请刷新并重新核对当前数据${suffix}`,
    {
      code: 'ROLLBACK_INCOMPLETE',
      preservedKeys: outcome.preservedKeys,
      failedKeys: outcome.failedKeys,
      cause: originalError,
    },
  );
}

export async function commitBrowserBackup(
  patch: BrowserBackupPatch,
  options?: {
    storage?: BrowserStorageLike | null;
    afterWrite?: () => Promise<unknown>;
  },
): Promise<void> {
  const target = resolveRequiredStorage(options && 'storage' in options ? options.storage : undefined);
  const ordered: Record<string, unknown> = {};
  for (const domain of BROWSER_BACKUP_DOMAINS) {
    if (!Object.hasOwn(patch, domain) || patch[domain] === undefined) {
      throw new Error(`缺少备份字段：${domain}`);
    }
    ordered[domain] = patch[domain];
  }
  const writtenEntries: WrittenStorageEntry[] = [];
  const entryByKey = new Map<string, WrittenStorageEntry>();
  const trackedStorage: Pick<Storage, 'setItem'> = {
    setItem(storageKey, value) {
      const writtenValue = String(value);
      const existing = entryByKey.get(storageKey);
      const previousValue = existing ? existing.previousValue : target.getItem(storageKey);
      target.setItem(storageKey, writtenValue);
      if (existing) {
        existing.writtenValue = writtenValue;
      } else {
        const entry: WrittenStorageEntry = {
          key: storageKey,
          previousValue,
          writtenValue,
        };
        entryByKey.set(storageKey, entry);
        writtenEntries.push(entry);
      }
    },
  };
  try {
    await persistSnapshot(ordered, undefined, trackedStorage);
    if (options?.afterWrite) await options.afterWrite();
  } catch (error) {
    const rollback = rollbackStorageEntries(target, writtenEntries);
    if (rollback.preservedKeys.length > 0 || rollback.failedKeys.length > 0) {
      throw buildRollbackError(error, rollback);
    }
    throw error;
  }
}

export function persistBrowserBackup(
  storage: BrowserStorageLike | null,
  patch: BrowserBackupPatch,
): Promise<void> {
  return commitBrowserBackup(patch, { storage });
}

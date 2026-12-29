import { persistSnapshot } from '../../lib/persistence';
import { createLocalToolsPort, type ToolsPort, type ToolsValues } from '../../modules/personal-tools';

const localKeys = { milestones: 'qishi-milestones', picker: 'qishi-picker' } as const;

function browserStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const storage: Storage | null = localStorage;
    return storage && typeof storage.getItem === 'function' ? storage : null;
  } catch {
    return null;
  }
}

function safeReadJson(key: string): unknown {
  const storage = browserStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) as unknown : null;
  } catch {
    return null;
  }
}

function readBrowserTools() {
  return {
    milestones: safeReadJson(localKeys.milestones),
    picker: safeReadJson(localKeys.picker),
  };
}

function browserLocks(): LockManager | null {
  try {
    if (typeof navigator === 'undefined') return null;
    const nav: Navigator | null = navigator;
    return nav && nav.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
  } catch {
    return null;
  }
}

async function serializeBrowserTools<T>(callback: () => Promise<T>): Promise<T> {
  const locks = browserLocks();
  if (!locks) return await callback();
  let entered = false;
  try {
    return await locks.request('qishi-personal-tools', async () => {
      entered = true;
      return await callback();
    });
  } catch (error) {
    if (entered) throw error;
    return await callback();
  }
}

function browserWindow(): Window | null {
  try {
    if (typeof window === 'undefined') return null;
    const target: Window | null = window;
    return target && typeof target.addEventListener === 'function' ? target : null;
  } catch {
    return null;
  }
}

async function commitBrowserTools(patch: Partial<ToolsValues>) {
  const storage = browserStorage();
  if (!storage || typeof storage.setItem !== 'function') throw new Error('本地存储不可用');
  const previous = Object.entries(localKeys).filter(([key]) => Object.hasOwn(patch, key))
    .map(([, key]) => [key, storage.getItem(key)] as const);
  try { await persistSnapshot(patch, undefined, storage); }
  catch (error) {
    for (const [key, value] of previous) {
      try {
        if (storage.getItem(key) === value) continue;
        if (value === null) storage.removeItem(key);
        else storage.setItem(key, value);
      } catch { /* Re-read storage; this backend has no multi-key transaction. */ }
    }
    throw error;
  }
}

export function browserToolsPort(): ToolsPort {
  return createLocalToolsPort(readBrowserTools(), commitBrowserTools, {
    readStorage: readBrowserTools,
    serialize: serializeBrowserTools,
    watch: listener => {
      const target = browserWindow();
      if (!target) return () => {};
      const change = (event: StorageEvent) => {
        if (event.key === null || Object.values(localKeys).some(key => key === event.key)) listener();
      };
      try {
        target.addEventListener('storage', change);
      } catch {
        return () => {};
      }
      return () => {
        try {
          if (typeof target.removeEventListener === 'function') target.removeEventListener('storage', change);
        } catch { /* Ignore teardown errors in restricted environments. */ }
      };
    },
  });
}

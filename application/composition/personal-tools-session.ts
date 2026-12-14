import { persistSnapshot } from '../../lib/persistence';
import { createLocalToolsPort, type ToolsPort, type ToolsValues } from '../../modules/personal-tools';

const localKeys = { milestones: 'qishi-milestones', picker: 'qishi-picker' } as const;
function readBrowserTools() {
  return {
    milestones: JSON.parse(localStorage.getItem(localKeys.milestones) || 'null') as unknown,
    picker: JSON.parse(localStorage.getItem(localKeys.picker) || 'null') as unknown,
  };
}

async function commitBrowserTools(patch: Partial<ToolsValues>) {
  const previous = Object.entries(localKeys).filter(([key]) => Object.hasOwn(patch, key))
    .map(([, key]) => [key, localStorage.getItem(key)] as const);
  try { await persistSnapshot(patch); }
  catch (error) {
    for (const [key, value] of previous) {
      try {
        if (localStorage.getItem(key) === value) continue;
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      } catch { /* Re-read storage; this backend has no multi-key transaction. */ }
    }
    throw error;
  }
}

export function browserToolsPort(): ToolsPort {
  return createLocalToolsPort(readBrowserTools(), commitBrowserTools, {
    readStorage: readBrowserTools,
    serialize: async callback => navigator.locks ? await navigator.locks.request('qishi-personal-tools', callback) : await callback(),
    watch: listener => {
      const change = (event: StorageEvent) => {
        if (event.key === null || Object.values(localKeys).some(key => key === event.key)) listener();
      };
      window.addEventListener('storage', change);
      return () => window.removeEventListener('storage', change);
    },
  });
}

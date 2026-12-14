import type { ToolsChange, ToolsPort, ToolsRequest, ToolsResult, ToolsSnapshot, ToolsValues } from './contracts';
import { actionForError, applyToolsCommand, keysForCommand, PersonalToolsError, readToolsValues, toolKeys } from './service';

export function createLocalToolsPort(
  initial: { milestones?: unknown; picker?: unknown },
  commit: (patch: Partial<ToolsValues>) => Promise<unknown>,
  options?: {
    readStorage: () => { milestones?: unknown; picker?: unknown };
    serialize: <T>(callback: () => Promise<T>) => Promise<T>;
    watch: (listener: () => void) => () => void;
  },
): ToolsPort {
  let current = readToolsValues(initial);
  let seq = 0;
  const versions = { milestones: 0, picker: 0 };
  const generation = crypto.randomUUID();
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(change: ToolsChange) => void>();

  function apply(next: ToolsValues) {
    const keys = toolKeys.filter(key => JSON.stringify(current[key]) !== JSON.stringify(next[key]));
    current = next;
    if (keys.length) {
      seq++;
      for (const key of keys) versions[key]++;
    }
    return keys;
  }
  function notify(keys: ToolsChange['keys']) {
    if (!keys.length) return;
    for (const listener of listeners) {
      try { listener({ generation, seq, keys }); }
      catch { /* A reader callback must not change the outcome of a completed write. */ }
    }
  }
  function fromStorage() {
    if (options) apply(readToolsValues(options.readStorage()));
  }
  function snapshot(): ToolsSnapshot {
    return {
      generation, seq, ownedKeys: [...toolKeys], values: structuredClone(current),
      revisions: { milestones: String(versions.milestones), picker: String(versions.picker) },
    };
  }
  async function execute(request: ToolsRequest): Promise<ToolsResult> {
    try {
      fromStorage();
      const basis = snapshot();
      if (request.generation !== generation) throw new PersonalToolsError('OWNER_CHANGED', '工具档案已重新打开');
      if (keysForCommand(request.command).some(key => request.revisions[key] !== basis.revisions[key])) {
        throw new PersonalToolsError('VERSION_CONFLICT', '数据已更新。草稿已保留，请核对后重试');
      }
      const patch = applyToolsCommand(current, request.command, prefix => `${prefix}_${crypto.randomUUID()}`);
      await commit(patch);
      notify(apply({ ...current, ...patch }));
      return { ok: true, snapshot: snapshot() };
    } catch (error) {
      const known = error instanceof PersonalToolsError;
      const code = known ? error.code : 'STORAGE_ERROR';
      return { ok: false, error: { requestId: request.commandId, code, retryAction: actionForError(code),
        message: known ? error.message : '保存失败，草稿已保留，请重试' } };
    }
  }
  return {
    read: async () => { await queue.catch(() => {}); fromStorage(); return snapshot(); },
    execute: request => {
      const pending = queue.catch(() => {}).then(() => options ? options.serialize(() => execute(request)) : execute(request));
      queue = pending;
      return pending;
    },
    subscribe: listener => {
      listeners.add(listener);
      const remove = options?.watch(() => listener({ generation, seq, keys: [...toolKeys] }));
      return () => { listeners.delete(listener); remove?.(); };
    },
  };
}

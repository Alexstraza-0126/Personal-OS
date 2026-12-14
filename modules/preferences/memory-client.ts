import { MemoryError } from './types';
import type { CreateMemoryInput, MemoryErrorCode, MemorySnapshot, MemoryWriteOptions, UpdateMemoryInput } from './types';
import { validateMemorySnapshot } from './memory-validation';

export type MemoryCommandResult = Readonly<{ ok: true; snapshot: MemorySnapshot }>
  | Readonly<{ ok: false; error: Readonly<{ code: MemoryErrorCode; message: string }> }>;
/** Renderer capability only; no database, generic SQL or restore commands are exposed. */
export type MemoryDesktopApi = Readonly<{
  getSnapshot: () => Promise<MemoryCommandResult>;
  createMemory: (input: CreateMemoryInput, options: MemoryWriteOptions) => Promise<MemoryCommandResult>;
  updateMemory: (id: string, input: UpdateMemoryInput, options: MemoryWriteOptions) => Promise<MemoryCommandResult>;
  deleteMemory: (id: string, options: MemoryWriteOptions) => Promise<MemoryCommandResult>;
  disableMemory: (id: string, options: MemoryWriteOptions) => Promise<MemoryCommandResult>;
  setMemoryEnabled: (enabled: boolean, options: MemoryWriteOptions) => Promise<MemoryCommandResult>;
}>;

async function snapshot(result: Promise<MemoryCommandResult>): Promise<MemorySnapshot> {
  const response = await result;
  if (!response.ok) throw new MemoryError(response.error.code, response.error.message);
  return validateMemorySnapshot(response.snapshot);
}

/** UI application service delegates all persistence to the trusted desktop Core. */
export function createMemoryClient(api: MemoryDesktopApi) {
  return Object.freeze({
    getSnapshot: () => snapshot(api.getSnapshot()),
    createMemory: (input: CreateMemoryInput, options: MemoryWriteOptions) => snapshot(api.createMemory(input, options)),
    updateMemory: (id: string, input: UpdateMemoryInput, options: MemoryWriteOptions) => snapshot(api.updateMemory(id, input, options)),
    deleteMemory: (id: string, options: MemoryWriteOptions) => snapshot(api.deleteMemory(id, options)),
    disableMemory: (id: string, options: MemoryWriteOptions) => snapshot(api.disableMemory(id, options)),
    setMemoryEnabled: (enabled: boolean, options: MemoryWriteOptions) => snapshot(api.setMemoryEnabled(enabled, options)),
  });
}

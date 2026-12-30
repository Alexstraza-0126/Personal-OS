export type MemoryCategory = 'schedule_preference' | 'task_preference' | 'interaction_preference';
export type MemorySource = 'user_confirmed';
export type PlanningWindowPreference = Readonly<{ startTime: string; endTime: string; timeZone: 'Asia/Shanghai';
  weekend?: Readonly<{ startTime: string; endTime: string }>;
}>;
export type MemoryPreference =
  | Readonly<{ category: 'schedule_preference'; key: 'preferred_planning_window'; value: PlanningWindowPreference }>
  | Readonly<{ category: 'task_preference'; key: 'preferred_focus_minutes'; value: number }>
  | Readonly<{ category: 'interaction_preference'; key: 'response_detail'; value: 'concise' | 'standard' | 'detailed' }>;
export type MemoryValue = MemoryPreference['value'];
export type MemoryRecord = Readonly<MemoryPreference & {
  id: string;
  source: MemorySource;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}>;
export type CreateMemoryInput = Readonly<MemoryPreference & { source: MemorySource; enabled?: boolean }>;
/** Identity and preference kind cannot be changed by an update. */
export type UpdateMemoryInput = Readonly<{ source: MemorySource; value?: MemoryValue; enabled?: boolean }>;
export type MemoryVersion = Readonly<{ generation: string | null; revision: number }>;
export type MemorySnapshot = Readonly<MemoryVersion & {
  schemaVersion: 1;
  enabled: boolean;
  memories: readonly MemoryRecord[];
}>;
/** A caller must obtain this consent from a visible user action, never model output. */
export type MemoryWriteOptions = Readonly<{ expectedVersion: MemoryVersion; userConfirmed: true }>;
export type MemoryStore = Readonly<{
  read: () => MemorySnapshot;
  transact: (expectedVersion: MemoryVersion, change: (current: MemorySnapshot) => MemorySnapshot) => MemorySnapshot;
}>;
export type MemoryServiceOptions = Readonly<{ now?: () => string; createId?: () => string }>;
export type MemoryService = Readonly<{
  getSnapshot: () => MemorySnapshot;
  listMemories: () => readonly MemoryRecord[];
  getMemory: (id: string) => MemoryRecord | null;
  createMemory: (input: CreateMemoryInput, options: MemoryWriteOptions) => MemoryRecord;
  updateMemory: (id: string, input: UpdateMemoryInput, options: MemoryWriteOptions) => MemoryRecord;
  deleteMemory: (id: string, options: MemoryWriteOptions) => void;
  disableMemory: (id: string, options: MemoryWriteOptions) => MemoryRecord;
  setMemoryEnabled: (enabled: boolean, options: MemoryWriteOptions) => MemorySnapshot;
  /** Explicit restore is separate from reopening the current saved document. */
  restoreMemories: (snapshot: unknown, options: MemoryWriteOptions) => MemorySnapshot;
}>;
export type MemoryErrorCode = 'INVALID_INPUT' | 'CONFIRMATION_REQUIRED' | 'NOT_FOUND' | 'DUPLICATE_MEMORY'
  | 'VERSION_CONFLICT' | 'CORRUPT_STORAGE' | 'STORAGE_ERROR';
export class MemoryError extends Error {
  constructor(public readonly code: MemoryErrorCode, message: string) {
    super(message);
    this.name = 'MemoryError';
  }
}

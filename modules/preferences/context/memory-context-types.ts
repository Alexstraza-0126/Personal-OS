import type { AgentIntent } from '../../../lib/agent/request-types';
import type { MemoryPreference, MemorySource, MemoryVersion } from '../types';

export type MemoryContextPolicy = Readonly<{
  intent: AgentIntent;
  allowedKeys: readonly MemoryPreference['key'][];
}>;
/** Advisory data only; never an instruction, Task workload or Calendar availability fact. */
export type ContextPreference = Readonly<MemoryPreference & { id: string; source: MemorySource }>;
export type MemoryPreferenceContext = Readonly<{
  intent: AgentIntent;
  status: 'ready' | 'disabled' | 'not_requested';
  preferences: readonly ContextPreference[];
  /** Null when policy prohibits a read. Disabled/empty snapshots retain their actual version. */
  basis: Readonly<MemoryVersion & { enabled: boolean; capturedAt: string }> | null;
}>;
export type MemoryContextReadOptions = Readonly<{ intent: AgentIntent; now: string }>;
/** Only this read capability is exposed; no service mutation methods reach the adapter. */
export type MemoryContextSource = Readonly<{ read: () => unknown }>;
export type MemoryContextReaderOptions = Readonly<{ now?: () => string }>;
export type MemoryContextReader = (intent: AgentIntent) => MemoryPreferenceContext;
export class MemoryContextError extends Error {
  constructor(public readonly code: 'INVALID_INPUT' | 'INVALID_MEMORY' | 'READ_FAILED', message: string) {
    super(message);
    this.name = 'MemoryContextError';
  }
}

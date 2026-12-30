import type { CalendarContext, TaskContext } from '../../../lib/agent/context-types';
import type { Suggestion, SuggestionPolicyUpdate, SuggestionSnapshot, SuggestionUserWriteOptions } from '../types';
export type LinkedScheduleWarning = Readonly<{
  taskId: string; title: string; deadline: string; reason: 'late' | 'incomplete';
}>;
export type SuggestionCheckSummary = Readonly<{ linkedWarnings?: readonly LinkedScheduleWarning[]; status: 'completed' | 'disabled' | 'error'; createdCount: number; invalidatedCount: number; message: string; explanation?: string; errorCode?: string }>;

export type ProactivePlanningDraft = Readonly<{ prompt: string; taskId: string | null }>;
export type ProactiveBusinessContext = Readonly<{ tasks: TaskContext | null; calendar: CalendarContext | null }>;
export type ProactiveFactReader = (suggestion: Suggestion, now: string) => ProactiveBusinessContext;
export type ProactiveResponse = Readonly<{ ok: true; snapshot: SuggestionSnapshot; draft?: ProactivePlanningDraft; check?: SuggestionCheckSummary }>
  | Readonly<{ ok: false; error: Readonly<{ code: string; message: string }> }>;
/** No detector creation, business writes, arbitrary SQL or executable actions. */
export type ProactiveDesktopApi = Readonly<{
  getSnapshot: () => Promise<ProactiveResponse>;
  refresh: (options: SuggestionUserWriteOptions) => Promise<ProactiveResponse>;
  checkSuggestions: (options: SuggestionUserWriteOptions) => Promise<ProactiveResponse>;
  updatePolicy: (input: SuggestionPolicyUpdate, options: SuggestionUserWriteOptions) => Promise<ProactiveResponse>;
  checkLate?: (options: SuggestionUserWriteOptions) => Promise<ProactiveResponse>;
  ignore: (id: string, options: SuggestionUserWriteOptions) => Promise<ProactiveResponse>;
  snooze: (id: string, until: string, options: SuggestionUserWriteOptions) => Promise<ProactiveResponse>;
  preparePlanning: (id: string, options: SuggestionUserWriteOptions) => Promise<ProactiveResponse>;
}>;

import type { KnowledgeAnswer, KnowledgeAnswerCitation } from '../agent/knowledge-agent';
import type { PlanningServiceResult } from '../planning/service/types';

export const roles = ['knowledge', 'tasks', 'planning', 'review', 'health'] as const;
export type Specialist = typeof roles[number];
export type Status = 'pending' | 'running' | 'waiting' | 'paused' | 'succeeded' | 'failed' | 'cancelled';
export type JobSpec = { id: string; role: Specialist; goal: string; dependsOn: string[] };
export const REDACTED_QUESTION_TEXT = '待用户补充信息';
export type Question = { questionId: string; text: string; jobId: string; redacted?: boolean };
export type RunSummary = {
  runId: string; revision: number; goal: string; status: Status; questions: Question[];
  jobs: { id: string; role: Specialist; status: Status }[];
};
export type RunView = RunSummary & {
  detail: string;
  citations?: KnowledgeAnswerCitation[];
  hasProposal: boolean;
};
export type RouteInput = {
  text: string; runs: RunSummary[]; targetId?: string; focusedRunId?: string;
  history: { role: 'user' | 'assistant'; text: string }[];
  now: string;
};
export type Control = 'PAUSE' | 'RESUME' | 'CANCEL' | 'QUERY';
export type Action =
  | { type: 'NEW'; goal: string; jobs: JobSpec[] }
  | { type: 'SUPPLEMENT'; runId: string; questionId: string; content: string }
  | { type: 'MODIFY' | 'FOLLOW_UP'; runId: string; content: string; jobs?: JobSpec[] }
  | { type: Control; runId: string }
  | { type: 'CHAT' | 'CLARIFY'; text: string };
export type Proposal = Extract<PlanningServiceResult, { status: 'proposal' }>;
export type JobInput = {
  role: Specialist; goal: string; updates: string[];
  // Only the runtime can mark a subtask as a factual lookup or a delegated preview.
  helper?: { requestedTool?: string };
  dependencies: { role: Specialist; text: string }[];
  signal: AbortSignal; onProgress: (message: string) => void;
};
export type JobResult =
  | { type: 'result'; text: string; knowledge?: KnowledgeAnswer; proposal?: Proposal }
  | { type: 'question'; text: string; needsLookup?: boolean }
  | { type: 'denied'; tool: string; eligible: Specialist[] }
  | { type: 'error'; text: string };

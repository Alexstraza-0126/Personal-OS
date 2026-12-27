import type { WorkoutSession } from './health';

export type LogRevision = { id: string; text: string; token: number };
export function isCurrentLog(revision: LogRevision, draft: WorkoutSession | null, token: number) {
  return revision.token === token && revision.id === draft?.id && revision.text === draft.rawLog;
}

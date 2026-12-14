/** Planned work and observed work have independent lifecycles. */
import type { TaskDraft } from '../desktop/task-domain.mjs';
export type TaskStatus = 'inbox' | 'ready' | 'in_progress' | 'blocked' | 'done' | 'cancelled';

export type TaskRecord = {
  id: string;
  title: string;
  status: TaskStatus;
  estimatedMinutes: number | null;
  remainingMinutes: number | null;
  dueAt: string | null;
  source: string;
  revision: number;
};

export type CalendarBlockRecord = {
  id: string;
  taskId: string | null;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  endDate?: string;
  startAt: string;
  endAt: string;
  timeZone: 'Asia/Shanghai';
  fixed: boolean;
  completed: boolean;
  revision: number;
};

export type ActivitySessionStatus = 'running' | 'paused' | 'completed' | 'interrupted' | 'cancelled';

export type ActivitySessionRecord = {
  id: string;
  taskId: string | null;
  blockId: string | null;
  status: ActivitySessionStatus;
  startedAt: string;
  endedAt: string | null;
  activeSeconds: number;
  source: string;
};

export type PlanAction = {
  type: 'upsert' | 'holiday' | 'remove_holiday';
  kind?: 'event' | 'travel';
  id?: string;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  endDate?: string;
  courseIds?: string[];
  note?: string;
};

export type HolidayAnnotation = {
  id: string; kind: 'holiday'; title: string; date: string; endDate: string;
  courseIds: string[]; note: string; source: 'user_confirmed'; status: 'active';
  createdAt: string; updatedAt: string;
  courseRefs: Array<{ occurrenceId: string; courseId: string; date: string; title: string; startTime: string; endTime: string }>;
};

export type PlanProposalRecord = {
  id: string;
  baseRevision: number;
  status: 'pending' | 'applied' | 'rejected';
  actions: PlanAction[];
  taskId: string | null;
  newTask?: TaskDraft | null;
  createdAt: string;
  expiresAt: string;
};

export type ProposalOverlapParty = {
  kind: 'proposal' | 'event' | 'course';
  id: string | null;
  actionIndex: number | null;
  title: string;
  startAt: string;
  endAt: string;
};
export type ProposalOverlap = {
  key: string;
  candidate: ProposalOverlapParty;
  occupied: ProposalOverlapParty;
  startAt: string;
  endAt: string;
};
export type ProposalOverlapConfirmation = {
  proposalId: string;
  baseRevision: number;
  selectionKey: string;
  conflictKeys: string[];
};
export type ProposalOverlapPreview = Omit<ProposalOverlapConfirmation, 'conflictKeys'> & { conflicts: ProposalOverlap[] };

export type DailyReviewFacts = {
  date: string;
  scheduledBlocks: number;
  completedBlocks: number;
  addedBlocks: number;
  planSource: 'snapshot' | 'reconstructed';
  capturedAt: string | null;
  confirmedTasks: number;
  focusSeconds: number;
  missingExecutionData: number;
};

export type DailyReviewRecord = {
  id: string;
  date: string;
  version: number;
  facts: DailyReviewFacts;
  narrative: string;
  createdAt: string;
};

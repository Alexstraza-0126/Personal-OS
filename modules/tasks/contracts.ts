import type { StudyTask } from './domain.mjs';

export type { StudyTask, TaskDraft, TaskKnowledgeSource } from './domain.mjs';
export type PendingTaskAction = { kind: 'complete' | 'deadline'; input: string; candidates: StudyTask[] };
export type TaskSnapshot = Readonly<{ revision: number; tasks: readonly StudyTask[] }>;
export type TasksReader = { read: () => Promise<TaskSnapshot> };
export type TaskScheduleRequest = Readonly<{ taskId: string }>;
export type TaskFilter = Readonly<{ id?: string; status?: StudyTask['status']; dueBefore?: string }>;
export type LinkedSchedule = Readonly<{
  id: string;
  taskId?: string | null;
  title: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  completed?: boolean;
}>;

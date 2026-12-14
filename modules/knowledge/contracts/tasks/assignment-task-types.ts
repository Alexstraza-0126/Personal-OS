import type {
  StudyTask,
  TaskDraft,
  TaskKnowledgeSource,
} from '../../../tasks/domain.mjs';
import type { CitationStatus } from '../citation/citation-types';

export interface AssignmentTaskPreparation {
  profileGeneration?: string;
  source: TaskKnowledgeSource;
  draft: TaskDraft;
  existingTasks: Pick<StudyTask, 'id' | 'title' | 'status'>[];
}
export interface AssignmentTaskRequest {
  profileGeneration?: string;
  source: TaskKnowledgeSource;
  draft: Pick<TaskDraft, 'title' | 'note' | 'dueAt' | 'priority'>;
  allowDuplicate: boolean;
  commandId?: string;
  issuedAt?: number;
}
export interface AssignmentTaskResult {
  created: boolean;
  task: StudyTask;
  tasks: StudyTask[];
  calendarRevision: number;
}
export interface TaskSourceResolution {
  valid: boolean;
  status: CitationStatus | 'unconfirmed_section' | 'rejected_section';
  reason?: string;
  file: { filename: string; path: string } | null;
  pageStart: number | null;
  pageEnd: number | null;
  sectionId: string;
  citationId: string;
}
export interface AssignmentTaskApi {
  prepare(sectionId: string): Promise<AssignmentTaskPreparation>;
  create(request: AssignmentTaskRequest): Promise<AssignmentTaskResult>;
  resolve(taskId: string): Promise<TaskSourceResolution>;
  open(
    taskId: string,
  ): Promise<
    TaskSourceResolution & { opened: boolean; pageJumpSupported: false }
  >;
}
export interface AssignmentTaskActions {
  api: AssignmentTaskApi;
  onCreate(request: AssignmentTaskRequest): Promise<AssignmentTaskResult>;
  onViewTask(id: string): void;
}

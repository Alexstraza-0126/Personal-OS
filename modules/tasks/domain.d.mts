import type { TaskStatus } from '../../lib/personal-os-model';
export interface TaskDraft { title:string; note?:string; source?:string; courseKey?:string; project?:string; dueAt?:string|null; priority?:'low'|'normal'|'high'; estimatedMinutes?:number|null }
export interface TaskKnowledgeSource {
  kind:'knowledge_assignment'; fileHash:string; documentId:string; sectionId:string; citationId:string;
  parserVersion:string; sectionFingerprint:string; pageStart:number; pageEnd:number;
  filename:string; courseId:string|null; courseName:string|null;
}
export interface StudyTask extends TaskDraft { id:string; note:string; source:string; status:TaskStatus|'scheduled'; createdAt:string; completedAt?:string; scheduledEventId?:string; knowledgeSource?:TaskKnowledgeSource }
export function normalizeTaskKnowledgeSource(value:unknown):TaskKnowledgeSource;
export function assignmentTaskKey(source:TaskKnowledgeSource):string;
export function normalizeTaskDraft(value:unknown): Required<TaskDraft>;
export function matchTaskGoal(input:string,tasks:readonly {id:string;title:string;status:string}[]):string[];
export function readNewTaskGoal(input:string,now:string):{draft:Required<TaskDraft>;planningGoal:string}|null;

export const ANALYSIS_VERSION = 'knowledge-profile-v1';
export const DOCUMENT_CATEGORIES = ['course_material', 'lecture_slide', 'note', 'assignment', 'solution', 'reference', 'exam', 'textbook', 'other', 'unknown'] as const;
export type DocumentCategory = typeof DOCUMENT_CATEGORIES[number];
export const DOCUMENT_CATEGORY_LABELS: Record<DocumentCategory, string> = {
  course_material: '课程资料', lecture_slide: '课件', note: '笔记', assignment: '作业', solution: '答案', reference: '参考资料', exam: '试卷', textbook: '教材', other: '其他', unknown: '未知',
};
export type AnalysisStatus = 'pending' | 'processing' | 'completed' | 'failed';
export interface KnowledgeCourse { id: string; name: string }
export interface DeterministicHints {
  categories: DocumentCategory[];
  folderNames: string[];
  filenameCourse: string | null;
  contentCourses: string[];
}
export interface DocumentAnalysisInput {
  filename: string; title: string; totalPages: number;
  hints: DeterministicHints; knownCourses: string[];
  sampledPages: number[]; sampledCharacters: number; partial: boolean;
  stage: 'initial' | 'expanded'; chunks: { pageNumber: number; text: string }[];
}
export interface DocumentAnalysisResult {
  category: DocumentCategory; confidence: number; courseName: string | null; subject: string | null;
  title: string; language: string; hasAssignment: boolean; hasSolution: boolean; hasExercises: boolean;
  assignmentCandidatePages: number[]; evidence: { pageNumber: number; quote: string }[];
}
export interface AiDocumentProfile extends DocumentAnalysisResult {
  fileHash: string; parserVersion: string; analysisVersion: string; analyzedAt: string;
}
export interface AnalyzerIdentity { key: string; model: string; service: string }
export interface DocumentAnalyzer {
  getIdentity(): Promise<AnalyzerIdentity>;
  analyzeDocument(input: DocumentAnalysisInput, identity: AnalyzerIdentity, signal: AbortSignal): Promise<{ result: unknown; model: string }>;
}
export interface DocumentProfileRecord {
  id: string; fileHash: string; parserVersion: string; analysisVersion: string; status: AnalysisStatus;
  profile: AiDocumentProfile | null; model: string; service: string; returnedModel: string | null;
  sampledPages: number[]; sampledCharacters: number; partial: boolean; passes: number;
  errorCode: string | null; errorMessage: string | null; updatedAt: string;
}
export interface ProfileOverride { category: DocumentCategory | null; courseName: string | null; updatedAt: string }
export interface ProfileOverrideChange { fileHash: string; value: { category: DocumentCategory | null; courseName: string | null } }
export type CourseAssociationSource = 'existing' | 'folder' | 'filename' | 'content' | 'ai' | 'user' | 'none';
export interface CourseAssociation { courseName: string | null; courseId: string | null; source: CourseAssociationSource; match?: 'title_stem' }
export interface KnowledgeProfileView {
  analysis: DocumentProfileRecord | null; override: ProfileOverride | null; category: DocumentCategory | null;
  classificationSource: 'ai' | 'user' | null; course: CourseAssociation;
}
export interface AnalysisBatchRequest { folderId?: string; limit?: number }
export interface AnalysisBatchResult { queued: number; remaining: number; skipped: number; errors: string[] }
export class AnalysisError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'AnalysisError'; }
}
export function isDocumentCategory(value: unknown): value is DocumentCategory { return typeof value === 'string' && DOCUMENT_CATEGORIES.includes(value as DocumentCategory); }
export function hasControlText(value: string) { return Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127); }

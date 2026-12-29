import type { DocumentCategory, CourseAssociation } from '../analysis/analysis-types';
import type { AssignmentSectionStatus, AssignmentSectionType } from '../assignment/assignment-types';
export interface ExplorerSource { key: string; folderId: string; directoryKey: string; path: string; name: string }
export interface ExplorerAssignment { id: string; sectionType: AssignmentSectionType; status: AssignmentSectionStatus; pageStart: number; pageEnd: number; location: string }
export interface ExplorerNode {
  folderId: string; key: string; parentKey: string; path: string; name: string;
  kind: 'directory' | 'file'; hash: string | null; extension: string; size: number; modifiedAt: string; missing: boolean;
  recognizedHash: string | null;
}
export interface ExplorerFile extends ExplorerNode {
  category: DocumentCategory; categorySource: 'user' | 'ai' | 'rule'; course: CourseAssociation;
  status: 'ready' | 'pending' | 'processing' | 'failed' | 'unsupported' | 'missing';
  failure?: { code: string; reason: string };
  assignmentCount: number; hasAssignment: boolean;
  assignmentLocations: ExplorerAssignment[];
  source: ExplorerSource;
  needsReview: boolean; reviewReasons: string[]; confidence: number | null;
}
export interface ExplorerQuery {
  folderId: string; directoryKey?: string; query?: string; category?: string; course?: string;
  sort?: 'name' | 'extension' | 'course' | 'size' | 'modifiedAt' | 'status'; direction?: 'asc' | 'desc'; limit?: number; offset?: number;
  sourceKey?: string; pendingOnly?: boolean; failedOnly?: boolean;
}
export interface ExplorerResult {
  entries: ExplorerFile[]; total: number;
  groups: { course: string; total: number; categories: { category: string; count: number }[]; sources: { source: ExplorerSource; total: number; categories: { category: string; count: number }[] }[] }[];
  reviewCount: number;
  summary: { files: number; types: Record<string, number>; recognized: number; pending: number; failed: number; unsupported: number; missing: number };
  recognition: { running: boolean; processed: number; total: number };
}

import type { KnowledgeContextRequest, KnowledgeContextResult, KnowledgeToolRequest, KnowledgeToolResult } from './retrieval';
import type { DocumentContent, DocumentStatus } from './parser/document-types';
import type { ClassificationRecord, ClassificationReview, ClassificationView, KnowledgeCategory } from './classification/classification-types';
import type { SearchLocation, KnowledgeSearchIndexInfo, KnowledgeSearchQuery, KnowledgeSearchResult, KnowledgeSourceInfo } from './search/search-types';
import type { CitationOpenResult, CitationResolution, CitationValidation, KnowledgeCitation, KnowledgeCitationSource } from './citation/citation-types';
import type { AnalysisBatchRequest, AnalysisBatchResult, DocumentCategory, DocumentProfileRecord, KnowledgeCourse, KnowledgeProfileView, ProfileOverride } from './analysis/analysis-types';
import type { AssignmentPageCandidate, AssignmentSection, SectionValidation } from './assignment/assignment-types';
import type { ExplorerNode, ExplorerQuery, ExplorerResult } from './explorer/explorer-types';

export type KnowledgeFileType = 'unknown' | 'pdf' | 'docx' | 'pptx' | 'txt' | 'markdown';

export interface KnowledgeLocation {
  path: string;
  filename: string;
  extension: string;
  size: number;
  createdAt: string;
  modifiedAt: string;
  sourceFolderId: string;
}

/** One content identity can have several physical locations. No file bytes are persisted. */
export interface KnowledgeFile extends KnowledgeLocation {
  id: string;
  hash: string;
  indexedAt: string;
  locations: KnowledgeLocation[];
  document?: DocumentStatus | null;
  classification?: ClassificationView;
  profile?: KnowledgeProfileView;
  assignmentSections?: AssignmentSection[];
}

export interface KnowledgeFolder {
  id: string;
  path: string;
  enabled: boolean;
  createdAt: string;
  lastScanTime: string | null;
  fileCount: number;
  locationCount: number;
}

export interface KnowledgeScanResult {
  folder: KnowledgeFolder;
  scannedFiles: number;
  skippedLinks: number;
}

export interface KnowledgeFileQuery {
  query?: string;
  folderId?: string;
  limit?: number;
  offset?: number;
}

export interface KnowledgeFilePage {
  files: KnowledgeFile[];
  total: number;
}

/** Read and source-resolution capabilities used outside the library UI. */
export type KnowledgeLookup = Pick<KnowledgeDesktopApi, 'listFiles' | 'searchFiles' | 'searchDocuments'
  | 'getDocumentProfile' | 'checkDocumentSource' | 'resolveCitation' | 'validateCitation' | 'openCitation'
  | 'getAssignmentSections' | 'listKnowledgeCourses'>;

/** The renderer cannot pass arbitrary paths: adding a folder always uses the native chooser. */
export interface KnowledgeDesktopApi {
  knowledgeTool(request: KnowledgeToolRequest): Promise<KnowledgeToolResult>;
  checkKnowledgeContext(input: KnowledgeContextRequest): Promise<KnowledgeContextResult>;
  addFolder(): Promise<KnowledgeFolder | null>;
  removeFolder(id: string): Promise<void>;
  setFolderEnabled(id: string, enabled: boolean): Promise<KnowledgeFolder>;
  scanProgress?(id: string): Promise<{ phase: string; checked: number } | null>;
  cancelScan?(id: string): Promise<boolean>;
  scanFolder(id: string, options?: { recognize?: boolean; scanId?: string }): Promise<KnowledgeScanResult>;
  listExplorerDirectories(folderId: string): Promise<ExplorerNode[]>;
  browseExplorer(options: ExplorerQuery): Promise<ExplorerResult>;
  getExplorerFile(folderId: string, key: string): Promise<KnowledgeFile>;
  openExplorerFile(folderId: string, key: string): Promise<{ opened: boolean; path: string; reason?: string }>;
  listFolders(): Promise<KnowledgeFolder[]>;
  listFiles(options?: KnowledgeFileQuery): Promise<KnowledgeFilePage>;
  searchFiles(query: string, options?: Omit<KnowledgeFileQuery, 'query'>): Promise<KnowledgeFilePage>;
  parseFile(fileHash: string): Promise<DocumentStatus>;
  getStatus(fileHash: string): Promise<DocumentStatus | null>;
  getDocumentContent(fileHash: string): Promise<DocumentContent | null>;
  getPageText(fileHash: string, pageNumber: number): Promise<string | null>;
  classifyFile(fileHash: string): Promise<ClassificationRecord>;
  getClassification(fileHash: string): Promise<ClassificationView>;
  getClassifierInfo(): Promise<{ configured: boolean; service: string; model: string }>;
  setFileCategory(fileHash: string, category: KnowledgeCategory, basedOnId?: string | null): Promise<ClassificationReview>;
  clearFileCategory(fileHash: string): Promise<void>;
  searchDocuments(options: KnowledgeSearchQuery): Promise<KnowledgeSearchResult>;
  getSearchIndexInfo(): Promise<KnowledgeSearchIndexInfo>;
  rebuildSearchIndex(): Promise<KnowledgeSearchIndexInfo>;
  checkDocumentSource(fileHash: string, folderId?: string, location?: SearchLocation): Promise<KnowledgeSourceInfo>;
  createCitation(source: KnowledgeCitationSource, location?: SearchLocation): Promise<KnowledgeCitation>;
  getCitation(id: string): Promise<KnowledgeCitation | null>;
  resolveCitation(citation: KnowledgeCitation, location?: SearchLocation): Promise<CitationResolution>;
  validateCitation(citation: KnowledgeCitation): Promise<CitationValidation>;
  getCitationSource(citation: KnowledgeCitation): Promise<CitationResolution>;
  openCitation(citation: KnowledgeCitation, location?: SearchLocation): Promise<CitationOpenResult>;
  analyzeFile(hash: string, force?: boolean): Promise<DocumentProfileRecord>;
  getDocumentProfile(hash: string): Promise<KnowledgeProfileView>;
  getAnalyzerInfo(): Promise<{ configured: boolean; service: string; model: string }>;
  listKnowledgeCourses(): Promise<KnowledgeCourse[]>;
  setProfileOverride(hash: string, value: { category: DocumentCategory | null; courseName: string | null }): Promise<ProfileOverride>;
  setProfileOverrides(items: import('./analysis/analysis-types').ProfileOverrideChange[]): Promise<{ updated: number }>;
  clearProfileOverride(hash: string): Promise<void>;
  analyzeUnanalyzed(options?: AnalysisBatchRequest): Promise<AnalysisBatchResult>;
  detectAssignmentSections(documentId: string): Promise<AssignmentSection[]>;
  redetectAssignmentSections(documentId: string): Promise<AssignmentSection[]>;
  detectPageCandidates(documentId: string): Promise<AssignmentPageCandidate[]>;
  getAssignmentSections(documentId: string): Promise<AssignmentSection[]>;
  validateSection(section: AssignmentSection | string): Promise<SectionValidation>;
  reviewAssignmentSection(id: string, status: 'confirmed' | 'rejected'): Promise<AssignmentSection>;
  createAssignmentCitation(id: string, pageNumber?: number): Promise<KnowledgeCitation>;
  openAssignmentSection(id: string, pageNumber?: number): Promise<CitationOpenResult>;
}

export function knowledgeFileType(extension: string): KnowledgeFileType {
  switch (extension.toLowerCase().replace(/^\./, '')) {
    case 'pdf': return 'pdf';
    case 'docx': return 'docx';
    case 'pptx': return 'pptx';
    case 'txt': return 'txt';
    case 'md': return 'markdown';
    default: return 'unknown';
  }
}


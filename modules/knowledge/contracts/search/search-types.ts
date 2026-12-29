import type { KnowledgeCategory } from '../classification/classification-types';
import type { ParserType } from '../parser/document-types';
import type { KnowledgeCitationSource, KnowledgeFragment } from '../citation/citation-types';
import type { DocumentCategory } from '../analysis/analysis-types';

export const SEARCH_INDEX_VERSION = 'page-trigram-v1';
export type SearchCategory = KnowledgeCategory | DocumentCategory | 'all' | 'unclassified';
export interface KnowledgeSearchQuery {
  query: string;
  category?: SearchCategory;
  folderId?: string;
  /** Undefined includes all courses, null selects unassociated documents. */
  courseName?: string | null;
  limit?: number;
  offset?: number;
}
export interface SearchLocation { folderId: string; key: string }
export interface KnowledgeSearchHit {
  /** A registered location selector, never a path to open directly. */
  location?: SearchLocation;
  source: KnowledgeCitationSource;
  fragment: KnowledgeFragment;
  fileHash: string;
  filename: string;
  path: string;
  locationCount: number;
  title: string;
  parserType: ParserType;
  parserVersion: string;
  pageNumber: number;
  category: KnowledgeCategory | DocumentCategory | null;
  categorySource: 'manual' | 'ai' | null;
  snippet: string;
  highlights: { start: number; end: number }[];
  before: boolean;
  after: boolean;
  additional?: Array<Pick<KnowledgeSearchHit, 'source' | 'fragment' | 'snippet' | 'highlights' | 'before' | 'after'> & { term: string }>;
}
export interface KnowledgeSearchResult {
  hits: KnowledgeSearchHit[];
  totalPages: number;
  totalFiles: number;
  query: string;
  limit: number;
  offset: number;
}
export interface KnowledgeSearchIndexInfo {
  version: string;
  rebuiltAt: string;
  indexedPages: number;
  parsedFiles: number;
}
export type KnowledgeSourceStatus = 'available' | 'changed' | 'missing' | 'unavailable' | 'redirected' | 'not_indexed';
export interface KnowledgeSourceInfo { fileHash: string; status: KnowledgeSourceStatus; path: string | null }
export class KnowledgeSearchError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'KnowledgeSearchError'; }
}

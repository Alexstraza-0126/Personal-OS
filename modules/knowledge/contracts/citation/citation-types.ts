import type { ParserType } from '../parser/document-types';

/** Offsets are zero-based Unicode code points, with an exclusive end. */
export interface FragmentRange { startOffset: number; endOffset: number; offsetUnit: 'unicode-codepoint' }
export type KnowledgeLocator = FragmentRange & (
  { kind: 'page' } | { kind: 'slide' } | { kind: 'document_text' }
  | { kind: 'line_range'; startLine: number; endLine: number }
);
export interface KnowledgeFragment {
  fragmentId: string;
  documentId: string;
  pageNumber: number;
  startOffset: number;
  endOffset: number;
  contentFingerprint: string;
}
/** Shared by search hits and citation creation. No path is part of identity. */
export interface KnowledgeCitationSource {
  fileHash: string;
  documentId: string;
  parserVersion: string;
  pageNumber: number;
  locator: KnowledgeLocator;
  contentFingerprint: string;
}
export interface KnowledgeCitation extends KnowledgeCitationSource { citationId: string; createdAt: string }
export type CitationStatus = 'valid' | 'invalid_file_changed' | 'invalid_parser_version' | 'invalid_location' | 'missing_document';
export interface CitationValidation { status: CitationStatus; valid: boolean; reason?: string }
export interface CitationResolution extends CitationValidation {
  citation: KnowledgeCitation | null;
  file: { filename: string; path: string } | null;
  pageNumber: number | null;
  sourceType: ParserType | null;
  fragment: (KnowledgeFragment & { text: string }) | null;
}
export interface CitationOpenResult extends CitationValidation { opened: boolean; path: string | null; pageJumpSupported: false }
export const MAX_FRAGMENT_CHARACTERS = 240;

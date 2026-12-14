import type { KnowledgeLocator, CitationStatus } from '../citation/citation-types';
import type { ParserType } from '../parser/document-types';

export const ASSIGNMENT_DETECTOR_VERSION = 'assignment-sections-v1';
export type AssignmentSectionType = 'assignment' | 'exercise' | 'solution' | 'mixed';
export type AssignmentSectionStatus = 'candidate' | 'confirmed' | 'rejected' | 'invalid';
export interface AssignmentRange {
  pageNumber: number;
  location: KnowledgeLocator;
  contentFingerprint: string;
}
/** Ranges refer to the existing page text, with Unicode code point offsets; no text copy. */
export interface AssignmentSection {
  id: string;
  fileHash: string;
  documentId: string;
  sourceParserVersion: string;
  detectorVersion: string;
  sectionType: AssignmentSectionType;
  pageStart: number;
  pageEnd: number;
  locator: { version: 1; ranges: AssignmentRange[] };
  confidence: number;
  evidence: { pageNumber: number; reason: string; quote: string }[];
  detectionMethod: 'deterministic' | 'ai' | 'hybrid' | 'manual';
  status: AssignmentSectionStatus;
  invalidReason?: CitationStatus;
  createdAt: string;
  updatedAt: string;
}
export interface AssignmentPageCandidate {
  pageNumber: number;
  sectionType: AssignmentSectionType;
  confidence: number;
  reasons: string[];
  quote: string;
}
export interface SectionValidation { valid: boolean; status: CitationStatus; reason?: string }
export interface AssignmentDetectionInput {
  pages: { pageNumber: number; text: string }[];
  parserType: ParserType;
  hints: { pages: number[]; hasAssignment: boolean; hasExercises: boolean; hasSolution: boolean } | null;
}
export interface DetectedSection {
  sectionType: AssignmentSectionType;
  ranges: AssignmentRange[];
  confidence: number;
  evidence: AssignmentSection['evidence'];
}
/** A future enhanced implementation can consume the same parsed snapshot; no provider is called here. */
export interface AssignmentDetector {
  candidates(input: AssignmentDetectionInput): AssignmentPageCandidate[];
  detect(input: AssignmentDetectionInput): DetectedSection[];
}

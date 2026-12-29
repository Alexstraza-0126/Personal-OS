export const CLASSIFIER_VERSION = 'document-category-v1';
export const KNOWLEDGE_CATEGORIES = ['courseware', 'notes', 'assignment', 'reference', 'unknown'] as const;
export type KnowledgeCategory = typeof KNOWLEDGE_CATEGORIES[number];
export const CATEGORY_LABELS: Record<KnowledgeCategory, string> = {
  courseware: '课件', notes: '笔记', assignment: '作业', reference: '参考资料', unknown: '未知',
};
export type ClassificationStatus = 'pending' | 'processing' | 'completed' | 'failed';
export interface ClassificationEvidence { pageNumber: number; quote: string }
export interface ClassificationResult {
  category: KnowledgeCategory;
  confidence: number;
  rationale: string;
  evidence: ClassificationEvidence[];
}
export interface ClassificationInput {
  title: string;
  totalPages: number;
  sampledPages: number[];
  sampledCharacters: number;
  partial: boolean;
  chunks: { pageNumber: number; text: string }[];
}
export interface ClassifierProfile { key: string; model: string; service: string }
export interface ClassificationRecord {
  id: string;
  fileHash: string;
  classifierVersion: string;
  modelVersion: string;
  returnedModel: string | null;
  service: string;
  status: ClassificationStatus;
  result: ClassificationResult | null;
  sampledPages: number[];
  sampledCharacters: number;
  totalPages: number;
  partial: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
}
export interface ClassificationReview {
  category: KnowledgeCategory;
  basedOnId: string | null;
  updatedAt: string;
}
export interface ClassificationView {
  suggestion: ClassificationRecord | null;
  review: ClassificationReview | null;
}
export interface ClassificationProvider {
  getProfile(): Promise<ClassifierProfile>;
  classify(input: ClassificationInput, profile: ClassifierProfile, signal: AbortSignal, beforeRequest?: () => void): Promise<{ result: unknown; model: string }>;
}
export interface ClassificationAiConfig { endpoint: string; model: string; apiKey: string }
export class ClassificationError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'ClassificationError'; }
}
export function isKnowledgeCategory(value: unknown): value is KnowledgeCategory {
  return typeof value === 'string' && KNOWLEDGE_CATEGORIES.includes(value as KnowledgeCategory);
}

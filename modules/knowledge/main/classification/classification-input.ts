import { createHash } from 'node:crypto';
import type { DocumentContent } from '../../contracts/parser/document-types';
import { ClassificationError, isKnowledgeCategory, type ClassificationInput, type ClassificationResult } from '../../contracts/classification/classification-types';

function positions(length: number, count: number): number[] {
  return Array.from({ length: Math.min(length, count) }, (_, index) =>
    count === 1 || length === 1 ? 0 : Math.round(index * (length - 1) / (Math.min(length, count) - 1)));
}
// Avoid cutting a surrogate pair while keeping the original whitespace for exact evidence matching.
function excerpt(text: string, start: number, size: number): string {
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start++;
  let end = Math.min(text.length, start + size);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return text.slice(start, end);
}
/** Deterministic page/paragraph sampling. No paths, file bytes or network access. */
export function prepareClassificationInput(document: DocumentContent | null): ClassificationInput {
  if (!document || document.status !== 'completed') throw new ClassificationError('NOT_PARSED', '请先完成文档解析');
  const pages = document.pages.filter(page => page.text.trim());
  if (!pages.length) throw new ClassificationError('EMPTY_TEXT', '文档没有可分类的文字，当前不支持 OCR');
  const chunks: ClassificationInput['chunks'] = [];
  for (const index of positions(pages.length, 8)) {
    const page = pages[index];
    if (page.text.length <= 1800) chunks.push({ pageNumber: page.pageNumber, text: page.text });
    else for (const start of [0, Math.floor((page.text.length - 600) / 2), page.text.length - 600]) {
      chunks.push({ pageNumber: page.pageNumber, text: excerpt(page.text, start, 600) });
    }
  }
  const sampledCharacters = chunks.reduce((total, chunk) => total + chunk.text.length, 0);
  return { title: excerpt(document.title, 0, 500), totalPages: document.pageCount,
    sampledPages: [...new Set(chunks.map(chunk => chunk.pageNumber))], sampledCharacters,
    partial: sampledCharacters < pages.reduce((total, page) => total + page.text.length, 0), chunks };
}
export function classificationInputHash(input: ClassificationInput): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
/** Provider JSON is untrusted; evidence must exist verbatim in the exact submitted page sample. */
export function validateClassificationResult(value: unknown, input: ClassificationInput): ClassificationResult {
  const invalid = () => new ClassificationError('INVALID_RESULT', 'AI 分类结果格式或证据无效，请重试');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => !['category', 'confidence', 'rationale', 'evidence'].includes(key))
    || !isKnowledgeCategory(row.category) || typeof row.confidence !== 'number' || !Number.isFinite(row.confidence)
    || row.confidence < 0 || row.confidence > 1 || typeof row.rationale !== 'string'
    || !row.rationale.trim() || row.rationale.length > 300 || !Array.isArray(row.evidence) || row.evidence.length > 3
    || (row.category !== 'unknown' && row.evidence.length === 0)) throw invalid();
  const evidence = row.evidence.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid();
    const entry = item as Record<string, unknown>;
    if (Object.keys(entry).some(key => !['pageNumber', 'quote'].includes(key)) || !Number.isInteger(entry.pageNumber)
      || typeof entry.quote !== 'string' || !entry.quote.trim() || entry.quote.length > 180
      || !input.chunks.some(chunk => chunk.pageNumber === entry.pageNumber && chunk.text.includes(entry.quote as string))) throw invalid();
    return { pageNumber: entry.pageNumber as number, quote: entry.quote };
  });
  return { category: row.category, confidence: row.confidence, rationale: row.rationale.trim(), evidence };
}

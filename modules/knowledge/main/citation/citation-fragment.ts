import { createHash } from 'node:crypto';
import type { ParserType } from '../../contracts/parser/document-types';
import { MAX_FRAGMENT_CHARACTERS, type KnowledgeCitationSource, type KnowledgeFragment, type KnowledgeLocator } from '../../contracts/citation/citation-types';

export function contentFingerprint(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n').normalize('NFC')).digest('hex');
}
export function createLocator(type: ParserType, startOffset: number, text: string, startLine = 1): KnowledgeLocator {
  const range = { startOffset, endOffset: startOffset + Array.from(text).length, offsetUnit: 'unicode-codepoint' as const };
  if (type === 'pdf') return { kind: 'page', ...range };
  if (type === 'pptx') return { kind: 'slide', ...range };
  if (type === 'docx') return { kind: 'document_text', ...range };
  return { kind: 'line_range', ...range, startLine, endLine: startLine + (text.match(/\n/g)?.length ?? 0) };
}
export function fragmentFromSource(source: KnowledgeCitationSource): KnowledgeFragment {
  const { documentId, pageNumber, locator, contentFingerprint: fingerprint } = source;
  const fragmentId = `fragment_${createHash('sha256').update(JSON.stringify([documentId, pageNumber, locator.startOffset, locator.endOffset, fingerprint])).digest('hex')}`;
  return { fragmentId, documentId, pageNumber, startOffset: locator.startOffset, endOffset: locator.endOffset, contentFingerprint: fingerprint };
}
export function isCitationSource(input: unknown): input is KnowledgeCitationSource {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const source = input as KnowledgeCitationSource, locator = source.locator;
  return typeof source.fileHash === 'string' && /^[a-f0-9]{64}$/.test(source.fileHash)
    && typeof source.documentId === 'string' && source.documentId.length > 0 && source.documentId.length <= 200
    && typeof source.parserVersion === 'string' && source.parserVersion.length > 0 && source.parserVersion.length <= 100
    && Number.isInteger(source.pageNumber) && source.pageNumber >= 1 && source.pageNumber <= 2000
    && typeof source.contentFingerprint === 'string' && /^[a-f0-9]{64}$/.test(source.contentFingerprint)
    && !!locator && typeof locator === 'object' && !Array.isArray(locator) && locator.offsetUnit === 'unicode-codepoint'
    && ['page', 'slide', 'document_text', 'line_range'].includes(locator.kind)
    && Number.isInteger(locator.startOffset) && locator.startOffset >= 0 && locator.startOffset <= 20 * 1024 * 1024
    && Number.isInteger(locator.endOffset) && locator.endOffset > locator.startOffset && locator.endOffset - locator.startOffset <= MAX_FRAGMENT_CHARACTERS
    && (locator.kind !== 'line_range' || (Number.isInteger(locator.startLine) && locator.startLine >= 1
      && Number.isInteger(locator.endLine) && locator.endLine >= locator.startLine && locator.endLine <= 20 * 1024 * 1024));
}

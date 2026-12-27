import { isKnowledgeCategory } from '../../contracts/classification/classification-types';
import { isDocumentCategory } from '../../contracts/analysis/analysis-types';
import { KnowledgeSearchError, type KnowledgeSearchQuery } from '../../contracts/search/search-types';

export function normalizeSearchQuery(input: KnowledgeSearchQuery) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new KnowledgeSearchError('INVALID_QUERY', '检索参数无效');
  const { query, category = 'all', folderId = '', limit = 20, offset = 0 } = input;
  if (typeof query !== 'string' || query.length > 120 || Array.from(query).some(char => {
    const code = char.charCodeAt(0); return code < 9 || (code > 13 && code < 32) || code === 127;
  })
    || !(category === 'all' || category === 'unclassified' || isKnowledgeCategory(category) || isDocumentCategory(category))
    || typeof folderId !== 'string' || folderId.length > 100 || !Number.isInteger(limit) || limit < 1 || limit > 50
    || !Number.isInteger(offset) || offset < 0 || offset > 100000) throw new KnowledgeSearchError('INVALID_QUERY', '检索参数无效：最多 120 字符，每页最多 50 项');
  if (input.courseName !== undefined && input.courseName !== null &&
    (typeof input.courseName !== 'string' || !input.courseName.trim() || input.courseName.length > 500)) {
    throw new KnowledgeSearchError('INVALID_QUERY', '课程筛选无效');
  }
  const normalized = query.trim().replace(/\s+/g, ' ');
  const terms = [...new Set(normalized ? normalized.split(' ') : [])];
  if (terms.length > 8 || terms.some(term => Array.from(term).length < 2)) {
    throw new KnowledgeSearchError('SHORT_QUERY', '每个关键词至少 2 个字符，空格分隔，最多 8 个词');
  }
  // MATCH syntax is built from quoted literal strings, never from caller-provided operators.
  const match = terms.filter(term => Array.from(term).length >= 3).map(term => `"${term.replace(/"/g, '""')}"`).join(' AND ');
  return { courseName: input.courseName, query: normalized, category, folderId, limit, offset, terms, match };
}
export function asciiLower(text: string): string { return text.replace(/[A-Z]/g, char => char.toLowerCase()); }
export function highlightRanges(snippet: string, terms: string[]) {
  const folded = asciiLower(snippet), ranges: { start: number; end: number }[] = [];
  for (const term of terms) {
    const needle = asciiLower(term); let start = folded.indexOf(needle);
    while (start >= 0) { ranges.push({ start, end: start + term.length }); start = folded.indexOf(needle, start + 1); }
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: typeof ranges = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

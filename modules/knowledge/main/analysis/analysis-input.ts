import { AnalysisError, hasControlText, isDocumentCategory, type DocumentAnalysisInput, type DocumentAnalysisResult } from '../../contracts/analysis/analysis-types';

export function validateAnalysisResult(value: unknown, input: DocumentAnalysisInput): DocumentAnalysisResult {
  const invalid = () => new AnalysisError('INVALID_RESULT', 'AI 分析结果格式或依据无效，请重试');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const row = value as Record<string, unknown>;
  const keys = ['category', 'confidence', 'courseName', 'subject', 'title', 'language', 'hasAssignment', 'hasSolution', 'hasExercises', 'assignmentCandidatePages', 'evidence'];
  if (Object.keys(row).length !== keys.length || Object.keys(row).some(key => !keys.includes(key)) || !isDocumentCategory(row.category)
    || typeof row.confidence !== 'number' || !Number.isFinite(row.confidence) || row.confidence < 0 || row.confidence > 1
    || ![row.courseName, row.subject].every(item => item === null || (typeof item === 'string' && item.trim().length > 0 && item.length <= 160 && !hasControlText(item)))
    || typeof row.title !== 'string' || !row.title.trim() || row.title.length > 300 || hasControlText(row.title)
    || typeof row.language !== 'string' || row.language.length > 40 || hasControlText(row.language)
    || ![row.hasAssignment, row.hasSolution, row.hasExercises].every(item => typeof item === 'boolean')
    || !Array.isArray(row.assignmentCandidatePages) || row.assignmentCandidatePages.length > 12
    || !row.assignmentCandidatePages.every(page => Number.isInteger(page) && input.sampledPages.includes(page))
    || new Set(row.assignmentCandidatePages).size !== row.assignmentCandidatePages.length
    || (!(row.hasAssignment || row.hasExercises) && row.assignmentCandidatePages.length > 0)
    || !Array.isArray(row.evidence) || row.evidence.length > 3 || (row.category !== 'unknown' && !row.evidence.length)) throw invalid();
  const evidence = row.evidence.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== 2) throw invalid();
    const entry = item as { pageNumber: number; quote: string };
    if (!Number.isInteger(entry.pageNumber) || typeof entry.quote !== 'string' || !entry.quote.trim() || entry.quote.length > 180
      || !input.chunks.some(chunk => chunk.pageNumber === entry.pageNumber && chunk.text.includes(entry.quote))) throw invalid();
    return { pageNumber: entry.pageNumber, quote: entry.quote };
  });
  return { category: row.category, confidence: row.confidence, courseName: row.courseName as string | null, subject: row.subject as string | null,
    title: row.title.trim(), language: row.language, hasAssignment: row.hasAssignment as boolean, hasSolution: row.hasSolution as boolean,
    hasExercises: row.hasExercises as boolean, assignmentCandidatePages: (row.assignmentCandidatePages as number[]).sort((a, b) => a - b), evidence };
}

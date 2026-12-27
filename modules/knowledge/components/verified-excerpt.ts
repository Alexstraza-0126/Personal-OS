import type { CitationResolution } from '../contracts/citation/citation-types';

export function verifiedExcerpt(result: CitationResolution): string | null {
  if (!result.valid || !result.fragment?.text || !result.citation || !result.file) return null;
  const { locator, pageNumber } = result.citation;
  const title = result.file.filename.split(/[\\/]/).at(-1);
  if (!title) return null;
  const location = locator.kind === 'line_range' ? `第 ${locator.startLine}–${locator.endLine} 行`
    : locator.kind === 'page' ? `PDF 第 ${pageNumber} 页（文件页序）`
    : locator.kind === 'slide' ? `第 ${pageNumber} 张幻灯片`
    : `逻辑位置 · 第 ${pageNumber} 段，第 ${locator.startOffset + 1}–${locator.endOffset} 个字符`;
  return `${title} · ${location}\n${result.fragment.text}`;
}

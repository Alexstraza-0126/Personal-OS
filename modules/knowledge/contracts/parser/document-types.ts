export type ParserStatus = 'pending' | 'processing' | 'completed' | 'failed';
export type ParserType = 'pdf' | 'docx' | 'pptx' | 'txt' | 'markdown';

export interface DocumentPage { pageNumber: number; text: string }
export interface DocumentContent {
  fileHash: string;
  title: string;
  parserType: ParserType;
  status: ParserStatus;
  pageCount: number;
  pages: DocumentPage[];
}
export interface DocumentStatus extends Omit<DocumentContent, 'pages'> {
  parserVersion: string;
  errorCode: string | null;
  errorMessage: string | null;
}
export interface ParsedDocument { title: string; pages: DocumentPage[]; language: string | null }
export interface ParserLocation { path: string; rootPath: string; extension: string }
export interface ParserFile {
  hash: string;
  filename: string;
  extension: string;
  locations: ParserLocation[];
}
export interface ParserOptions { pdfModulePath?: string }
export type DocumentExecutor = (file: ParserFile, signal?: AbortSignal) => Promise<DocumentContent>;

export const PARSER_LIMITS = {
  fileBytes: 64 * 1024 * 1024,
  archiveBytes: 64 * 1024 * 1024,
  xmlBytes: 16 * 1024 * 1024,
  pages: 2000,
  textBytes: 20 * 1024 * 1024,
  timeoutMs: 60000,
} as const;

export class DocumentParserError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'DocumentParserError'; }
}
export function parserType(extension: string): ParserType {
  switch (extension.toLowerCase().replace(/^\./, '')) {
    case 'pdf': return 'pdf';
    case 'docx': return 'docx';
    case 'pptx': return 'pptx';
    case 'txt': return 'txt';
    case 'md': case 'markdown': return 'markdown';
    default: throw new DocumentParserError('UNSUPPORTED_FORMAT', '暂不支持此文件格式');
  }
}

export function validateDocument(content: DocumentContent, expectedHash: string): void {
  if (content.fileHash !== expectedHash || content.status !== 'completed' || typeof content.title !== 'string'
    || content.title.length > 1000 || !Number.isInteger(content.pageCount) || content.pageCount < 1
    || content.pageCount > PARSER_LIMITS.pages || !Array.isArray(content.pages) || content.pages.length !== content.pageCount) {
    throw new DocumentParserError('INVALID_RESULT', '解析器返回了无效结果');
  }
  parserType(content.parserType);
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const [index, page] of content.pages.entries()) {
    if (page.pageNumber !== index + 1 || typeof page.text !== 'string') throw new DocumentParserError('INVALID_RESULT', '解析页码或文本无效');
    bytes += encoder.encode(page.text).byteLength;
    if (bytes > PARSER_LIMITS.textBytes) throw new DocumentParserError('RESOURCE_LIMIT', '文档文本超过 20 MiB 限制');
  }
}
export const CURRENT_PARSER_VERSION = 'document-parser-v1';

export function currentParser(version?: string | null) {
  return version === CURRENT_PARSER_VERSION ||
    !!version && version.startsWith(CURRENT_PARSER_VERSION + '+ocr1-') &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(version.slice(CURRENT_PARSER_VERSION.length + 6));
}

import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathKey } from '../knowledge-indexer';
import { parsePdf } from './pdf-parser';
import { parseDocx } from './docx-parser';
import { parsePptx } from './pptx-parser';
import { DocumentParserError, PARSER_LIMITS, parserType, validateDocument, type DocumentContent, type ParserFile, type ParserOptions } from '../../contracts/parser/document-types';

/** Read registered locations only, with immutable bytes checked against the index identity. */
export async function readSource(file: ParserFile): Promise<{ data: Uint8Array; extension: string }> {
  let lastError: unknown;
  for (const location of file.locations) {
    try {
      const root = await realpath(location.rootPath), resolved = await realpath(location.path);
      const relative = path.relative(root, resolved);
      if (pathKey(root) !== pathKey(location.rootPath) || pathKey(resolved) !== pathKey(location.path)
        || !relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
        throw new DocumentParserError('SOURCE_UNAVAILABLE', '资料路径已重定向，请重新添加目录');
      }
      const before = await lstat(resolved);
      if (!before.isFile() || before.isSymbolicLink()) throw new DocumentParserError('SOURCE_UNAVAILABLE', '资料文件不可读取');
      if (before.size > PARSER_LIMITS.fileBytes) throw new DocumentParserError('RESOURCE_LIMIT', '文件超过 64 MiB 解析限制');
      const handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      try {
        const initial = await handle.stat();
        if (initial.dev !== before.dev || initial.ino !== before.ino || initial.size > PARSER_LIMITS.fileBytes) {
          throw new DocumentParserError('SOURCE_CHANGED', '文件已变化，请重新扫描索引');
        }
        const chunks: Buffer[] = []; let length = 0;
        for await (const chunk of handle.createReadStream({ highWaterMark: 256 * 1024, autoClose: false })) {
          length += chunk.length;
          if (length > PARSER_LIMITS.fileBytes) throw new DocumentParserError('RESOURCE_LIMIT', '文件超过 64 MiB 解析限制');
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks, length), after = await handle.stat(), current = await lstat(resolved);
        if (initial.size !== after.size || initial.mtimeMs !== after.mtimeMs || initial.ctimeMs !== after.ctimeMs
          || after.ino !== current.ino || after.dev !== current.dev || current.isSymbolicLink()
          || createHash('sha256').update(bytes).digest('hex') !== file.hash) {
          throw new DocumentParserError('SOURCE_CHANGED', '文件内容已变化，请重新扫描后解析');
        }
        return { data: new Uint8Array(bytes), extension: location.extension };
      } finally { await handle.close(); }
    } catch (error) { lastError = error; }
  }
  if (lastError instanceof DocumentParserError) throw lastError;
  throw new DocumentParserError('SOURCE_UNAVAILABLE', '已索引文件的位置暂不可读取，请检查目录或重新扫描');
}

export async function parseDocument(file: ParserFile, options: ParserOptions = {}): Promise<DocumentContent> {
  const source = await readSource(file);
  const type = parserType(source.extension);
  const fallbackTitle = file.filename.replace(/\.[^.]+$/, '').slice(0, 1000);
  let parsed;
  switch (type) {
    case 'pdf': parsed = await parsePdf(source.data, fallbackTitle, options); break;
    case 'docx': parsed = await parseDocx(source.data, fallbackTitle); break;
    case 'pptx': parsed = await parsePptx(source.data, fallbackTitle); break;
    default: {
      const bytes = source.data;
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
      let text: string;
      try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
      catch { throw new DocumentParserError('UNSUPPORTED_ENCODING', '文本编码无法读取，请使用 UTF-8 或带 BOM 的 UTF-16'); }
      parsed = { title: fallbackTitle, pages: [{ pageNumber: 1, text }], language: null };
    }
  }
  const content: DocumentContent = { fileHash: file.hash, title: parsed.title, parserType: type, status: 'completed', pageCount: parsed.pages.length, pages: parsed.pages };
  validateDocument(content, file.hash);
  return content;
}

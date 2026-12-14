import DOMMatrix from '@thednp/dommatrix';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocumentParserError, PARSER_LIMITS, type ParsedDocument, type ParserOptions } from '../../contracts/parser/document-types';

/** The vendor module is separately packaged so PDF.js retains its native ESM worker loading. */
export async function parsePdf(data: Uint8Array, fallbackTitle: string, options: ParserOptions = {}): Promise<ParsedDocument> {
  if (!('DOMMatrix' in globalThis)) Object.assign(globalThis, { DOMMatrix });
  const modulePath = options.pdfModulePath || 'pdfjs-dist/legacy/build/pdf.mjs';
  const pdfjs = await import(/* @vite-ignore */ modulePath) as typeof import('pdfjs-dist/legacy/build/pdf.mjs');
  const assets = modulePath.startsWith('file:') ? path.dirname(fileURLToPath(modulePath)) : null;
  const assetPath = (name: string) => path.join(assets!, name).replace(/\\/g, '/') + '/';
  const task = pdfjs.getDocument({ data, useSystemFonts: true, verbosity: 0,
    disableFontFace: true, isOffscreenCanvasSupported: false, useWorkerFetch: false,
    ...(assets ? { cMapUrl: assetPath('cmaps'), cMapPacked: true,
      standardFontDataUrl: assetPath('standard_fonts'), wasmUrl: assetPath('wasm') } : {}) });
  try {
    const document = await task.promise;
    if (!document.numPages || document.numPages > PARSER_LIMITS.pages) throw new DocumentParserError('RESOURCE_LIMIT', 'PDF 页数超过 2000 页限制');
    const metadata = await document.getMetadata();
    const info = metadata.info as { Title?: unknown };
    const title = typeof info?.Title === 'string' && info.Title.trim() ? info.Title.trim().slice(0, 1000) : fallbackTitle;
    const pages = [];
    let bytes = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        let text = '';
        for (const item of content.items) {
          if (!('str' in item)) continue;
          text += item.str + (item.hasEOL ? '\n' : ' ');
        }
        text = text.trimEnd(); bytes += Buffer.byteLength(text, 'utf8');
        if (bytes > PARSER_LIMITS.textBytes) throw new DocumentParserError('RESOURCE_LIMIT', 'PDF 文本超过 20 MiB 限制');
        pages.push({ pageNumber, text });
      } finally { page.cleanup(); }
    }
    return { title, pages, language: null };
  } catch (error) {
    if (error instanceof DocumentParserError) throw error;
    if (error instanceof Error && error.name === 'PasswordException') throw new DocumentParserError('ENCRYPTED_PDF', 'PDF 已加密，需要密码，暂不支持解析');
    throw new DocumentParserError('INVALID_PDF', 'PDF 无法解析，文件可能损坏或不受支持');
  } finally { await task.destroy(); }
}

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { parseDocument } from '../parser/document-parser';
import { DocumentParserError, type ParserFile } from '../../contracts/parser/document-types';

const file = (workerData as { file: ParserFile }).file;
void parseDocument(file, { pdfModulePath: pathToFileURL(path.join(__dirname, 'pdfjs/pdf.mjs')).href }).then(content => {
  parentPort?.postMessage({ ok: true, content });
}, error => {
  parentPort?.postMessage({ ok: false, error: error instanceof DocumentParserError
    ? { code: error.code, message: error.message } : { code: 'INVALID_DOCUMENT', message: '文档无法解析，文件可能损坏或不受支持' } });
});

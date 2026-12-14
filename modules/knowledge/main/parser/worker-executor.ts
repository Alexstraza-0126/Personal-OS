import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DocumentParserError, PARSER_LIMITS, type DocumentContent, type DocumentExecutor } from '../../contracts/parser/document-types';

export function createWorkerExecutor(workerPath = path.resolve('desktop-dist/knowledge-parser-worker.cjs')): DocumentExecutor {
  return (file, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DocumentParserError('CANCELLED', '文档解析已暂停')); return; }
    const worker = new Worker(workerPath, { workerData: { file }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    let settled = false;
    const finish = (error?: Error, content?: DocumentContent) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      void worker.terminate().then(() => {
        if (error) reject(error); else resolve(content!);
      }, () => reject(new DocumentParserError('WORKER_FAILED', '解析进程无法关闭')));
    };
    const abort = () => finish(new DocumentParserError('CANCELLED', '文档解析已暂停'));
    const timer = setTimeout(() => finish(new DocumentParserError('TIMEOUT', '文档解析超过 60 秒，请重试或选择较小的文件')), PARSER_LIMITS.timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    worker.once('message', (packet: { ok: boolean; content?: DocumentContent; error?: { code: string; message: string } }) => {
      if (packet.ok && packet.content) finish(undefined, packet.content);
      else finish(new DocumentParserError(packet.error?.code || 'PARSE_FAILED', packet.error?.message || '文档解析失败'));
    });
    worker.once('error', () => finish(new DocumentParserError('WORKER_FAILED', '文档解析进程异常，请重试')));
    worker.once('exit', () => { if (!settled) finish(new DocumentParserError('WORKER_FAILED', '文档解析进程提前退出')); });
  });
}

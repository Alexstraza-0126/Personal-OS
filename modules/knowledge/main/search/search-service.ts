import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { normalizeSearchQuery } from './search-query';
import { KnowledgeSearchError, type KnowledgeSearchQuery, type KnowledgeSearchResult } from '../../contracts/search/search-types';

export class SearchService {
  private tasks = new Set<Promise<KnowledgeSearchResult>>();
  private tail: Promise<unknown> = Promise.resolve();
  private controller: AbortController | null = null;
  private closed = false;
  constructor(private readonly filename: string, private readonly workerPath = path.resolve('desktop-dist/knowledge-search-worker.cjs'),
    private readonly timeoutMs = 5000) {}
  search(options: KnowledgeSearchQuery): Promise<KnowledgeSearchResult> {
    const normalized = normalizeSearchQuery(options);
    if (this.closed) return Promise.reject(new KnowledgeSearchError('CLOSED', '正文检索服务已关闭'));
    if (this.tasks.size >= 8) return Promise.reject(new KnowledgeSearchError('BUSY', '检索请求较多，请稍后重试'));
    const request = this.tail.catch(() => {}).then(() => {
      if (this.closed) throw new KnowledgeSearchError('CLOSED', '正文检索服务已关闭');
      return this.execute(normalized);
    });
    this.tasks.add(request); this.tail = request;
    void request.finally(() => this.tasks.delete(request)).catch(() => {});
    return request;
  }
  private execute(options: KnowledgeSearchQuery): Promise<KnowledgeSearchResult> {
    this.controller = new AbortController(); const signal = this.controller.signal;
    return new Promise<KnowledgeSearchResult>((resolve, reject) => {
      const worker = new Worker(this.workerPath, { workerData: { filename: this.filename, options }, resourceLimits: { maxOldGenerationSizeMb: 128 } });
      let settled = false;
      const finish = (error?: Error, result?: KnowledgeSearchResult) => {
        if (settled) return;
        settled = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
        void worker.terminate().then(() => { if (error) reject(error); else resolve(result!); }, () => reject(new KnowledgeSearchError('WORKER_FAILED', '检索进程无法关闭')));
      };
      const abort = () => finish(new KnowledgeSearchError('CANCELLED', '正文检索已取消'));
      const timer = setTimeout(() => finish(new KnowledgeSearchError('TIMEOUT', '检索超时，请增加关键词长度或缩小目录范围')), this.timeoutMs);
      signal.addEventListener('abort', abort, { once: true });
      worker.once('message', (packet: { result?: KnowledgeSearchResult; error?: { code: string; message: string } }) => {
        if (packet.result) finish(undefined, packet.result);
        else finish(new KnowledgeSearchError(packet.error?.code ?? 'SEARCH_FAILED', packet.error?.message ?? '正文检索失败，请重试或重建检索索引'));
      });
      worker.once('error', () => finish(new KnowledgeSearchError('WORKER_FAILED', '正文检索进程异常，请重试')));
      worker.once('exit', () => { if (!settled) finish(new KnowledgeSearchError('WORKER_FAILED', '正文检索进程提前退出')); });
    }).finally(() => { this.controller = null; });
  }
  async whenIdle() { await Promise.allSettled(this.tasks); }
  async close() { this.closed = true; this.controller?.abort(); await this.whenIdle(); }
}

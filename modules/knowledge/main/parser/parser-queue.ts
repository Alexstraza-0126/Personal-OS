import type { DocumentStore } from './document-store';
import { validateHash } from './document-store';
import { DocumentParserError, parserType, type DocumentExecutor, type DocumentStatus, type ParserFile } from '../../contracts/parser/document-types';

/** One active Worker. Only status metadata reaches the library UI. */
export class ParserQueue {
  private pending: string[];
  private active: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private closed = false;
  private closing: Promise<void> | null = null;

  constructor(private readonly store: DocumentStore, private readonly getFile: (hash: string) => ParserFile | null,
    private readonly execute: DocumentExecutor) {
    this.pending = store.recover();
    queueMicrotask(() => this.pump());
  }
  enqueueParse(fileHash: string): DocumentStatus {
    if (this.closed) throw new DocumentParserError('QUEUE_CLOSED', '文档解析队列已关闭');
    validateHash(fileHash);
    const file = this.getFile(fileHash);
    if (!file) throw new DocumentParserError('NOT_INDEXED', '文件已不在资料索引中');
    const current = this.store.getStatus(fileHash);
    if (current && current.status !== 'failed' && !this.store.needsReparse(fileHash)) return current;
    if (this.pending.length >= 128) throw new DocumentParserError('QUEUE_FULL', '解析队列已满，请稍后重试');
    const status = this.store.schedule(fileHash, parserType(file.extension), file.filename.replace(/\.[^.]+$/, ''));
    this.pending.push(fileHash); queueMicrotask(() => this.pump());
    return status;
  }
  getStatus(fileHash: string) { return this.store.getStatus(fileHash); }

  private pump(): void {
    if (this.active || this.closed || !this.pending.length) return;
    this.active = this.drain().catch(() => {
      // A storage outage cannot be repaired by rewriting the index. Interrupted jobs recover on restart.
    }).finally(() => { this.active = null; this.pump(); });
  }
  private async drain(): Promise<void> {
    while (!this.closed && this.pending.length) {
      const hash = this.pending.shift()!, attempt = this.store.getAttempt(hash);
      if (!attempt || !this.store.start(hash, attempt)) continue;
      const file = this.getFile(hash);
      if (!file) continue;
      this.controller = new AbortController();
      try {
        const content = await this.execute(file, this.controller.signal);
        if (this.closed) this.store.requeue(hash, attempt);
        else this.store.complete(hash, attempt, content, file.filename);
      } catch (error) {
        if (this.closed) this.store.requeue(hash, attempt);
        else this.store.fail(hash, attempt, error instanceof DocumentParserError ? error.code : 'PARSE_FAILED',
          error instanceof DocumentParserError ? error.message : '文档解析或保存失败，请重试');
      } finally { this.controller = null; }
    }
  }
  async whenIdle(): Promise<void> {
    this.pump();
    while (this.active) await this.active;
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true; this.pending = []; this.controller?.abort();
    this.closing = this.whenIdle(); return this.closing;
  }
}

import type { DocumentStore } from '../parser/document-store';
import { validateHash } from '../parser/document-store';
import { classificationInputHash, prepareClassificationInput, validateClassificationResult } from './classification-input';
import { ClassificationError, type ClassificationProvider, type ClassificationRecord } from '../../contracts/classification/classification-types';
import type { ClassificationStore } from './classification-store';

/** A bounded serial network queue; neither parsing nor folder scans auto-enqueue classification. */
export class ClassificationQueue {
  private pending: string[] = [];
  private active: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private admissions = new Set<Promise<ClassificationRecord>>();
  private closed = false;
  constructor(private readonly store: ClassificationStore, private readonly documents: DocumentStore,
    private readonly provider: ClassificationProvider, private readonly isActive: (hash: string) => boolean,
    private readonly timeoutMs = 60000) { store.interrupt(); }

  private requireActive(hash: string): void {
    if (!this.isActive(hash)) throw new ClassificationError('NOT_INDEXED', '文件不在已启用的资料索引中');
  }

  enqueue(hash: string): Promise<ClassificationRecord> {
    const request = this.admit(hash);
    this.admissions.add(request);
    void request.finally(() => this.admissions.delete(request)).catch(() => {});
    return request;
  }
  private async admit(hash: string): Promise<ClassificationRecord> {
    if (this.closed) throw new ClassificationError('QUEUE_CLOSED', 'AI 分类服务已关闭');
    validateHash(hash);
    // Validate before reading credentials; re-read after async configuration loading to handle pause/removal.
    this.requireActive(hash);
    prepareClassificationInput(this.documents.getDocumentContent(hash));
    const profile = await this.provider.getProfile();
    if (this.closed) throw new ClassificationError('QUEUE_CLOSED', 'AI 分类服务已关闭');
    this.requireActive(hash);
    const input = prepareClassificationInput(this.documents.getDocumentContent(hash));
    const existing = this.store.find(hash, profile);
    if ((!existing || existing.record.status === 'failed') && this.pending.length >= 32) throw new ClassificationError('QUEUE_FULL', 'AI 分类队列已满，请稍后重试');
    const job = this.store.schedule(hash, profile, input);
    if (job.record.status === 'pending' && !this.pending.includes(job.record.id)) this.pending.push(job.record.id);
    queueMicrotask(() => this.pump());
    return job.record;
  }
  private pump(): void {
    if (this.active || this.closed || !this.pending.length) return;
    this.active = this.drain().catch(() => {
      // Storage outages leave state for startup interruption; never touch the index/parser tables.
    }).finally(() => { this.active = null; this.pump(); });
  }
  private async drain(): Promise<void> {
    while (!this.closed && this.pending.length) {
      const job = this.store.getJob(this.pending.shift()!);
      if (!job || !this.store.start(job)) continue;
      const controller = new AbortController(); this.controller = controller;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        this.requireActive(job.record.fileHash);
        const input = prepareClassificationInput(this.documents.getDocumentContent(job.record.fileHash));
        if (classificationInputHash(input) !== job.inputHash) throw new ClassificationError('INPUT_CHANGED', '文档解析内容已改变，请重新分类');
        const aborted = new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new ClassificationError(
            this.closed ? 'INTERRUPTED' : 'TIMEOUT', this.closed ? '分类已中断，请手动重试' : 'AI 分类超时，请稍后重试')), { once: true });
        });
        timer = setTimeout(() => controller.abort(), this.timeoutMs);
        const response = await Promise.race([this.provider.classify(input, job.profile, controller.signal, () => {
          if (this.closed || controller.signal.aborted) {
            throw new ClassificationError(this.closed ? 'INTERRUPTED' : 'TIMEOUT',
              this.closed ? '分类已中断，请手动重试' : 'AI 分类超时，请稍后重试');
          }
          this.requireActive(job.record.fileHash);
        }), aborted]);
        if (this.closed) continue;
        this.requireActive(job.record.fileHash);
        const result = validateClassificationResult(response.result, input);
        this.store.complete(job, result, response.model);
      } catch (error) {
        this.store.fail(job, error instanceof ClassificationError ? error.code : 'CLASSIFICATION_FAILED',
          error instanceof ClassificationError ? error.message : 'AI 分类或保存失败，请检查连接后重试');
      } finally { clearTimeout(timer); this.controller = null; }
    }
  }
  async whenIdle(): Promise<void> {
    await Promise.allSettled(this.admissions);
    this.pump(); while (this.active) await this.active;
  }
  async close(): Promise<void> {
    this.closed = true; this.pending = []; this.controller?.abort();
    await this.whenIdle(); this.store.interrupt();
  }
}

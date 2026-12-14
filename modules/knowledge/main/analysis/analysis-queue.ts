import type { KnowledgeFile, KnowledgeFolder } from '../../contracts/knowledge-types';
import { validateHash } from '../parser/document-store';
import { metadataHints, similarCourseTitle } from './course-association';
import { validateAnalysisResult } from './analysis-input';
import { AnalysisError, type DocumentAnalyzer, type DocumentAnalysisInput, type DocumentProfileRecord, type KnowledgeCourse } from '../../contracts/analysis/analysis-types';
import type { AnalysisSnapshot, ProfileStore } from './profile-store';

export class AnalysisQueue {
  private pending: string[] = [];
  private active: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private admissions = new Set<Promise<DocumentProfileRecord>>();
  private closed = false;
  constructor(private readonly store: ProfileStore, private readonly analyzer: DocumentAnalyzer,
    private readonly context: (hash: string) => { file: KnowledgeFile | null; folders: KnowledgeFolder[]; courses: KnowledgeCourse[] },
    private readonly refreshCourses: () => Promise<unknown>, private readonly timeoutMs = 60000) { store.interrupt(); }
  private input(hash: string, snapshot: AnalysisSnapshot, expanded: boolean): DocumentAnalysisInput {
    const { file, folders, courses } = this.context(hash);
    if (!file) throw new AnalysisError('NOT_INDEXED', '资料已移出索引');
    const hints = metadataHints(file, folders, snapshot.chunks.map(chunk => chunk.text).join('\n'), courses);
    const knownCourses = courses.filter(course => hints.contentCourses.includes(course.name) || hints.folderNames.some(folder => folder.includes(course.name) || similarCourseTitle(folder, course.name)) || file.filename.includes(course.name)).slice(0, 5).map(course => course.name);
    return { filename: file.filename.slice(0, 200), title: snapshot.title, totalPages: snapshot.totalPages, hints, knownCourses,
      sampledPages: snapshot.sampledPages, sampledCharacters: snapshot.sampledCharacters, partial: snapshot.partial, stage: expanded ? 'expanded' : 'initial', chunks: snapshot.chunks };
  }
  enqueue(hash: string, force = false): Promise<DocumentProfileRecord> {
    const request = this.admit(hash, force); this.admissions.add(request);
    void request.finally(() => this.admissions.delete(request)).catch(() => {}); return request;
  }
  private async admit(hash: string, force: boolean): Promise<DocumentProfileRecord> {
    if (this.closed) throw new AnalysisError('CLOSED', '文档分析服务已关闭');
    validateHash(hash); if (typeof force !== 'boolean') throw new AnalysisError('INVALID_REQUEST', '分析参数无效');
    let snapshot = this.store.snapshot(hash), cached = this.store.find(hash, snapshot.parserVersion);
    if (cached && (cached.status === 'pending' || cached.status === 'processing' || (cached.status === 'completed' && !force))) return cached;
    if (this.pending.length + this.admissions.size >= 64) throw new AnalysisError('QUEUE_FULL', '分析队列已满，请稍后重试');
    await this.refreshCourses(); const identity = await this.analyzer.getIdentity();
    if (this.closed) throw new AnalysisError('CLOSED', '文档分析服务已关闭');
    snapshot = this.store.snapshot(hash); cached = this.store.find(hash, snapshot.parserVersion);
    if (cached && (cached.status === 'pending' || cached.status === 'processing' || (cached.status === 'completed' && !force))) return cached;
    const job = this.store.schedule(hash, snapshot, this.input(hash, snapshot, false), identity);
    this.pending.push(job.record.id); queueMicrotask(() => this.pump()); return job.record;
  }
  private pump() {
    if (this.active || this.closed || !this.pending.length) return;
    this.active = this.drain().catch(() => {}).finally(() => { this.active = null; this.pump(); });
  }
  private async drain() {
    while (!this.closed && this.pending.length) {
      const job = this.store.job(this.pending.shift()!); if (!job || !this.store.start(job)) continue;
      const controller = new AbortController(); this.controller = controller; let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new AnalysisError(
          this.closed ? 'INTERRUPTED' : 'TIMEOUT', this.closed ? '分析已中断，请手动重试' : 'AI 分析超时，请稍后重试')), { once: true }));
        timer = setTimeout(() => controller.abort(), this.timeoutMs);
        let snapshot = this.store.snapshot(job.record.fileHash);
        if (snapshot.stamp !== job.stamp || snapshot.parserVersion !== job.record.parserVersion) throw new AnalysisError('INPUT_CHANGED', '解析内容已变化，请重新分析');
        let input = this.input(job.record.fileHash, snapshot, false), passes = 1;
        let response = await Promise.race([this.analyzer.analyzeDocument(input, job.identity, controller.signal), aborted]);
        let result = validateAnalysisResult(response.result, input);
        if ((result.category === 'unknown' || result.confidence < 0.55) && input.partial) {
          snapshot = this.store.snapshot(job.record.fileHash, true); const expanded = this.input(job.record.fileHash, snapshot, true);
          if (JSON.stringify(expanded.chunks) !== JSON.stringify(input.chunks)) {
            input = expanded; passes = 2;
            response = await Promise.race([this.analyzer.analyzeDocument(input, job.identity, controller.signal), aborted]); result = validateAnalysisResult(response.result, input);
          }
        }
        const latest = this.store.snapshot(job.record.fileHash);
        if (this.closed || latest.stamp !== job.stamp || latest.parserVersion !== job.record.parserVersion) throw new AnalysisError('INPUT_CHANGED', '解析内容已变化，请重新分析');
        this.store.complete(job, result, input, response.model, passes);
      } catch (error) { this.store.fail(job, error instanceof AnalysisError ? error.code : 'ANALYSIS_FAILED', error instanceof AnalysisError ? error.message : 'AI 分析或保存失败，请检查连接后重试'); }
      finally { clearTimeout(timer); this.controller = null; }
    }
  }
  async whenIdle() { await Promise.allSettled(this.admissions); this.pump(); while (this.active) await this.active; }
  async close() { this.closed = true; this.pending = []; this.controller?.abort(); await this.whenIdle(); this.store.interrupt(); }
}

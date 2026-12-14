import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { validateHash } from '../parser/document-store';
import { CLASSIFIER_VERSION, ClassificationError, isKnowledgeCategory, type ClassificationInput, type ClassificationRecord,
  type ClassificationResult, type ClassificationReview, type ClassificationView, type ClassifierProfile, type KnowledgeCategory } from '../../contracts/classification/classification-types';
import { classificationInputHash } from './classification-input';

export function createClassificationSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_classifications (
    id TEXT PRIMARY KEY, file_hash TEXT NOT NULL REFERENCES knowledge_documents(file_hash) ON DELETE CASCADE,
    classifier_version TEXT NOT NULL, provider_key TEXT NOT NULL, model_version TEXT NOT NULL, service TEXT NOT NULL,
    returned_model TEXT, status TEXT NOT NULL CHECK(status IN ('pending','processing','completed','failed')),
    result_json TEXT, input_hash TEXT NOT NULL, sampled_pages_json TEXT NOT NULL,
    sampled_characters INTEGER NOT NULL, total_pages INTEGER NOT NULL, partial INTEGER NOT NULL CHECK(partial IN (0,1)),
    attempt_id TEXT NOT NULL, requested_order INTEGER NOT NULL, error_code TEXT, error_message TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(file_hash, classifier_version, provider_key)
  );
  CREATE INDEX IF NOT EXISTS knowledge_classifications_file ON knowledge_classifications(file_hash, requested_order);
  CREATE TABLE IF NOT EXISTS knowledge_classification_reviews (
    file_hash TEXT PRIMARY KEY REFERENCES knowledge_documents(file_hash) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('courseware','notes','assignment','reference','unknown')),
    based_on_id TEXT REFERENCES knowledge_classifications(id) ON DELETE SET NULL, updated_at TEXT NOT NULL
  );`);
}
type Row = { id: string; file_hash: string; classifier_version: string; provider_key: string; model_version: string; service: string;
  returned_model: string | null; status: ClassificationRecord['status']; result_json: string | null; input_hash: string;
  sampled_pages_json: string; sampled_characters: number; total_pages: number; partial: number; attempt_id: string;
  error_code: string | null; error_message: string | null; updated_at: string };
export interface ClassificationJob { record: ClassificationRecord; profile: ClassifierProfile; attempt: string; inputHash: string }
function record(row: Row): ClassificationRecord {
  return { id: row.id, fileHash: row.file_hash, classifierVersion: row.classifier_version, modelVersion: row.model_version,
    returnedModel: row.returned_model, service: row.service, status: row.status,
    result: row.result_json ? JSON.parse(row.result_json) as ClassificationResult : null,
    sampledPages: JSON.parse(row.sampled_pages_json) as number[], sampledCharacters: row.sampled_characters,
    totalPages: row.total_pages, partial: Boolean(row.partial), errorCode: row.error_code, errorMessage: row.error_message, updatedAt: row.updated_at };
}
export class ClassificationStore {
  constructor(private readonly db: DatabaseSync) {}
  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private nextOrder(): number {
    return (this.db.prepare('SELECT COALESCE(MAX(requested_order),0)+1 AS value FROM knowledge_classifications').get() as { value: number }).value;
  }
  private requireDocument(hash: string): void {
    validateHash(hash);
    const doc = this.db.prepare('SELECT status FROM knowledge_documents WHERE file_hash=?').get(hash) as { status: string } | undefined;
    if (doc?.status !== 'completed') throw new ClassificationError('NOT_PARSED', '请先完成文档解析');
  }
  get(hash: string): ClassificationView {
    validateHash(hash);
    const row = this.db.prepare('SELECT * FROM knowledge_classifications WHERE file_hash=? ORDER BY requested_order DESC LIMIT 1').get(hash) as Row | undefined;
    const review = this.db.prepare('SELECT category,based_on_id,updated_at FROM knowledge_classification_reviews WHERE file_hash=?').get(hash) as
      { category: KnowledgeCategory; based_on_id: string | null; updated_at: string } | undefined;
    return { suggestion: row ? record(row) : null,
      review: review ? { category: review.category, basedOnId: review.based_on_id, updatedAt: review.updated_at } : null };
  }
  getJob(id: string): ClassificationJob | null {
    const row = this.db.prepare('SELECT * FROM knowledge_classifications WHERE id=?').get(id) as Row | undefined;
    return row ? { record: record(row), attempt: row.attempt_id, inputHash: row.input_hash,
      profile: { key: row.provider_key, model: row.model_version, service: row.service } } : null;
  }
  find(hash: string, profile: ClassifierProfile): ClassificationJob | null {
    validateHash(hash);
    const row = this.db.prepare('SELECT id FROM knowledge_classifications WHERE file_hash=? AND classifier_version=? AND provider_key=?')
      .get(hash, CLASSIFIER_VERSION, profile.key) as { id: string } | undefined;
    return row ? this.getJob(row.id) : null;
  }
  schedule(hash: string, profile: ClassifierProfile, input: ClassificationInput): ClassificationJob {
    this.requireDocument(hash);
    return this.transaction(() => {
      const current = this.find(hash, profile), now = new Date().toISOString();
      if (current && current.record.status !== 'failed') {
        this.db.prepare('UPDATE knowledge_classifications SET requested_order=? WHERE id=?').run(this.nextOrder(), current.record.id);
        return current;
      }
      const id = current?.record.id ?? randomUUID();
      this.db.prepare(`INSERT INTO knowledge_classifications
        (id,file_hash,classifier_version,provider_key,model_version,service,status,input_hash,sampled_pages_json,
         sampled_characters,total_pages,partial,attempt_id,requested_order,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'pending',?,?,?,?,?,?,?,?,?)
        ON CONFLICT(file_hash,classifier_version,provider_key) DO UPDATE SET status='pending', result_json=NULL,
          returned_model=NULL,error_code=NULL,error_message=NULL,input_hash=excluded.input_hash,
          sampled_pages_json=excluded.sampled_pages_json,sampled_characters=excluded.sampled_characters,
          total_pages=excluded.total_pages,partial=excluded.partial,attempt_id=excluded.attempt_id,
          requested_order=excluded.requested_order,updated_at=excluded.updated_at`)
        .run(id, hash, CLASSIFIER_VERSION, profile.key, profile.model, profile.service, classificationInputHash(input),
          JSON.stringify(input.sampledPages), input.sampledCharacters, input.totalPages, Number(input.partial), randomUUID(), this.nextOrder(), now, now);
      return this.getJob(id)!;
    });
  }
  start(job: ClassificationJob): boolean {
    return this.db.prepare("UPDATE knowledge_classifications SET status='processing',updated_at=? WHERE id=? AND attempt_id=? AND status='pending'")
      .run(new Date().toISOString(), job.record.id, job.attempt).changes === 1;
  }
  complete(job: ClassificationJob, result: ClassificationResult, returnedModel: string): void {
    this.db.prepare(`UPDATE knowledge_classifications SET status='completed',result_json=?,returned_model=?,
      error_code=NULL,error_message=NULL,updated_at=? WHERE id=? AND attempt_id=? AND status='processing'`)
      .run(JSON.stringify(result), returnedModel.slice(0, 120), new Date().toISOString(), job.record.id, job.attempt);
  }
  fail(job: ClassificationJob, code: string, message: string): void {
    this.db.prepare(`UPDATE knowledge_classifications SET status='failed',result_json=NULL,error_code=?,error_message=?,updated_at=?
      WHERE id=? AND attempt_id=? AND status IN ('pending','processing')`)
      .run(code, message.slice(0, 500), new Date().toISOString(), job.record.id, job.attempt);
  }
  // Network jobs are never silently replayed on startup or shutdown.
  interrupt(): void {
    this.db.prepare(`UPDATE knowledge_classifications SET status='failed',result_json=NULL,error_code='INTERRUPTED',
      error_message='分类已中断，请手动重试',updated_at=? WHERE status IN ('pending','processing')`).run(new Date().toISOString());
  }
  setReview(hash: string, category: KnowledgeCategory, basedOnId: string | null = null): ClassificationReview {
    this.requireDocument(hash);
    if (!isKnowledgeCategory(category)) throw new ClassificationError('INVALID_CATEGORY', '资料类别无效');
    if (basedOnId !== null) {
      if (typeof basedOnId !== 'string') throw new ClassificationError('INVALID_REVIEW', '分类确认来源无效');
      const job = this.getJob(basedOnId);
      if (job?.record.fileHash !== hash || job.record.status !== 'completed') throw new ClassificationError('INVALID_REVIEW', '分类建议已失效，请刷新列表');
    }
    this.db.prepare(`INSERT INTO knowledge_classification_reviews(file_hash,category,based_on_id,updated_at) VALUES (?,?,?,?)
      ON CONFLICT(file_hash) DO UPDATE SET category=excluded.category,based_on_id=excluded.based_on_id,updated_at=excluded.updated_at`)
      .run(hash, category, basedOnId, new Date().toISOString());
    return this.get(hash).review!;
  }
  clearReview(hash: string): void { validateHash(hash); this.db.prepare('DELETE FROM knowledge_classification_reviews WHERE file_hash=?').run(hash); }
}

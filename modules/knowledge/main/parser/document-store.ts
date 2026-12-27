import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { currentParser, CURRENT_PARSER_VERSION, DocumentParserError, validateDocument, type DocumentContent, type DocumentStatus, type ParserType } from '../../contracts/parser/document-types';

export function createDocumentSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_documents (
    id TEXT PRIMARY KEY, file_hash TEXT NOT NULL UNIQUE REFERENCES knowledge_files(hash) ON DELETE CASCADE,
    parser_type TEXT NOT NULL CHECK(parser_type IN ('pdf','docx','pptx','txt','markdown')),
    status TEXT NOT NULL CHECK(status IN ('pending','processing','completed','failed')),
    title TEXT NOT NULL, page_count INTEGER NOT NULL DEFAULT 0 CHECK(page_count >= 0), language TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    attempt_id TEXT NOT NULL, error_code TEXT, error_message TEXT
  );
  CREATE TABLE IF NOT EXISTS knowledge_document_pages (
    id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL CHECK(page_number >= 1), content TEXT NOT NULL,
    UNIQUE(document_id, page_number)
  );
  CREATE TABLE IF NOT EXISTS knowledge_ocr_pages (
    page_id TEXT PRIMARY KEY REFERENCES knowledge_document_pages(id) ON DELETE CASCADE,
    engine TEXT NOT NULL, applied_version TEXT NOT NULL, applied_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS knowledge_documents_status ON knowledge_documents(status);`);
}

type DocumentRow = { id: string; file_hash: string; parser_type: ParserType; status: DocumentStatus['status']; title: string;
  page_count: number; error_code: string | null; error_message: string | null; attempt_id: string; parser_version: string };
function summary(row: DocumentRow): DocumentStatus {
  return { fileHash: row.file_hash, parserType: row.parser_type, status: row.status, title: row.title,
    pageCount: row.page_count, errorCode: row.error_code, errorMessage: row.error_message, parserVersion: row.parser_version };
}
export function validateHash(hash: string): void {
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new DocumentParserError('INVALID_HASH', '文件 hash 无效');
}

export class DocumentStore {
  constructor(private readonly db: DatabaseSync) {}

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private row(hash: string): DocumentRow | undefined {
    validateHash(hash);
    return this.db.prepare('SELECT * FROM knowledge_documents WHERE file_hash=?').get(hash) as DocumentRow | undefined;
  }
  getStatus(hash: string): DocumentStatus | null { const row = this.row(hash); return row ? summary(row) : null; }
  needsReparse(hash: string) { const row = this.row(hash); return row?.status === 'completed' && !currentParser(row.parser_version); }
  getAttempt(hash: string): string | null { return this.row(hash)?.attempt_id ?? null; }
  recover(): string[] {
    this.db.prepare("UPDATE knowledge_documents SET status='pending', attempt_id=lower(hex(randomblob(16))), updated_at=? WHERE status='processing'")
      .run(new Date().toISOString());
    return (this.db.prepare("SELECT file_hash FROM knowledge_documents WHERE status='pending' ORDER BY created_at, id").all() as { file_hash: string }[]).map(row => row.file_hash);
  }
  schedule(hash: string, type: ParserType, title: string): DocumentStatus {
    validateHash(hash);
    const current = this.getStatus(hash);
    if (current && current.status !== 'failed' && !this.needsReparse(hash)) return current;
    const now = new Date().toISOString();
    this.db.prepare(`INSERT INTO knowledge_documents
      (id,file_hash,parser_type,status,title,page_count,created_at,updated_at,attempt_id)
      VALUES (?, ?, ?, 'pending', ?, 0, ?, ?, ?)
      ON CONFLICT(file_hash) DO UPDATE SET status='pending', page_count=0,
        error_code=NULL, error_message=NULL, updated_at=excluded.updated_at, attempt_id=excluded.attempt_id`)
      .run(`document_${hash}`, hash, type, title.slice(0, 1000), now, now, randomUUID());
    return this.getStatus(hash)!;
  }
  start(hash: string, attempt: string): boolean {
    return this.db.prepare("UPDATE knowledge_documents SET status='processing', updated_at=? WHERE file_hash=? AND attempt_id=? AND status='pending'")
      .run(new Date().toISOString(), hash, attempt).changes === 1;
  }
  requeue(hash: string, attempt: string): void {
    this.db.prepare("UPDATE knowledge_documents SET status='pending', updated_at=? WHERE file_hash=? AND attempt_id=? AND status='processing'")
      .run(new Date().toISOString(), hash, attempt);
  }
  complete(hash: string, attempt: string, content: DocumentContent): void {
    validateDocument(content, hash);
    this.transaction(() => {
      const row = this.row(hash);
      // A rescan/remove can delete this hash and cascade its job while the Worker runs.
      if (!row || row.attempt_id !== attempt || row.status !== 'processing') return;
      this.db.prepare('DELETE FROM knowledge_document_pages WHERE document_id=?').run(row.id);
      const insert = this.db.prepare('INSERT INTO knowledge_document_pages (id,document_id,page_number,content) VALUES (?,?,?,?)');
      for (const page of content.pages) insert.run(`${row.id}:${page.pageNumber}`, row.id, page.pageNumber, page.text);
      this.db.prepare(`UPDATE knowledge_documents SET parser_type=?, status='completed', title=?, page_count=?, parser_version=?,
        error_code=NULL, error_message=NULL, updated_at=? WHERE id=?`).run(content.parserType, content.title, content.pageCount, CURRENT_PARSER_VERSION, new Date().toISOString(), row.id);
    });
  }
  fail(hash: string, attempt: string, code: string, message: string): void {
    this.transaction(() => {
      const row = this.row(hash);
      if (!row || row.attempt_id !== attempt || row.status !== 'processing') return;
      this.db.prepare('DELETE FROM knowledge_document_pages WHERE document_id=?').run(row.id);
      this.db.prepare("UPDATE knowledge_documents SET status='failed',page_count=0,error_code=?,error_message=?,updated_at=? WHERE id=?")
        .run(code, message.slice(0, 500), new Date().toISOString(), row.id);
    });
  }
  getDocumentContent(hash: string): DocumentContent | null {
    const row = this.row(hash);
    if (!row) return null;
    const pages = row.status === 'completed'
      ? (this.db.prepare('SELECT page_number,content FROM knowledge_document_pages WHERE document_id=? ORDER BY page_number').all(row.id) as { page_number: number; content: string }[])
        .map(page => ({ pageNumber: page.page_number, text: page.content })) : [];
    return { fileHash: row.file_hash, title: row.title, parserType: row.parser_type, status: row.status, pageCount: row.page_count, pages };
  }
  ocrTarget(hash: string, page: number) {
    const row = this.row(hash);
    if (!row || row.status !== 'completed' || row.parser_type !== 'pdf' || !currentParser(row.parser_version)) {
      throw new Error('请先完成 PDF 文本层解析');
    }
    if (!Number.isInteger(page) || page < 1 || page > row.page_count) throw new Error('页码超出范围');
    const target = this.db.prepare(`SELECT p.id, p.content, o.engine FROM knowledge_document_pages p
      LEFT JOIN knowledge_ocr_pages o ON p.id=o.page_id WHERE p.document_id=? AND p.page_number=?`)
      .get(row.id, page) as { id: string; content: string; engine: string | null } | undefined;
    if (!target || (!target.engine && target.content.trim())) throw new Error('此页已有原生文字层，已跳过');
    return { id: target.id, version: row.parser_version, documentId: row.id };
  }

  applyOcr(hash: string, page: number, version: string, text: string) {
    return this.transaction(() => {
      const target = this.ocrTarget(hash, page);
      if (target.version !== version) throw new Error('解析版本已变化，请重新预览');
      const other = this.db.prepare('SELECT COALESCE(SUM(length(CAST(content AS BLOB))),0) AS bytes FROM knowledge_document_pages WHERE document_id=? AND id<>?')
        .get(target.documentId, target.id) as { bytes: number };
      if (!text.trim() || other.bytes + Buffer.byteLength(text) > 20 * 1024 * 1024) throw new Error('识别结果为空或超过文档文本上限');
      const next = CURRENT_PARSER_VERSION + '+ocr1-' + randomUUID();
      const now = new Date().toISOString();
      this.db.prepare('UPDATE knowledge_document_pages SET content=? WHERE id=?').run(text, target.id);
      this.db.prepare('UPDATE knowledge_documents SET parser_version=?,updated_at=? WHERE id=?').run(next, now, target.documentId);
      this.db.prepare('INSERT OR REPLACE INTO knowledge_ocr_pages(page_id,engine,applied_version,applied_at) VALUES (?,?,?,?)')
        .run(target.id, 'tesseract-chi_sim-v1', next, now);
      return next;
    });
  }

  getPageText(hash: string, pageNumber: number): string | null {
    if (!Number.isInteger(pageNumber) || pageNumber < 1) throw new DocumentParserError('INVALID_PAGE', '页码必须是正整数');
    const row = this.row(hash);
    if (!row || row.status !== 'completed') return null;
    return (this.db.prepare('SELECT content FROM knowledge_document_pages WHERE document_id=? AND page_number=?').get(row.id, pageNumber) as { content: string } | undefined)?.content ?? null;
  }
}

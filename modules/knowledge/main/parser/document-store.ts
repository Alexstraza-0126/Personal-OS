import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { CURRENT_PARSER_VERSION, DocumentParserError, validateDocument, type DocumentContent, type DocumentStatus, type ParserType } from '../../contracts/parser/document-types';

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
  needsReparse(hash: string) { const row = this.row(hash); return row?.status === 'completed' && row.parser_version !== CURRENT_PARSER_VERSION; }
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
  getPageText(hash: string, pageNumber: number): string | null {
    if (!Number.isInteger(pageNumber) || pageNumber < 1) throw new DocumentParserError('INVALID_PAGE', '页码必须是正整数');
    const row = this.row(hash);
    if (!row || row.status !== 'completed') return null;
    return (this.db.prepare('SELECT content FROM knowledge_document_pages WHERE document_id=? AND page_number=?').get(row.id, pageNumber) as { content: string } | undefined)?.content ?? null;
  }
}

import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { currentParser, type ParserType } from '../../contracts/parser/document-types';
import { contentFingerprint, createLocator, fragmentFromSource, isCitationSource } from './citation-fragment';
import type { CitationResolution, KnowledgeCitation, KnowledgeCitationSource } from '../../contracts/citation/citation-types';

export function createCitationSchema(db: DatabaseSync): void {
  // No cascading FK: stale citations must remain inspectable after their source disappears.
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_citations (
    id TEXT PRIMARY KEY, file_hash TEXT NOT NULL, document_id TEXT NOT NULL, parser_version TEXT NOT NULL,
    page_number INTEGER NOT NULL CHECK(page_number>=1), locator TEXT NOT NULL,
    content_fingerprint TEXT NOT NULL, created_at TEXT NOT NULL,
    file_changed INTEGER NOT NULL DEFAULT 0 CHECK(file_changed IN (0,1)),
    UNIQUE(file_hash,document_id,parser_version,page_number,locator,content_fingerprint)
  ); CREATE INDEX IF NOT EXISTS knowledge_citations_hash ON knowledge_citations(file_hash);`);
}
type CitationRow = { id: string; file_hash: string; document_id: string; parser_version: string; page_number: number;
  locator: string; content_fingerprint: string; created_at: string };
function citation(row: CitationRow): KnowledgeCitation {
  return { citationId: row.id, fileHash: row.file_hash, documentId: row.document_id, parserVersion: row.parser_version,
    pageNumber: row.page_number, locator: JSON.parse(row.locator), contentFingerprint: row.content_fingerprint, createdAt: row.created_at };
}
export class CitationStore {
  constructor(private readonly db: DatabaseSync) {}
  get(id: string): KnowledgeCitation | null {
    if (typeof id !== 'string' || !/^citation_[a-f0-9-]{36}$/.test(id)) throw new Error('引用 ID 无效');
    const row = this.db.prepare('SELECT * FROM knowledge_citations WHERE id=?').get(id) as CitationRow | undefined;
    return row ? citation(row) : null;
  }
  /** Only the persisted canonical object is accepted by the resolver. */
  canonical(input: KnowledgeCitation): KnowledgeCitation | null {
    if (!isCitationSource(input) || typeof input.citationId !== 'string') return null;
    let saved: KnowledgeCitation | null;
    try { saved = this.get(input.citationId); } catch { return null; }
    if (!saved || saved.createdAt !== input.createdAt || saved.fileHash !== input.fileHash || saved.documentId !== input.documentId
      || saved.parserVersion !== input.parserVersion || saved.pageNumber !== input.pageNumber || saved.contentFingerprint !== input.contentFingerprint
      || JSON.stringify(saved.locator) !== JSON.stringify(this.canonicalLocator(input))) return null;
    return saved;
  }
  private canonicalLocator(source: KnowledgeCitationSource) {
    const { kind, startOffset, endOffset, offsetUnit } = source.locator;
    return kind === 'line_range' ? { kind, startOffset, endOffset, offsetUnit, startLine: source.locator.startLine, endLine: source.locator.endLine }
      : { kind, startOffset, endOffset, offsetUnit };
  }
  inspect(source: KnowledgeCitationSource): CitationResolution {
    const invalid = (status: CitationResolution['status'], reason: string): CitationResolution =>
      ({ status, valid: false, reason, citation: null, file: null, pageNumber: null, sourceType: null, fragment: null });
    if (!isCitationSource(source)) return invalid('invalid_location', '引用定位信息无效');
    const active = this.db.prepare(`SELECT 1 FROM knowledge_files f JOIN knowledge_file_locations l ON l.file_id=f.id WHERE f.hash=? LIMIT 1`).get(source.fileHash);
    if (!active) {
      const changed = this.db.prepare('SELECT 1 FROM knowledge_citations WHERE file_hash=? AND file_changed=1 LIMIT 1').get(source.fileHash);
      return changed ? invalid('invalid_file_changed', '原位置已索引为其他内容') : invalid('missing_document', '文件没有当前索引位置');
    }
    const row = this.db.prepare('SELECT file_hash,parser_version,parser_type,status FROM knowledge_documents WHERE id=?').get(source.documentId) as
      { file_hash: string; parser_version: string; parser_type: ParserType; status: string } | undefined;
    if (!row || row.status !== 'completed') return invalid('missing_document', '文档尚无可用解析结果');
    if (row.file_hash !== source.fileHash) return invalid('invalid_file_changed', '文档身份与引用不一致');
    if (row.parser_version !== source.parserVersion || !currentParser(source.parserVersion)) return invalid('invalid_parser_version', '解析版本已变化，请重新解析并创建引用');
    const page = this.db.prepare(`SELECT substr(content,?,?) AS text,length(content) AS length,
      1+length(substr(content,1,?))-length(replace(substr(content,1,?),char(10),'')) AS start_line
      FROM knowledge_document_pages WHERE document_id=? AND page_number=?`)
      .get(source.locator.startOffset + 1, source.locator.endOffset - source.locator.startOffset, source.locator.startOffset,
        source.locator.startOffset, source.documentId, source.pageNumber) as { text: string; length: number; start_line: number } | undefined;
    if (!page || source.locator.endOffset > page.length || contentFingerprint(page.text) !== source.contentFingerprint) return invalid('invalid_location', '页面或片段内容已变化');
    const expected = createLocator(row.parser_type, source.locator.startOffset, page.text, page.start_line);
    if (JSON.stringify(expected) !== JSON.stringify(this.canonicalLocator(source))) return invalid('invalid_location', '定位类型或行号与解析内容不一致');
    return { status: 'valid', valid: true, citation: null, file: null, pageNumber: source.pageNumber, sourceType: row.parser_type,
      fragment: { ...fragmentFromSource(source), text: page.text } };
  }
  /** Bound the text in SQLite before it enters the main process. The anchor has
   * already been checked against the current file, page and parser version. */
  readWindow(source: KnowledgeCitationSource, direction: 'before' | 'around' | 'after', size: number) {
    const { startOffset, endOffset } = source.locator;
    const key = [source.documentId, source.pageNumber] as const;
    const page = this.db.prepare('SELECT length(content) AS n FROM knowledge_document_pages WHERE document_id=? AND page_number=?')
      .get(...key) as { n: number } | undefined;
    if (!page) throw new Error('引用页已失效');
    const center = Math.floor((startOffset + endOffset - size) / 2);
    const start = direction === 'after' ? endOffset : direction === 'before' ? Math.max(0, startOffset - size)
      : Math.max(0, Math.min(page.n - size, center));
    const end = direction === 'before' ? startOffset : Math.min(page.n, start + size);
    const row = this.db.prepare(`SELECT substr(content,?,?) AS text,
      1+length(substr(content,1,?))-length(replace(substr(content,1,?),char(10),'')) AS line
      FROM knowledge_document_pages WHERE document_id=? AND page_number=?`)
      .get(start + 1, end - start, start, start, ...key) as { text: string; line: number };
    return { ...row, start, before: start > 0, after: end < page.n };
  }
  create(source: KnowledgeCitationSource): KnowledgeCitation {
    const checked = this.inspect(source);
    if (!checked.valid) throw new Error(`无法创建引用：${checked.reason}`);
    const locator = JSON.stringify(this.canonicalLocator(source));
    this.db.prepare(`INSERT INTO knowledge_citations(id,file_hash,document_id,parser_version,page_number,locator,content_fingerprint,created_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(file_hash,document_id,parser_version,page_number,locator,content_fingerprint) DO NOTHING`)
      .run(`citation_${randomUUID()}`, source.fileHash, source.documentId, source.parserVersion, source.pageNumber, locator, source.contentFingerprint, new Date().toISOString());
    return citation(this.db.prepare(`SELECT * FROM knowledge_citations WHERE file_hash=? AND document_id=? AND parser_version=?
      AND page_number=? AND locator=? AND content_fingerprint=?`).get(source.fileHash, source.documentId, source.parserVersion, source.pageNumber, locator, source.contentFingerprint) as CitationRow);
  }
}

import type { DatabaseSync } from 'node:sqlite';
import { SEARCH_INDEX_VERSION, type KnowledgeSearchIndexInfo } from '../../contracts/search/search-types';

/** External-content FTS reuses the existing page text. Stable integer IDs survive VACUUM. */
export function createSearchSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_search_pages (
    id INTEGER PRIMARY KEY, page_id TEXT NOT NULL UNIQUE REFERENCES knowledge_document_pages(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS knowledge_search_meta (id INTEGER PRIMARY KEY CHECK(id=1), version TEXT NOT NULL, rebuilt_at TEXT NOT NULL);
  CREATE VIEW IF NOT EXISTS knowledge_search_content AS
    SELECT s.id AS rowid, p.content FROM knowledge_search_pages s JOIN knowledge_document_pages p ON p.id=s.page_id;
  CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_page_search USING fts5(
    content, content='knowledge_search_content', content_rowid='rowid', tokenize='trigram'
  );
  CREATE TRIGGER IF NOT EXISTS knowledge_search_insert AFTER INSERT ON knowledge_document_pages BEGIN
    INSERT INTO knowledge_search_pages(page_id) VALUES (new.id);
    INSERT INTO knowledge_page_search(rowid,content) SELECT id,new.content FROM knowledge_search_pages WHERE page_id=new.id;
  END;
  CREATE TRIGGER IF NOT EXISTS knowledge_search_delete BEFORE DELETE ON knowledge_document_pages BEGIN
    INSERT INTO knowledge_page_search(knowledge_page_search,rowid,content)
      SELECT 'delete',id,old.content FROM knowledge_search_pages WHERE page_id=old.id;
    DELETE FROM knowledge_search_pages WHERE page_id=old.id;
  END;
  CREATE TRIGGER IF NOT EXISTS knowledge_search_update AFTER UPDATE OF content ON knowledge_document_pages BEGIN
    INSERT INTO knowledge_page_search(knowledge_page_search,rowid,content)
      SELECT 'delete',id,old.content FROM knowledge_search_pages WHERE page_id=old.id;
    INSERT INTO knowledge_page_search(rowid,content) SELECT id,new.content FROM knowledge_search_pages WHERE page_id=new.id;
  END;`);
  const meta = db.prepare('SELECT version FROM knowledge_search_meta WHERE id=1').get() as { version: string } | undefined;
  if (meta?.version !== SEARCH_INDEX_VERSION) rebuildSearchIndex(db);
}
function rebuildSearchIndex(db: DatabaseSync): void {
  db.exec(`DELETE FROM knowledge_search_pages WHERE page_id NOT IN (SELECT id FROM knowledge_document_pages);
    INSERT OR IGNORE INTO knowledge_search_pages(page_id) SELECT id FROM knowledge_document_pages;
    INSERT INTO knowledge_page_search(knowledge_page_search) VALUES ('rebuild');
    INSERT INTO knowledge_page_search(knowledge_page_search,rank) VALUES ('integrity-check',1);`);
  db.prepare(`INSERT INTO knowledge_search_meta(id,version,rebuilt_at) VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version,rebuilt_at=excluded.rebuilt_at`).run(SEARCH_INDEX_VERSION, new Date().toISOString());
}
export class SearchStore {
  constructor(private readonly db: DatabaseSync) {}
  getInfo(): KnowledgeSearchIndexInfo {
    const meta = this.db.prepare('SELECT version,rebuilt_at FROM knowledge_search_meta WHERE id=1').get() as { version: string; rebuilt_at: string };
    const counts = this.db.prepare(`SELECT COUNT(*) AS pages,COUNT(DISTINCT d.file_hash) AS files
      FROM knowledge_search_pages s JOIN knowledge_document_pages p ON p.id=s.page_id
      JOIN knowledge_documents d ON d.id=p.document_id WHERE d.status='completed'
      AND EXISTS(SELECT 1 FROM knowledge_files f JOIN knowledge_file_locations l ON l.file_id=f.id WHERE f.hash=d.file_hash)`).get() as { pages: number; files: number };
    return { version: meta.version, rebuiltAt: meta.rebuilt_at, indexedPages: counts.pages, parsedFiles: counts.files };
  }
  rebuild(): KnowledgeSearchIndexInfo {
    this.db.exec('BEGIN IMMEDIATE');
    try { rebuildSearchIndex(this.db); this.db.exec('COMMIT'); return this.getInfo(); }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}

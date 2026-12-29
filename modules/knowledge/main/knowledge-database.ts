import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathKey, type IndexedLocation, type ScanDirectory } from './knowledge-indexer';
import type { KnowledgeFile, KnowledgeFilePage, KnowledgeFileQuery, KnowledgeFolder, KnowledgeLocation } from '../contracts/knowledge-types';
import { createDocumentSchema, DocumentStore, validateHash } from './parser/document-store';
import { createClassificationSchema, ClassificationStore } from './classification/classification-store';
import { createSearchSchema, SearchStore } from './search/search-store';
import { CitationStore, createCitationSchema } from './citation/citation-store';
import { createProfileSchema, ProfileStore } from './analysis/profile-store';
import { AssignmentSectionDetector, createAssignmentSchema } from './assignment/assignment-section-detector';
import { ExplorerStore, createExplorerSchema } from './explorer/explorer-store';

type FolderRow = { id: string; path: string; enabled: number; created_at: string; last_scan_at: string | null; file_count: number; location_count: number };
type LocationRow = { folder_id: string; path: string; filename: string; extension: string; size: number; created_at: string; modified_at: string };
type FileRow = LocationRow & { id: string; hash: string; indexed_at: string };
function location(row: LocationRow): KnowledgeLocation {
  return { path: row.path, filename: row.filename, extension: row.extension, size: row.size,
    createdAt: row.created_at, modifiedAt: row.modified_at, sourceFolderId: row.folder_id };
}

/** Separate Knowledge connection; no schema or document writes to PersonalOsStore. */
export class KnowledgeDatabase {
  private readonly db: DatabaseSync;
  readonly documents: DocumentStore;
  readonly classifications: ClassificationStore;
  readonly search: SearchStore;
  readonly citations: CitationStore;
  readonly profiles: ProfileStore;
  readonly assignments: AssignmentSectionDetector;
  readonly explorer: ExplorerStore;

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    try {
      // The v5 migration rebuilds only the file identity table. Validate all FKs before committing.
      this.db.exec('PRAGMA foreign_keys = OFF; PRAGMA busy_timeout = 5000; PRAGMA journal_mode=WAL;');
      const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
      if (version.user_version > 8) throw new Error('资料索引来自较新版本，请升级应用');
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS knowledge_folders (
          id TEXT PRIMARY KEY, path TEXT NOT NULL, path_key TEXT NOT NULL UNIQUE,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
          created_at TEXT NOT NULL, last_scan_at TEXT
        );
        CREATE TABLE IF NOT EXISTS knowledge_files (
          id TEXT PRIMARY KEY, folder_id TEXT REFERENCES knowledge_folders(id) ON DELETE SET NULL,
          path TEXT NOT NULL, filename TEXT NOT NULL, extension TEXT NOT NULL,
          size INTEGER NOT NULL CHECK(size >= 0), hash TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL, modified_at TEXT NOT NULL, indexed_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS knowledge_file_locations (
          folder_id TEXT NOT NULL REFERENCES knowledge_folders(id), path_key TEXT NOT NULL,
          file_id TEXT NOT NULL REFERENCES knowledge_files(id), path TEXT NOT NULL,
          filename TEXT NOT NULL, extension TEXT NOT NULL, size INTEGER NOT NULL CHECK(size >= 0),
          created_at TEXT NOT NULL, modified_at TEXT NOT NULL, indexed_at TEXT NOT NULL,
          PRIMARY KEY(folder_id, path_key)
        );
        CREATE INDEX IF NOT EXISTS knowledge_locations_file ON knowledge_file_locations(file_id);
      `);
      const fileColumns = this.db.prepare('PRAGMA table_info(knowledge_files)').all() as { name: string; notnull: number }[];
      if (fileColumns.find(column => column.name === 'folder_id')?.notnull) {
        this.db.exec(`CREATE TABLE knowledge_files_v5 (
          id TEXT PRIMARY KEY, folder_id TEXT REFERENCES knowledge_folders(id) ON DELETE SET NULL,
          path TEXT NOT NULL, filename TEXT NOT NULL, extension TEXT NOT NULL,
          size INTEGER NOT NULL CHECK(size >= 0), hash TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL, modified_at TEXT NOT NULL, indexed_at TEXT NOT NULL
        );
        INSERT INTO knowledge_files_v5 SELECT * FROM knowledge_files;
        DROP TABLE knowledge_files;
        ALTER TABLE knowledge_files_v5 RENAME TO knowledge_files;`);
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS knowledge_files_folder ON knowledge_files(folder_id);');
      createDocumentSchema(this.db);
      createClassificationSchema(this.db);
      const columns = this.db.prepare('PRAGMA table_info(knowledge_documents)').all() as { name: string }[];
      if (!columns.some(column => column.name === 'parser_version')) this.db.exec("ALTER TABLE knowledge_documents ADD COLUMN parser_version TEXT NOT NULL DEFAULT 'document-parser-v1'");
      createSearchSchema(this.db);
      createCitationSchema(this.db);
      createProfileSchema(this.db);
      createAssignmentSchema(this.db);
      createExplorerSchema(this.db);
      this.createExcludedReviews();
      if (version.user_version < 8) new ExplorerStore(this.db).backfill();
      if (this.db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('资料库关联校验失败，迁移已取消');
      this.db.exec('PRAGMA user_version = 8; COMMIT; PRAGMA foreign_keys=ON;');
      this.documents = new DocumentStore(this.db);
      this.classifications = new ClassificationStore(this.db);
      this.search = new SearchStore(this.db);
      this.citations = new CitationStore(this.db);
      this.profiles = new ProfileStore(this.db);
      this.assignments = new AssignmentSectionDetector(this.db);
      this.explorer = new ExplorerStore(this.db);
    } catch (error) { this.db.close(); throw error; }
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = operation(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  // data_version tracks other connections, total_changes tracks this one.
  explorerRevision() {
    return this.db.prepare('SELECT total_changes() AS local, data_version AS external FROM pragma_data_version').get();
  }

  listFolders(): KnowledgeFolder[] {
    const rows = this.db.prepare(`SELECT f.*,
      (SELECT COUNT(DISTINCT file_id) FROM knowledge_file_locations WHERE folder_id=f.id) AS file_count,
      (SELECT COUNT(*) FROM knowledge_file_locations WHERE folder_id=f.id) AS location_count
      FROM knowledge_folders f ORDER BY created_at, id`).all() as FolderRow[];
    return rows.map(row => ({ id: row.id, path: row.path, enabled: Boolean(row.enabled), createdAt: row.created_at,
      lastScanTime: row.last_scan_at, fileCount: row.file_count, locationCount: row.location_count }));
  }

  getFolder(id: string): KnowledgeFolder {
    if (typeof id !== 'string') throw new Error('资料目录 ID 无效');
    const folder = this.listFolders().find(item => item.id === id);
    if (!folder) throw new Error('资料目录不存在');
    return folder;
  }

  addFolder(folderPath: string): KnowledgeFolder {
    this.db.prepare(`INSERT INTO knowledge_folders (id, path, path_key, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(path_key) DO NOTHING`).run(randomUUID(), folderPath, pathKey(folderPath), new Date().toISOString());
    return this.listFolders().find(item => pathKey(item.path) === pathKey(folderPath))!;
  }

  setFolderEnabled(id: string, enabled: boolean): KnowledgeFolder {
    this.getFolder(id);
    if (typeof enabled !== 'boolean') throw new Error('启用状态无效');
    this.db.prepare('UPDATE knowledge_folders SET enabled=? WHERE id=?').run(Number(enabled), id);
    return this.getFolder(id);
  }

  private createExcludedReviews() {
    const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_excluded_reviews'").get();
    this.db.exec(`CREATE TABLE IF NOT EXISTS knowledge_excluded_reviews (
      folder_id TEXT NOT NULL REFERENCES knowledge_folders(id) ON DELETE CASCADE,
      path_key TEXT NOT NULL,
      file_hash TEXT NOT NULL REFERENCES knowledge_classification_reviews(file_hash) ON DELETE CASCADE,
      PRIMARY KEY(folder_id,path_key)
    );
    CREATE INDEX IF NOT EXISTS knowledge_excluded_reviews_hash ON knowledge_excluded_reviews(file_hash);`);
    if (exists) return;
    // Earlier v8 builds could keep the last excluded path only on the content row.
    const legacy = this.db.prepare(`SELECT f.folder_id,f.path,f.hash FROM knowledge_files f
      JOIN knowledge_folders root ON root.id=f.folder_id
      JOIN knowledge_classification_reviews r ON r.file_hash=f.hash
      WHERE NOT EXISTS(SELECT 1 FROM knowledge_file_locations WHERE file_id=f.id)
        AND NOT EXISTS(SELECT 1 FROM knowledge_citations WHERE file_hash=f.hash)
        AND NOT EXISTS(SELECT 1 FROM knowledge_document_profiles WHERE file_hash=f.hash)
        AND NOT EXISTS(SELECT 1 FROM knowledge_assignment_sections WHERE file_hash=f.hash)
        AND NOT EXISTS(SELECT 1 FROM knowledge_document_profile_overrides WHERE file_hash=f.hash)`)
      .all() as { folder_id: string; path: string; hash: string }[];
    const insert = this.db.prepare('INSERT INTO knowledge_excluded_reviews(folder_id,path_key,file_hash) VALUES(?,?,?)');
    for (const row of legacy) insert.run(row.folder_id, pathKey(row.path), row.hash);
  }

  /** Capture reviewed locations before replacing this root. Never expose them as active copies. */
  private replaceExcludedReviews(folderId: string, excludedKeys: readonly string[]) {
    const excluded = new Set(excludedKeys);
    const candidates = excluded.size ? this.db.prepare(`
      SELECT path_key,file_hash FROM knowledge_excluded_reviews WHERE folder_id=?
      UNION ALL
      SELECT l.path_key,f.hash FROM knowledge_file_locations l
      JOIN knowledge_files f ON f.id=l.file_id
      JOIN knowledge_classification_reviews r ON r.file_hash=f.hash
      WHERE l.folder_id=?`).all(folderId, folderId) as { path_key: string; file_hash: string }[] : [];
    this.db.prepare('DELETE FROM knowledge_excluded_reviews WHERE folder_id=?').run(folderId);
    const keep = this.db.prepare(`INSERT INTO knowledge_excluded_reviews(folder_id,path_key,file_hash) VALUES(?,?,?)
      ON CONFLICT(folder_id,path_key) DO UPDATE SET file_hash=excluded.file_hash`);
    for (const item of candidates) {
      let directory = path.dirname(item.path_key);
      while (directory !== path.dirname(directory)) {
        if (excluded.has(directory)) { keep.run(folderId, item.path_key, item.file_hash); break; }
        directory = path.dirname(directory);
      }
    }
  }

  /** Re-elect a surviving path after removals. Duplicate paths never become duplicate content. */
  private reconcile() {
    this.db.prepare(`DELETE FROM knowledge_files WHERE NOT EXISTS
      (SELECT 1 FROM knowledge_file_locations WHERE file_id=knowledge_files.id)
      AND NOT EXISTS(SELECT 1 FROM knowledge_citations WHERE file_hash=knowledge_files.hash)
      AND NOT EXISTS(SELECT 1 FROM knowledge_document_profiles WHERE file_hash=knowledge_files.hash)
      AND NOT EXISTS(SELECT 1 FROM knowledge_assignment_sections WHERE file_hash=knowledge_files.hash)
      AND NOT EXISTS(SELECT 1 FROM knowledge_document_profile_overrides WHERE file_hash=knowledge_files.hash)
      AND NOT EXISTS(SELECT 1 FROM knowledge_excluded_reviews WHERE file_hash=knowledge_files.hash)`).run();
    this.db.exec(`UPDATE knowledge_files SET (folder_id, path, filename, extension, size, created_at, modified_at, indexed_at) =
      (SELECT folder_id, path, filename, extension, size, created_at, modified_at, indexed_at
       FROM knowledge_file_locations WHERE file_id=knowledge_files.id ORDER BY path_key, folder_id LIMIT 1)
       WHERE EXISTS(SELECT 1 FROM knowledge_file_locations WHERE file_id=knowledge_files.id);`);
  }

  removeFolder(id: string): void {
    this.getFolder(id);
    this.transaction(() => {
      this.db.prepare('DELETE FROM knowledge_file_locations WHERE folder_id=?').run(id);
      this.db.prepare('DELETE FROM knowledge_folders WHERE id=?').run(id);
      this.reconcile();
    });
  }

  replaceFolderSnapshot(id: string, files: IndexedLocation[], scannedAt: string, directories?: ScanDirectory[], excludedKeys: string[] = []): KnowledgeFolder {
    if (!this.getFolder(id).enabled) throw new Error('该目录已暂停索引');
    this.transaction(() => {
      this.replaceExcludedReviews(id, excludedKeys);
      const changedHashes = new Set<string>();
      const previousHash = this.db.prepare(`SELECT f.hash FROM knowledge_file_locations l JOIN knowledge_files f ON f.id=l.file_id
        WHERE l.folder_id=? AND l.path_key=? AND f.hash<>?`);
      const markChanged = this.db.prepare(`UPDATE knowledge_citations SET file_changed=1 WHERE file_hash IN (
        SELECT f.hash FROM knowledge_file_locations l JOIN knowledge_files f ON f.id=l.file_id
        WHERE l.folder_id=? AND l.path_key=? AND f.hash<>?)`);
      for (const file of files) {
        const previous = previousHash.get(id, pathKey(file.path), file.hash) as { hash: string } | undefined;
        if (previous) changedHashes.add(previous.hash);
        markChanged.run(id, pathKey(file.path), file.hash);
      }
      this.db.prepare('DELETE FROM knowledge_file_locations WHERE folder_id=?').run(id);
      const content = this.db.prepare(`INSERT INTO knowledge_files
        (id, folder_id, path, filename, extension, size, hash, created_at, modified_at, indexed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(hash) DO NOTHING`);
      const entry = this.db.prepare(`INSERT INTO knowledge_file_locations
        (folder_id, path_key, file_id, path, filename, extension, size, created_at, modified_at, indexed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const file of files) {
        // Content-addressed IDs survive moves even when the source is scanned before the destination.
        const fileId = `knowledge_${file.hash}`;
        content.run(fileId, id, file.path, file.filename, file.extension, file.size, file.hash, file.createdAt, file.modifiedAt, scannedAt);
        entry.run(id, pathKey(file.path), fileId, file.path, file.filename, file.extension, file.size, file.createdAt, file.modifiedAt, scannedAt);
      }
      const invalidate = this.db.prepare(`UPDATE knowledge_assignment_sections SET status='invalid',invalid_reason='invalid_file_changed',updated_at=?
        WHERE file_hash=? AND NOT EXISTS(SELECT 1 FROM knowledge_files f JOIN knowledge_file_locations l ON l.file_id=f.id WHERE f.hash=knowledge_assignment_sections.file_hash)`);
      for (const hash of changedHashes) invalidate.run(scannedAt, hash);
      this.explorer.replace(id, this.getFolder(id).path, files, directories ?? [{ path: this.getFolder(id).path, modifiedAt: '' }], excludedKeys);
      this.reconcile();
      this.db.prepare('UPDATE knowledge_folders SET last_scan_at=? WHERE id=?').run(scannedAt, id);
    });
    return this.getFolder(id);
  }

  listFiles(options: KnowledgeFileQuery = {}): KnowledgeFilePage {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('搜索参数无效');
    const { query = '', folderId = '', limit = 100, offset = 0 } = options;
    if (typeof query !== 'string' || query.length > 500 || typeof folderId !== 'string'
      || !Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(offset) || offset < 0) throw new Error('搜索参数无效');
    const filter = `EXISTS (SELECT 1 FROM knowledge_file_locations l WHERE l.file_id=f.id
      AND (?='' OR l.folder_id=?) AND (?='' OR instr(lower(l.filename), lower(?))>0 OR instr(lower(l.path), lower(?))>0))`;
    const args = [folderId, folderId, query.trim(), query.trim(), query.trim()];
    const total = (this.db.prepare(`SELECT COUNT(*) AS total FROM knowledge_files f WHERE ${filter}`).get(...args) as { total: number }).total;
    const rows = this.db.prepare(`SELECT f.* FROM knowledge_files f WHERE ${filter}
      ORDER BY filename COLLATE NOCASE, id LIMIT ? OFFSET ?`).all(...args, limit, offset) as FileRow[];
    const locations = this.db.prepare('SELECT * FROM knowledge_file_locations WHERE file_id=? ORDER BY path_key, folder_id');
    const files: KnowledgeFile[] = rows.map(row => ({ ...location(row), id: row.id, hash: row.hash, indexedAt: row.indexed_at,
      locations: (locations.all(row.id) as LocationRow[]).map(location) }));
    return { files, total };
  }

  getFile(hash: string): KnowledgeFile | null {
    validateHash(hash);
    const row = this.db.prepare(`SELECT * FROM knowledge_files WHERE hash=?
      AND EXISTS(SELECT 1 FROM knowledge_file_locations WHERE file_id=knowledge_files.id)`).get(hash) as FileRow | undefined;
    if (!row) return null;
    const locations = this.db.prepare('SELECT * FROM knowledge_file_locations WHERE file_id=? ORDER BY path_key, folder_id').all(row.id) as LocationRow[];
    return { ...location(row), id: row.id, hash: row.hash, indexedAt: row.indexed_at, locations: locations.map(location) };
  }

  hasActiveFile(hash: string): boolean {
    validateHash(hash);
    return Boolean(this.db.prepare(`SELECT 1 FROM knowledge_files f
      JOIN knowledge_file_locations l ON l.file_id=f.id
      JOIN knowledge_folders k ON k.id=l.folder_id
      WHERE f.hash=? AND k.enabled=1 LIMIT 1`).get(hash));
  }

  close(): void { this.db.close(); }
}

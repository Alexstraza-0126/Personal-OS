import type { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { pathKey, type IndexedLocation, type ScanDirectory } from '../knowledge-indexer';
import { CURRENT_PARSER_VERSION } from '../../contracts/parser/document-types';
import { ANALYSIS_VERSION } from '../../contracts/analysis/analysis-types';
import type { ExplorerNode } from '../../contracts/explorer/explorer-types';

export function createExplorerSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_explorer_nodes (
    folder_id TEXT NOT NULL REFERENCES knowledge_folders(id) ON DELETE CASCADE, path_key TEXT NOT NULL,
    parent_key TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('directory','file')),
    file_hash TEXT, extension TEXT NOT NULL, size INTEGER NOT NULL, modified_at TEXT NOT NULL,
    missing INTEGER NOT NULL DEFAULT 0 CHECK(missing IN (0,1)), recognized_hash TEXT,
    PRIMARY KEY(folder_id,path_key)
  ); CREATE INDEX IF NOT EXISTS knowledge_explorer_parent ON knowledge_explorer_nodes(folder_id,parent_key);
  CREATE INDEX IF NOT EXISTS knowledge_explorer_hash ON knowledge_explorer_nodes(file_hash);`);
}
type Row = { folder_id: string; path_key: string; parent_key: string; path: string; name: string; kind: ExplorerNode['kind']; file_hash: string | null;
  extension: string; size: number; modified_at: string; missing: number; recognized_hash: string | null };
export type ExplorerSnapshot = ExplorerNode & { documentTitle: string | null; cachedCategory: string | null; manualCategory: string | null; legacyCategory: string | null;
  cachedCourse: string | null; manualCourse: string | null; confidence: number | null; contentCourses: string[]; documentStatus: string | null; parserVersion: string | null; assignmentCount: number; hasAssignment: boolean };
function node(row: Row): ExplorerNode { return { folderId: row.folder_id, key: row.path_key, parentKey: row.parent_key, path: row.path, name: row.name, kind: row.kind,
  hash: row.file_hash, extension: row.extension, size: row.size, modifiedAt: row.modified_at, missing: !!row.missing, recognizedHash: row.recognized_hash }; }

/** A metadata-only browser snapshot. The original file identity/location tables remain authoritative. */
export class ExplorerStore {
  constructor(private readonly db: DatabaseSync) {}
  replace(folderId: string, root: string, files: IndexedLocation[], directories: ScanDirectory[], excludedKeys: string[] = []) {
    this.db.prepare('UPDATE knowledge_explorer_nodes SET missing=1 WHERE folder_id=?').run(folderId);
    const insert = this.db.prepare(`INSERT INTO knowledge_explorer_nodes(folder_id,path_key,parent_key,path,name,kind,file_hash,extension,size,modified_at)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(folder_id,path_key) DO UPDATE SET parent_key=excluded.parent_key,path=excluded.path,name=excluded.name,kind=excluded.kind,
        recognized_hash=CASE WHEN knowledge_explorer_nodes.file_hash=excluded.file_hash THEN knowledge_explorer_nodes.recognized_hash ELSE NULL END,
        file_hash=excluded.file_hash,extension=excluded.extension,size=excluded.size,modified_at=excluded.modified_at,missing=0`);
    for (const directory of directories) insert.run(folderId, pathKey(directory.path), pathKey(directory.path) === pathKey(root) ? '' : pathKey(path.dirname(directory.path)), directory.path, path.basename(directory.path), 'directory', null, '', 0, directory.modifiedAt);
    for (const file of files) insert.run(folderId, pathKey(file.path), pathKey(path.dirname(file.path)), file.path, file.filename, 'file', file.hash, file.extension, file.size, file.modifiedAt);
    // Exclusion is intentional. Only retire old nodes in this root, inside the
    // successful snapshot transaction. Ordinary missing entries remain visible.
    if (excludedKeys.length) {
      const excluded = new Set(excludedKeys);
      const stale = this.db.prepare('SELECT path_key,kind FROM knowledge_explorer_nodes WHERE folder_id=? AND missing=1')
        .all(folderId) as Pick<Row, 'path_key' | 'kind'>[];
      const remove = this.db.prepare('DELETE FROM knowledge_explorer_nodes WHERE folder_id=? AND path_key=?');
      const rootKey = pathKey(root);
      for (const row of stale) {
        let parent = row.kind === 'directory' ? row.path_key : path.dirname(row.path_key);
        while (parent !== rootKey && parent !== path.dirname(parent)) {
          if (excluded.has(parent)) { remove.run(folderId, row.path_key); break; }
          parent = path.dirname(parent);
        }
      }
    }
    // Same-content moves are represented by the surviving location, not an extra missing file.
    this.db.exec(`DELETE FROM knowledge_explorer_nodes WHERE missing=1 AND kind='file' AND EXISTS(
      SELECT 1 FROM knowledge_files f JOIN knowledge_file_locations l ON l.file_id=f.id WHERE f.hash=knowledge_explorer_nodes.file_hash)`);
  }
  backfill() {
    const folders = this.db.prepare('SELECT id,path FROM knowledge_folders').all() as { id: string; path: string }[];
    for (const folder of folders) {
      const rows = this.db.prepare('SELECT l.*,f.hash FROM knowledge_file_locations l JOIN knowledge_files f ON f.id=l.file_id WHERE l.folder_id=?').all(folder.id) as
        { path: string; filename: string; extension: string; size: number; created_at: string; modified_at: string; hash: string }[];
      const directories = new Set([folder.path]);
      for (const row of rows) { let parent = path.dirname(row.path); while (parent !== path.dirname(parent) && path.relative(folder.path, parent) !== '..' && !path.relative(folder.path, parent).startsWith(`..${path.sep}`)) { directories.add(parent); if (pathKey(parent) === pathKey(folder.path)) break; parent = path.dirname(parent); } }
      this.replace(folder.id, folder.path, rows.map(row => ({ ...row, filename: row.filename, createdAt: row.created_at, modifiedAt: row.modified_at, sourceFolderId: folder.id })),
        [...directories].map(directory => ({ path: directory, modifiedAt: '' })));
    }
  }
  directories(folderId: string) { return (this.db.prepare("SELECT * FROM knowledge_explorer_nodes WHERE folder_id=? AND kind='directory' ORDER BY path_key").all(folderId) as Row[]).map(node); }
  get(folderId: string, key: string) { const row = this.db.prepare('SELECT * FROM knowledge_explorer_nodes WHERE folder_id=? AND path_key=?').get(folderId, key) as Row | undefined; return row ? node(row) : null; }
  markRecognized(hash: string) { this.db.prepare('UPDATE knowledge_explorer_nodes SET recognized_hash=? WHERE file_hash=? AND missing=0').run(hash, hash); }
  snapshot(folderId: string, includeTitles = false): ExplorerSnapshot[] {
    const rows = this.db.prepare(`SELECT n.*,d.status AS document_status,d.parser_version,
      CASE WHEN ? AND d.status='completed' AND NOT EXISTS (
        SELECT 1 FROM knowledge_file_locations l WHERE l.file_id='knowledge_'||n.file_hash AND l.folder_id<>n.folder_id
      ) THEN d.title END AS document_title,
      p.category AS cached_category,p.course_name AS cached_course,p.confidence,p.hints_json,
      o.category AS manual_category,o.course_name AS manual_course,r.category AS legacy_category,
      COALESCE(s.n,0) AS assignment_count,COALESCE(s.has_assignment,0) AS has_assignment
      FROM knowledge_explorer_nodes n LEFT JOIN knowledge_documents d ON d.file_hash=n.file_hash
      LEFT JOIN knowledge_document_profiles p ON p.file_hash=n.file_hash AND p.parser_version=d.parser_version AND p.parser_version=? AND p.analysis_version=? AND p.status='completed'
      LEFT JOIN knowledge_document_profile_overrides o ON o.file_hash=n.file_hash
      LEFT JOIN knowledge_classification_reviews r ON r.file_hash=n.file_hash
      LEFT JOIN (SELECT file_hash,source_parser_version,count(*) AS n,max(section_type='assignment') AS has_assignment FROM knowledge_assignment_sections
        WHERE status IN ('candidate','confirmed') GROUP BY file_hash,source_parser_version) s ON s.file_hash=n.file_hash AND s.source_parser_version=d.parser_version AND d.parser_version=?
      WHERE n.folder_id=?`).all(Number(includeTitles), CURRENT_PARSER_VERSION, ANALYSIS_VERSION, CURRENT_PARSER_VERSION, folderId) as
      (Row & { document_title: string | null; document_status: string | null; parser_version: string | null; cached_category: string | null; cached_course: string | null; confidence: number | null; manual_category: string | null; manual_course: string | null; legacy_category: string | null; hints_json: string | null; assignment_count: number; has_assignment: number })[];
    return rows.map(row => ({ ...node(row), documentTitle: row.document_title, cachedCategory: row.cached_category, manualCategory: row.manual_category, legacyCategory: row.legacy_category,
      cachedCourse: row.cached_course, manualCourse: row.manual_course, confidence: row.confidence, contentCourses: row.hints_json ? JSON.parse(row.hints_json).contentCourses ?? [] : [],
      documentStatus: row.document_status, parserVersion: row.parser_version, assignmentCount: row.document_status === 'completed' ? row.assignment_count : 0, hasAssignment: !!row.has_assignment }));
  }
}

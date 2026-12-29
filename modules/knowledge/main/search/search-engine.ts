import { DatabaseSync } from 'node:sqlite';
import type { KnowledgeCategory } from '../../contracts/classification/classification-types';
import type { ParserType } from '../../contracts/parser/document-types';
import { asciiLower, highlightRanges, normalizeSearchQuery } from './search-query';
import type { KnowledgeSearchQuery, KnowledgeSearchResult } from '../../contracts/search/search-types';
import { contentFingerprint, createLocator, fragmentFromSource } from '../citation/citation-fragment';
import { ANALYSIS_VERSION, type DocumentCategory } from '../../contracts/analysis/analysis-types';

export type SearchScope = {
  folderIds: string[];
  fileHashes?: string[];
  locations?: [hash: string, folderId: string, key: string][];
};

/** Runs in a read-only Worker. A single read transaction keeps counts/results on one snapshot. */
export function searchDocumentPages(filename: string, options: KnowledgeSearchQuery, scope?: SearchScope): KnowledgeSearchResult {
  const request = normalizeSearchQuery(options);
  const { query, category, folderId, limit, offset, terms, match } = request;
  const empty = { query, limit, offset, hits: [], totalPages: 0, totalFiles: 0 };
  if (!query && category === 'all' && !folderId && request.courseName === undefined) return empty;
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN;');
    const params: (string | number)[] = [], conditions = ["d.status='completed'",
      'EXISTS(SELECT 1 FROM knowledge_file_locations current_location WHERE current_location.file_id=f.id)'];
    if (match) { conditions.push('knowledge_page_search MATCH ?'); params.push(match); }
    // Two-character Chinese terms use literal scans; longer terms also get a literal post-filter.
    for (const term of terms) { conditions.push('instr(lower(p.content),lower(?))>0'); params.push(term); }
    if (folderId) {
      conditions.push('EXISTS(SELECT 1 FROM knowledge_file_locations l WHERE l.file_id=f.id AND l.folder_id=?)'); params.push(folderId);
    }
    // Rank across the entire active library, excluding inactive roots before LIMIT.
    if (scope) {
      conditions.push(`EXISTS(SELECT 1 FROM knowledge_file_locations l WHERE l.file_id=f.id
        AND l.folder_id IN (SELECT value FROM json_each(?)))`);
      params.push(JSON.stringify(scope.folderIds));
      if (scope.fileHashes) {
        conditions.push('d.file_hash IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(scope.fileHashes));
      }
    }
    const effectiveCategory = "COALESCE(o.category,r.category,CASE WHEN ap.status='completed' THEN ap.category END,json_extract(c.result_json,'$.category'))";
    if (category === 'unclassified') conditions.push(`${effectiveCategory} IS NULL`);
    else if (category === 'courseware') conditions.push(`${effectiveCategory} IN ('courseware','course_material','lecture_slide')`);
    else if (category === 'notes' || category === 'note') conditions.push(`${effectiveCategory} IN ('notes','note')`);
    else if (category === 'course_material') conditions.push(`${effectiveCategory} IN ('courseware','course_material')`);
    else if (category !== 'all') { conditions.push(`${effectiveCategory}=?`); params.push(category); }
    // Restrict locations in the same read transaction as totals and ranking.
    // Rank duplicate locations separately so a page still contributes only once.
    const scoped = scope?.locations !== undefined;
    const locationJoin = scoped ? `JOIN (
      SELECT l.file_id,l.folder_id,l.path_key,l.path,l.filename,
        row_number() OVER (PARTITION BY l.file_id ORDER BY l.path_key,l.folder_id) AS rn,
        count(*) OVER (PARTITION BY l.file_id) AS copies
      FROM json_each(?) choice
      JOIN knowledge_file_locations l ON l.folder_id = json_extract(choice.value, '$[1]')
        AND l.path_key = json_extract(choice.value, '$[2]')
      JOIN knowledge_files original ON original.id=l.file_id AND original.hash=json_extract(choice.value, '$[0]')
    ) picked ON picked.file_id=f.id AND picked.rn=1` : '';
    if (scoped) params.unshift(JSON.stringify(scope.locations));
    const from = `FROM knowledge_search_pages s
      ${match ? 'JOIN knowledge_page_search ON knowledge_page_search.rowid=s.id' : ''}
      JOIN knowledge_document_pages p ON p.id=s.page_id JOIN knowledge_documents d ON d.id=p.document_id
      JOIN knowledge_files f ON f.hash=d.file_hash
      ${locationJoin}
      LEFT JOIN knowledge_document_profile_overrides o ON o.file_hash=d.file_hash
      LEFT JOIN knowledge_document_profiles ap ON ap.file_hash=d.file_hash AND ap.parser_version=d.parser_version AND ap.analysis_version='${ANALYSIS_VERSION}'
      LEFT JOIN knowledge_classification_reviews r ON r.file_hash=d.file_hash
      LEFT JOIN knowledge_classifications c ON c.id=(SELECT id FROM knowledge_classifications
        WHERE file_hash=d.file_hash AND status='completed' ORDER BY requested_order DESC LIMIT 1)
      WHERE ${conditions.join(' AND ')}`;
    const totals = db.prepare(`SELECT COUNT(*) AS pages,COUNT(DISTINCT d.file_hash) AS files ${from}`).get(...params) as { pages: number; files: number };
    // Only a bounded substring crosses the Worker boundary. SQL substr counts Unicode code points.
    const start = terms.length ? 'max(1,instr(lower(p.content),lower(?))-60)' : '1';
    const rows = db.prepare(`SELECT d.id AS document_id,d.file_hash,
      ${scoped ? 'picked.filename,picked.path,picked.folder_id,picked.path_key,d.title' : 'f.filename,f.path,d.title'},d.parser_type,d.parser_version,p.page_number,
      ${effectiveCategory} AS category,CASE WHEN o.category IS NOT NULL OR r.category IS NOT NULL THEN 'manual' WHEN (ap.status='completed' AND ap.category IS NOT NULL) OR c.id IS NOT NULL THEN 'ai' END AS category_source,
      substr(p.content,${start},240) AS snippet,${start} AS snippet_start,length(p.content) AS content_length,
      ${scoped ? 'picked.copies' : '(SELECT COUNT(*) FROM knowledge_file_locations l WHERE l.file_id=f.id)'} AS location_count
      ${from} ORDER BY ${match ? 'bm25(knowledge_page_search),' : ''} ${scoped ? 'picked' : 'f'}.filename COLLATE NOCASE,d.file_hash,p.page_number LIMIT ? OFFSET ?`)
      .all(...(terms.length ? [terms[0], terms[0]] : []), ...params, limit, offset) as {
        folder_id?: string; path_key?: string; document_id: string; file_hash: string; filename: string; path: string; title: string; parser_type: ParserType; parser_version: string;
        page_number: number; category: KnowledgeCategory | DocumentCategory | null; category_source: 'manual' | 'ai' | null;
        snippet: string; snippet_start: number; content_length: number; location_count: number;
      }[];
    const location = db.prepare(`SELECT path,filename,folder_id,path_key FROM knowledge_file_locations
      WHERE file_id=? AND (?='' OR folder_id=?) ORDER BY path_key, folder_id LIMIT 1`);
    // Text parsers derive titles from filenames. Older caches may retain the stem of another indexed copy.
    // Treat explicit titles and metadata from formats with embedded titles as authoritative.
    const derived = db.prepare(`SELECT 1 FROM knowledge_file_locations WHERE file_id=?
      AND (filename=? OR substr(filename,1,length(filename)-length(extension)-1)=?) LIMIT 1`);
    const line = db.prepare(`SELECT 1+length(substr(content,1,?))-length(replace(substr(content,1,?),char(10),'')) AS start_line
      FROM knowledge_document_pages WHERE document_id=? AND page_number=?`);
    const extra = db.prepare(`SELECT substr(content, max(1, instr(lower(content), lower(?1))-60), 240) AS snippet,
      max(0, instr(lower(content), lower(?1))-61) AS offset
      FROM knowledge_document_pages WHERE document_id=?2 AND page_number=?3`);
    const hits = rows.map(row => {
      const copy = row.folder_id && row.path_key ? row :
        location.get('knowledge_' + row.file_hash, folderId, folderId) as
        { path: string; filename: string; folder_id: string; path_key: string };
      if (!copy?.folder_id || !copy.path_key) throw new Error('没有可用的登记位置，请重新检索');
      const useStem = (row.parser_type === 'txt' || row.parser_type === 'markdown')
        && derived.get('knowledge_' + row.file_hash, row.title, row.title);
      const title = useStem ? copy.filename.replace(/\.[^.]+$/, '').slice(0, 1000) : row.title;
      const startOffset = row.snippet_start - 1;
      const startLine = row.parser_type === 'txt' || row.parser_type === 'markdown'
        ? (line.get(startOffset, startOffset, row.document_id, row.page_number) as { start_line: number }).start_line : 1;
      const source = { fileHash: row.file_hash, documentId: row.document_id, parserVersion: row.parser_version, pageNumber: row.page_number,
        locator: createLocator(row.parser_type, startOffset, row.snippet, startLine), contentFingerprint: contentFingerprint(row.snippet) };
      const additional = [];
      const covered = [asciiLower(row.snippet)];
      for (const term of terms.slice(1)) {
        if (covered.some(text => text.includes(asciiLower(term)))) continue;
        const part = extra.get({ '?1': term, '?2': row.document_id, '?3': row.page_number }) as { snippet: string; offset: number };
        const firstLine = row.parser_type === 'txt' || row.parser_type === 'markdown'
          ? (line.get(part.offset, part.offset, row.document_id, row.page_number) as { start_line: number }).start_line : 1;
        const partSource = { ...source, locator: createLocator(row.parser_type, part.offset, part.snippet, firstLine),
          contentFingerprint: contentFingerprint(part.snippet) };
        additional.push({ term, source: partSource, fragment: fragmentFromSource(partSource),
          snippet: part.snippet, highlights: highlightRanges(part.snippet, terms),
          before: part.offset > 0, after: part.offset + Array.from(part.snippet).length < row.content_length });
        covered.push(asciiLower(part.snippet));
      }
      return { source, fragment: fragmentFromSource(source), ...(additional.length ? { additional } : {}), fileHash: row.file_hash,
        filename: copy.filename, path: copy.path, location: { folderId: copy.folder_id, key: copy.path_key },
        title, parserType: row.parser_type, parserVersion: row.parser_version, pageNumber: row.page_number,
        locationCount: row.location_count, category: row.category, categorySource: row.category_source,
        snippet: row.snippet, highlights: highlightRanges(row.snippet, terms), before: row.snippet_start > 1,
        after: row.snippet_start + Array.from(row.snippet).length - 1 < row.content_length };
    });
    db.exec('COMMIT'); return { query, limit, offset, hits, totalPages: totals.pages, totalFiles: totals.files };
  } finally { db.close(); }
}

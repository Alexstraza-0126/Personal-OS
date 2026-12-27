import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { currentParser, CURRENT_PARSER_VERSION } from '../../contracts/parser/document-types';
import { validateHash } from '../parser/document-store';
import type { KnowledgeFile, KnowledgeFolder } from '../../contracts/knowledge-types';
import { metadataHints, associateCourse, normalizeCourseName } from './course-association';
import { ANALYSIS_VERSION, AnalysisError, hasControlText, isDocumentCategory, type AnalyzerIdentity, type DeterministicHints, type DocumentAnalysisInput,
  type DocumentAnalysisResult, type DocumentCategory, type DocumentProfileRecord, type KnowledgeCourse, type KnowledgeProfileView, type ProfileOverride } from '../../contracts/analysis/analysis-types';

export function createProfileSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_document_profiles (
    id TEXT PRIMARY KEY, file_hash TEXT NOT NULL REFERENCES knowledge_files(hash) ON DELETE CASCADE,
    parser_version TEXT NOT NULL, analysis_version TEXT NOT NULL,
    category TEXT CHECK(category IN ('course_material','lecture_slide','note','assignment','solution','reference','exam','textbook','other','unknown')),
    confidence REAL CHECK(confidence>=0 AND confidence<=1), course_name TEXT, subject TEXT, title TEXT, language TEXT,
    has_assignment INTEGER CHECK(has_assignment IN (0,1)), has_solution INTEGER CHECK(has_solution IN (0,1)), has_exercises INTEGER CHECK(has_exercises IN (0,1)),
    candidate_pages_json TEXT, evidence_json TEXT,
    status TEXT NOT NULL CHECK(status IN ('pending','processing','completed','failed')),
    provider_key TEXT NOT NULL, model TEXT NOT NULL, service TEXT NOT NULL, returned_model TEXT,
    attempt_id TEXT NOT NULL, source_stamp TEXT NOT NULL, hints_json TEXT NOT NULL,
    sampled_pages_json TEXT NOT NULL, sampled_characters INTEGER NOT NULL, partial INTEGER NOT NULL CHECK(partial IN (0,1)), passes INTEGER NOT NULL DEFAULT 0,
    error_code TEXT, error_message TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(file_hash,parser_version,analysis_version)
  );
  CREATE TABLE IF NOT EXISTS knowledge_document_profile_overrides (
    file_hash TEXT PRIMARY KEY REFERENCES knowledge_files(hash) ON DELETE CASCADE,
    category TEXT CHECK(category IN ('course_material','lecture_slide','note','assignment','solution','reference','exam','textbook','other','unknown')), course_name TEXT, updated_at TEXT NOT NULL
  );`);
}
type Row = { id: string; file_hash: string; parser_version: string; analysis_version: string; status: DocumentProfileRecord['status'];
  category: DocumentCategory; confidence: number; course_name: string | null; subject: string | null; title: string; language: string;
  has_assignment: number; has_solution: number; has_exercises: number; candidate_pages_json: string; evidence_json: string;
  provider_key: string; model: string; service: string; returned_model: string | null; attempt_id: string; source_stamp: string;
  hints_json: string; sampled_pages_json: string; sampled_characters: number; partial: number; passes: number;
  error_code: string | null; error_message: string | null; updated_at: string };
export interface AnalysisSnapshot { documentId: string; parserVersion: string; stamp: string; title: string; totalPages: number;
  chunks: DocumentAnalysisInput['chunks']; sampledPages: number[]; sampledCharacters: number; partial: boolean }
export interface AnalysisJob { record: DocumentProfileRecord; identity: AnalyzerIdentity; attempt: string; stamp: string }
function record(row: Row): DocumentProfileRecord {
  return { id: row.id, fileHash: row.file_hash, parserVersion: row.parser_version, analysisVersion: row.analysis_version, status: row.status,
    profile: row.status === 'completed' ? { fileHash: row.file_hash, parserVersion: row.parser_version, analysisVersion: row.analysis_version, analyzedAt: row.updated_at,
      category: row.category, confidence: row.confidence, courseName: row.course_name, subject: row.subject, title: row.title, language: row.language,
      hasAssignment: !!row.has_assignment, hasSolution: !!row.has_solution, hasExercises: !!row.has_exercises,
      assignmentCandidatePages: JSON.parse(row.candidate_pages_json), evidence: JSON.parse(row.evidence_json) } : null,
    model: row.model, service: row.service, returnedModel: row.returned_model,
    sampledPages: JSON.parse(row.sampled_pages_json), sampledCharacters: row.sampled_characters, partial: !!row.partial, passes: row.passes,
    errorCode: row.error_code, errorMessage: row.error_message, updatedAt: row.updated_at };
}
function clip(value: string, length: number) { let end = Math.min(value.length, length); if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--; return value.slice(0, end); }
export class ProfileStore {
  constructor(private readonly db: DatabaseSync) {}
  snapshot(hash: string, expanded = false): AnalysisSnapshot {
    validateHash(hash);
    const doc = this.db.prepare(`SELECT id,title,page_count,parser_version,attempt_id,updated_at FROM knowledge_documents d WHERE file_hash=? AND status='completed'
      AND EXISTS(SELECT 1 FROM knowledge_files f JOIN knowledge_file_locations l ON l.file_id=f.id WHERE f.hash=d.file_hash)`).get(hash) as
      { id: string; title: string; page_count: number; parser_version: string; attempt_id: string; updated_at: string } | undefined;
    if (!doc) throw new AnalysisError('NOT_PARSED', '请先完成当前文件解析');
    if (!currentParser(doc.parser_version)) throw new AnalysisError('PARSER_CHANGED', '解析版本已更新，请先重新解析');
    const whitespace = ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
    const pages = this.db.prepare('SELECT page_number,length(content) AS size FROM knowledge_document_pages WHERE document_id=? AND length(trim(content,?))>0 ORDER BY page_number')
      .all(doc.id, whitespace) as { page_number: number; size: number }[];
    if (!pages.length) throw new AnalysisError('EMPTY_TEXT', '没有可分析的文字；当前不支持 OCR');
    const headings = this.db.prepare(`SELECT page_number FROM knowledge_document_pages WHERE document_id=? AND
      (instr(substr(content,1,600),'目录')>0 OR instr(lower(substr(content,1,600)),'contents')>0) ORDER BY page_number LIMIT 2`).all(doc.id) as { page_number: number }[];
    const count = expanded ? 12 : 8;
    const numbers = [...new Set([...pages.slice(0, expanded ? 4 : 3).map(page => page.page_number), ...headings.map(page => page.page_number),
      ...pages.slice(-2).map(page => page.page_number), ...Array.from({ length: count }, (_, index) => pages[Math.round(index * (pages.length - 1) / (count - 1))].page_number)])]
      .slice(0, count).sort((a, b) => a - b);
    const text = this.db.prepare('SELECT substr(content,?,?) AS text FROM knowledge_document_pages WHERE document_id=? AND page_number=?');
    const chunks: DocumentAnalysisInput['chunks'] = [];
    for (const number of numbers) {
      const size = pages.find(page => page.page_number === number)!.size;
      const starts = size > 1200 ? [1, Math.floor((size - 400) / 2) + 1, size - 399] : [1];
      for (const start of starts) chunks.push({ pageNumber: number, text: clip((text.get(start, size > 1200 ? 400 : 1200, doc.id, number) as { text: string }).text, size > 1200 ? 400 : 1200) });
    }
    const partial = numbers.length < pages.length || pages.filter(page => numbers.includes(page.page_number)).some(page => page.size > chunks.filter(chunk => chunk.pageNumber === page.page_number).reduce((total, chunk) => total + Array.from(chunk.text).length, 0));
    return { documentId: doc.id, parserVersion: doc.parser_version, stamp: `${doc.attempt_id}:${doc.updated_at}`, title: clip(doc.title, 500), totalPages: doc.page_count,
      chunks, sampledPages: numbers, sampledCharacters: chunks.reduce((total, chunk) => total + chunk.text.length, 0), partial };
  }
  private row(hash: string, parserVersion: string): Row | undefined {
    return this.db.prepare('SELECT * FROM knowledge_document_profiles WHERE file_hash=? AND parser_version=? AND analysis_version=?').get(hash, parserVersion, ANALYSIS_VERSION) as Row | undefined;
  }
  find(hash: string, parserVersion: string) { const row = this.row(hash, parserVersion); return row ? record(row) : null; }
  job(id: string): AnalysisJob | null {
    const row = this.db.prepare('SELECT * FROM knowledge_document_profiles WHERE id=?').get(id) as Row | undefined;
    return row ? { record: record(row), identity: { key: row.provider_key, model: row.model, service: row.service }, attempt: row.attempt_id, stamp: row.source_stamp } : null;
  }
  schedule(hash: string, snapshot: AnalysisSnapshot, input: DocumentAnalysisInput, identity: AnalyzerIdentity): AnalysisJob {
    const now = new Date().toISOString();
    this.db.prepare(`INSERT INTO knowledge_document_profiles
      (id,file_hash,parser_version,analysis_version,status,provider_key,model,service,attempt_id,source_stamp,hints_json,sampled_pages_json,sampled_characters,partial,created_at,updated_at)
      VALUES(?,?,?,?,'pending',?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(file_hash,parser_version,analysis_version) DO UPDATE SET status='pending',category=NULL,confidence=NULL,course_name=NULL,subject=NULL,title=NULL,language=NULL,
        has_assignment=NULL,has_solution=NULL,has_exercises=NULL,candidate_pages_json=NULL,evidence_json=NULL,returned_model=NULL,passes=0,error_code=NULL,error_message=NULL,
        provider_key=excluded.provider_key,model=excluded.model,service=excluded.service,attempt_id=excluded.attempt_id,source_stamp=excluded.source_stamp,hints_json=excluded.hints_json,
        sampled_pages_json=excluded.sampled_pages_json,sampled_characters=excluded.sampled_characters,partial=excluded.partial,updated_at=excluded.updated_at`)
      .run(randomUUID(), hash, snapshot.parserVersion, ANALYSIS_VERSION, identity.key, identity.model, identity.service, randomUUID(), snapshot.stamp,
        JSON.stringify(input.hints), JSON.stringify(input.sampledPages), input.sampledCharacters, Number(input.partial), now, now);
    return this.job(this.row(hash, snapshot.parserVersion)!.id)!;
  }
  start(job: AnalysisJob) { return this.db.prepare("UPDATE knowledge_document_profiles SET status='processing',updated_at=? WHERE id=? AND attempt_id=? AND status='pending'").run(new Date().toISOString(), job.record.id, job.attempt).changes === 1; }
  complete(job: AnalysisJob, result: DocumentAnalysisResult, input: DocumentAnalysisInput, model: string, passes: number) {
    this.db.prepare(`UPDATE knowledge_document_profiles SET status='completed',category=?,confidence=?,course_name=?,subject=?,title=?,language=?,has_assignment=?,has_solution=?,has_exercises=?,
      candidate_pages_json=?,evidence_json=?,sampled_pages_json=?,sampled_characters=?,partial=?,hints_json=?,returned_model=?,passes=?,error_code=NULL,error_message=NULL,updated_at=?
      WHERE id=? AND attempt_id=? AND status='processing'`).run(result.category, result.confidence, result.courseName, result.subject, result.title, result.language,
        Number(result.hasAssignment), Number(result.hasSolution), Number(result.hasExercises), JSON.stringify(result.assignmentCandidatePages), JSON.stringify(result.evidence),
        JSON.stringify(input.sampledPages), input.sampledCharacters, Number(input.partial), JSON.stringify(input.hints), model.slice(0, 120), passes, new Date().toISOString(), job.record.id, job.attempt);
  }
  fail(job: AnalysisJob, code: string, message: string) {
    this.db.prepare("UPDATE knowledge_document_profiles SET status='failed',error_code=?,error_message=?,updated_at=? WHERE id=? AND attempt_id=? AND status IN ('pending','processing')")
      .run(code, message.slice(0, 300), new Date().toISOString(), job.record.id, job.attempt);
  }
  interrupt() { this.db.prepare("UPDATE knowledge_document_profiles SET status='failed',error_code='INTERRUPTED',error_message='分析已中断，请手动重试',updated_at=? WHERE status IN ('pending','processing')").run(new Date().toISOString()); }
  view(hash: string, file: KnowledgeFile | null, folders: KnowledgeFolder[], courses: KnowledgeCourse[]): KnowledgeProfileView {
    validateHash(hash);
    const doc = this.db.prepare('SELECT parser_version FROM knowledge_documents WHERE file_hash=?').get(hash) as { parser_version: string } | undefined;
    const row = doc ? this.row(hash, doc.parser_version) : undefined, analysis = row ? record(row) : null;
    const manual = this.db.prepare('SELECT category,course_name,updated_at FROM knowledge_document_profile_overrides WHERE file_hash=?').get(hash) as
      { category: DocumentCategory | null; course_name: string | null; updated_at: string } | undefined;
    const legacy = this.db.prepare('SELECT category FROM knowledge_classification_reviews WHERE file_hash=?').get(hash) as { category: string } | undefined;
    const legacyMap: Record<string, DocumentCategory> = { courseware: 'course_material', notes: 'note', assignment: 'assignment', reference: 'reference', unknown: 'unknown' };
    const category = manual?.category ?? (legacy ? legacyMap[legacy.category] : null) ?? analysis?.profile?.category ?? null;
    const storedHints: DeterministicHints | undefined = row ? JSON.parse(row.hints_json) : undefined;
    const freshHints = file ? metadataHints(file, folders, '', courses) : { categories: [], folderNames: [], filenameCourse: null, contentCourses: [] };
    freshHints.contentCourses = storedHints?.contentCourses ?? [];
    const course = associateCourse(file?.filename ?? '', freshHints, analysis?.profile?.courseName ?? null, courses);
    if (manual?.course_name !== null && manual?.course_name !== undefined) {
      const known = courses.filter(item => normalizeCourseName(item.name) === normalizeCourseName(manual.course_name!));
      course.courseName = known.length === 1 ? known[0].name : manual.course_name || null; course.courseId = known.length === 1 ? known[0].id : null; course.source = 'user';
      delete course.match;
    }
    return { analysis, override: manual ? { category: manual.category, courseName: manual.course_name, updatedAt: manual.updated_at } : null,
      category, classificationSource: manual?.category || legacy ? 'user' : analysis?.profile ? 'ai' : null, course };
  }
  setOverride(hash: string, value: { category: DocumentCategory | null; courseName: string | null }): ProfileOverride {
    validateHash(hash);
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['category', 'courseName'].includes(key))
      || !(value.category === null || isDocumentCategory(value.category)) || !(value.courseName === null || (typeof value.courseName === 'string' && value.courseName.length <= 160 && !hasControlText(value.courseName)))) throw new AnalysisError('INVALID_OVERRIDE', '类别或课程修正无效');
    const active = this.db.prepare('SELECT 1 FROM knowledge_files f JOIN knowledge_file_locations l ON l.file_id=f.id WHERE f.hash=? LIMIT 1').get(hash);
    if (!active) throw new AnalysisError('NOT_INDEXED', '资料已移出索引');
    const updatedAt = new Date().toISOString();
    this.db.prepare(`INSERT INTO knowledge_document_profile_overrides(file_hash,category,course_name,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(file_hash) DO UPDATE SET category=excluded.category,course_name=excluded.course_name,updated_at=excluded.updated_at`).run(hash, value.category, value.courseName?.trim() ?? null, updatedAt);
    return { category: value.category, courseName: value.courseName?.trim() ?? null, updatedAt };
  }
  setOverrides(items: { fileHash: string; value: { category: DocumentCategory | null; courseName: string | null } }[]) {
    if (!Array.isArray(items) || !items.length || items.length > 200 || items.some(item => !item || typeof item !== 'object' || Object.keys(item).some(key => !['fileHash', 'value'].includes(key)))
      || new Set(items.map(item => item.fileHash)).size !== items.length) throw new AnalysisError('INVALID_OVERRIDE', '请选择 1–200 份不同资料核对');
    this.db.exec('BEGIN IMMEDIATE');
    try { for (const item of items) this.setOverride(item.fileHash, item.value); this.db.exec('COMMIT'); return { updated: items.length }; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  clearOverride(hash: string) { validateHash(hash); this.db.prepare('DELETE FROM knowledge_document_profile_overrides WHERE file_hash=?').run(hash); }
  candidates(folderId = '', limit = 20): { hashes: string[]; total: number } {
    const where = `FROM knowledge_documents d WHERE d.status='completed' AND (d.parser_version=? OR d.parser_version GLOB ?)
      AND EXISTS(SELECT 1 FROM knowledge_files f JOIN knowledge_file_locations l ON l.file_id=f.id JOIN knowledge_folders k ON k.id=l.folder_id
        WHERE f.hash=d.file_hash AND k.enabled=1 AND (?='' OR l.folder_id=?))
      AND NOT EXISTS(SELECT 1 FROM knowledge_document_profiles p WHERE p.file_hash=d.file_hash AND p.parser_version=d.parser_version AND p.analysis_version=?)`;
    const args = [CURRENT_PARSER_VERSION, CURRENT_PARSER_VERSION + '+ocr1-*', folderId, folderId, ANALYSIS_VERSION];
    return { total: (this.db.prepare(`SELECT count(*) AS n ${where}`).get(...args) as { n: number }).n,
      hashes: (this.db.prepare(`SELECT d.file_hash ${where} ORDER BY d.created_at,d.file_hash LIMIT ?`).all(...args, limit) as { file_hash: string }[]).map(row => row.file_hash) };
  }
}

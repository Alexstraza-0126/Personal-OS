import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CURRENT_PARSER_VERSION, type ParserType } from '../../contracts/parser/document-types';
import { ANALYSIS_VERSION } from '../../contracts/analysis/analysis-types';
import { contentFingerprint, createLocator } from '../citation/citation-fragment';
import { MAX_FRAGMENT_CHARACTERS, type KnowledgeCitationSource } from '../../contracts/citation/citation-types';
import { DeterministicDetector } from './deterministic-detector';
import { ASSIGNMENT_DETECTOR_VERSION, type AssignmentDetectionInput, type AssignmentDetector, type AssignmentSection, type SectionValidation } from '../../contracts/assignment/assignment-types';

export function createAssignmentSchema(db: DatabaseSync) {
  // No cascading FK: retain invalid provenance after index/document deletion.
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_assignment_sections (
    id TEXT PRIMARY KEY, file_hash TEXT NOT NULL, document_id TEXT NOT NULL,
    source_parser_version TEXT NOT NULL, detector_version TEXT NOT NULL,
    section_type TEXT NOT NULL CHECK(section_type IN ('assignment','exercise','solution','mixed')),
    page_start INTEGER NOT NULL CHECK(page_start>=1), page_end INTEGER NOT NULL CHECK(page_end>=page_start),
    locator TEXT NOT NULL, confidence REAL NOT NULL CHECK(confidence>=0 AND confidence<=1), evidence TEXT NOT NULL,
    detection_method TEXT NOT NULL CHECK(detection_method IN ('deterministic','ai','hybrid','manual')),
    status TEXT NOT NULL CHECK(status IN ('candidate','confirmed','rejected','invalid')),
    invalid_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS knowledge_assignment_document ON knowledge_assignment_sections(document_id,page_start);
  CREATE INDEX IF NOT EXISTS knowledge_assignment_hash ON knowledge_assignment_sections(file_hash);`);
}
type Row = { id: string; file_hash: string; document_id: string; source_parser_version: string; detector_version: string;
  section_type: AssignmentSection['sectionType']; page_start: number; page_end: number; locator: string; confidence: number; evidence: string;
  detection_method: AssignmentSection['detectionMethod']; status: AssignmentSection['status']; invalid_reason: AssignmentSection['invalidReason'] | null; created_at: string; updated_at: string };
type Document = { id: string; file_hash: string; parser_version: string; parser_type: ParserType; status: string; page_count: number };
function section(row: Row): AssignmentSection {
  return { id: row.id, fileHash: row.file_hash, documentId: row.document_id, sourceParserVersion: row.source_parser_version,
    detectorVersion: row.detector_version, sectionType: row.section_type, pageStart: row.page_start, pageEnd: row.page_end,
    locator: JSON.parse(row.locator), confidence: row.confidence, evidence: JSON.parse(row.evidence), detectionMethod: row.detection_method,
    status: row.status, ...(row.invalid_reason ? { invalidReason: row.invalid_reason } : {}), createdAt: row.created_at, updatedAt: row.updated_at };
}
const invalid = (status: SectionValidation['status'], reason: string): SectionValidation => ({ valid: false, status, reason });
function provenance(value: AssignmentSection) {
  return { id: value.id, fileHash: value.fileHash, documentId: value.documentId, sourceParserVersion: value.sourceParserVersion,
    sectionType: value.sectionType, pageStart: value.pageStart, pageEnd: value.pageEnd, locator: value.locator };
}

/** This service imports no filesystem, parser executor, AI provider or network client. */
export class AssignmentSectionDetector {
  constructor(private readonly db: DatabaseSync, private readonly detector: AssignmentDetector = new DeterministicDetector()) {}
  private document(id: string): Document | undefined {
    if (typeof id !== 'string' || !/^document_[a-f0-9]{64}$/.test(id)) throw new Error('文档 ID 无效');
    return this.db.prepare('SELECT id,file_hash,parser_version,parser_type,status,page_count FROM knowledge_documents WHERE id=?').get(id) as Document | undefined;
  }
  private active(hash: string) { return !!this.db.prepare('SELECT 1 FROM knowledge_files f JOIN knowledge_file_locations l ON l.file_id=f.id WHERE f.hash=? LIMIT 1').get(hash); }
  private input(id: string): { doc: Document; input: AssignmentDetectionInput } {
    const doc = this.document(id);
    if (!doc || doc.status !== 'completed' || !this.active(doc.file_hash)) throw new Error('请先解析当前索引中的文件');
    if (doc.parser_version !== CURRENT_PARSER_VERSION) throw new Error('解析版本已更新，请先重新解析');
    const profile = this.db.prepare(`SELECT candidate_pages_json,has_assignment,has_exercises,has_solution FROM knowledge_document_profiles
      WHERE file_hash=? AND parser_version=? AND analysis_version=? AND status='completed'`).get(doc.file_hash, doc.parser_version, ANALYSIS_VERSION) as
      { candidate_pages_json: string; has_assignment: number; has_exercises: number; has_solution: number } | undefined;
    const pages = (this.db.prepare('SELECT page_number,content FROM knowledge_document_pages WHERE document_id=? ORDER BY page_number').all(id) as { page_number: number; content: string }[])
      .map(page => ({ pageNumber: page.page_number, text: page.content }));
    if (pages.length > 2000 || pages.reduce((sum, page) => sum + Buffer.byteLength(page.text), 0) > 20 * 1024 * 1024) throw new Error('解析文本超过本地检测限制');
    return { doc, input: { pages, parserType: doc.parser_type, hints: profile ? { pages: JSON.parse(profile.candidate_pages_json).filter((page: number) => Number.isInteger(page) && page >= 1 && page <= doc.page_count),
      hasAssignment: !!profile.has_assignment, hasExercises: !!profile.has_exercises, hasSolution: !!profile.has_solution } : null } };
  }
  detectPageCandidates(id: string) { return this.detector.candidates(this.input(id).input); }
  detectAssignmentSections(id: string, reset = false): AssignmentSection[] {
    const snapshot = this.input(id);
    const existing = this.getAssignmentSections(id);
    if (!reset && existing.length && existing.every(item => item.status !== 'invalid')) return existing;
    const detected = this.detector.detect(snapshot.input), now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM knowledge_assignment_sections WHERE document_id=?').run(id);
      const insert = this.db.prepare(`INSERT INTO knowledge_assignment_sections
        (id,file_hash,document_id,source_parser_version,detector_version,section_type,page_start,page_end,locator,confidence,evidence,detection_method,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'deterministic','candidate',?,?)`);
      for (const item of detected) {
        const numbers = item.ranges.map(range => range.pageNumber);
        insert.run(`section_${randomUUID()}`, snapshot.doc.file_hash, id, snapshot.doc.parser_version, ASSIGNMENT_DETECTOR_VERSION,
          item.sectionType, Math.min(...numbers), Math.max(...numbers), JSON.stringify({ version: 1, ranges: item.ranges }), item.confidence, JSON.stringify(item.evidence), now, now);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return this.getAssignmentSections(id);
  }
  get(id: string): AssignmentSection | null {
    if (typeof id !== 'string' || !/^section_[a-f0-9-]{36}$/.test(id)) throw new Error('作业区域 ID 无效');
    const row = this.db.prepare('SELECT * FROM knowledge_assignment_sections WHERE id=?').get(id) as Row | undefined;
    return row ? section(row) : null;
  }
  validateSection(input: AssignmentSection | string): SectionValidation {
    let saved: AssignmentSection | null;
    try { saved = this.get(typeof input === 'string' ? input : input?.id); } catch { return invalid('invalid_location', '作业区域 ID 无效'); }
    if (!saved) return invalid('missing_document', '作业区域不存在或已重新检测');
    if (typeof input !== 'string' && !isDeepStrictEqual(provenance(saved), provenance(input))) return invalid('invalid_location', '定位信息与已保存区域不一致');
    if (saved.status === 'invalid') return invalid(saved.invalidReason ?? 'invalid_location', '作业区域已失效，请重新解析、检测');
    if (!this.active(saved.fileHash)) return invalid('missing_document', '文件没有当前索引位置');
    const doc = this.document(saved.documentId);
    if (!doc || doc.status !== 'completed') return invalid('missing_document', '文档没有可用解析结果');
    if (doc.file_hash !== saved.fileHash) return invalid('invalid_file_changed', '文档身份已变化');
    if (doc.parser_version !== saved.sourceParserVersion || saved.sourceParserVersion !== CURRENT_PARSER_VERSION) return invalid('invalid_parser_version', '解析版本已变化');
    const ranges = saved.locator.ranges;
    if (saved.locator.version !== 1 || !ranges.length || ranges.length > 2000 || saved.pageStart !== Math.min(...ranges.map(range => range.pageNumber)) || saved.pageEnd !== Math.max(...ranges.map(range => range.pageNumber))) return invalid('invalid_location', '区域范围无效');
    const read = this.db.prepare('SELECT substr(content,?,?) AS text,length(content) AS size,substr(content,1,?) AS prefix FROM knowledge_document_pages WHERE document_id=? AND page_number=?');
    let previousPage = 0, previousEnd = 0;
    for (const range of ranges) {
      const loc = range.location;
      if (!Number.isInteger(range.pageNumber) || range.pageNumber < previousPage || range.pageNumber > doc.page_count || !Number.isInteger(loc.startOffset) || !Number.isInteger(loc.endOffset)
        || loc.startOffset < 0 || loc.endOffset <= loc.startOffset || loc.endOffset > 20 * 1024 * 1024 || (range.pageNumber === previousPage && loc.startOffset < previousEnd)) return invalid('invalid_location', '区域定位无效');
      const page = read.get(loc.startOffset + 1, loc.endOffset - loc.startOffset, loc.startOffset, saved.documentId, range.pageNumber) as { text: string; size: number; prefix: string } | undefined;
      if (!page || loc.endOffset > page.size || contentFingerprint(page.text) !== range.contentFingerprint
        || JSON.stringify(createLocator(doc.parser_type, loc.startOffset, page.text, 1 + (page.prefix.match(/\n/g)?.length ?? 0))) !== JSON.stringify(loc)) return invalid('invalid_location', '区域页面或内容指纹已变化');
      previousPage = range.pageNumber; previousEnd = loc.endOffset;
    }
    return { valid: true, status: 'valid' };
  }
  getAssignmentSections(id: string): AssignmentSection[] {
    this.document(id);
    return (this.db.prepare("SELECT * FROM knowledge_assignment_sections WHERE document_id=? ORDER BY page_start,json_extract(locator,'$.ranges[0].location.startOffset'),id").all(id) as Row[]).map(row => {
      const value = section(row), checked = this.validateSection(value.id);
      return checked.valid ? value : { ...value, status: 'invalid', invalidReason: checked.status };
    });
  }
  review(id: string, status: 'confirmed' | 'rejected') {
    if (status !== 'confirmed' && status !== 'rejected') throw new Error('确认状态无效');
    const checked = this.validateSection(id); if (!checked.valid) throw new Error(checked.reason);
    this.db.prepare('UPDATE knowledge_assignment_sections SET status=?,updated_at=? WHERE id=?').run(status, new Date().toISOString(), id);
    return this.get(id)!;
  }
  citationSource(id: string, pageNumber?: number): KnowledgeCitationSource {
    const checked = this.validateSection(id); if (!checked.valid) throw new Error(checked.reason);
    const saved = this.get(id)!; if (saved.status === 'rejected') throw new Error('已忽略该区域，请重新检测后查看');
    const number = pageNumber ?? saved.pageStart;
    if (!Number.isInteger(number)) throw new Error('页码无效');
    const range = saved.locator.ranges.find(item => item.pageNumber === number); if (!range) throw new Error('页码不在作业区域内');
    const doc = this.document(saved.documentId)!;
    const page = this.db.prepare('SELECT substr(content,?,?) AS text,substr(content,1,?) AS prefix FROM knowledge_document_pages WHERE document_id=? AND page_number=?')
      .get(range.location.startOffset + 1, Math.min(MAX_FRAGMENT_CHARACTERS, range.location.endOffset - range.location.startOffset), range.location.startOffset, saved.documentId, number) as { text: string; prefix: string };
    return { fileHash: saved.fileHash, documentId: saved.documentId, parserVersion: saved.sourceParserVersion, pageNumber: number,
      locator: createLocator(doc.parser_type, range.location.startOffset, page.text, 1 + (page.prefix.match(/\n/g)?.length ?? 0)), contentFingerprint: contentFingerprint(page.text) };
  }
}

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { KnowledgeDatabase } from '../knowledge-database';
import type { KnowledgeCitationResolver } from '../citation/knowledge-citation-resolver';
import type { KnowledgeCitationSource } from '../../contracts/citation/citation-types';
import type { AssignmentSection } from '../../contracts/assignment/assignment-types';
import type { TaskSourceResolution } from '../../contracts/tasks/assignment-task-types';
import {
  normalizeTaskKnowledgeSource,
  type TaskKnowledgeSource,
} from '../../../tasks/domain.mjs';

/** A stable region identity also survives an identical deterministic re-detection. */
function fingerprint(section: AssignmentSection) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        parserVersion: section.sourceParserVersion,
        sectionType: section.sectionType,
        pageStart: section.pageStart,
        pageEnd: section.pageEnd,
        locator: section.locator,
      }),
    )
    .digest('hex');
}
export class AssignmentTaskSources {
  constructor(
    private readonly database: KnowledgeDatabase,
    private readonly resolver: KnowledgeCitationResolver,
  ) {}

  private section(id: string) {
    const section = this.database.assignments.get(id);
    if (!section) throw new Error('作业区域已不存在或重新检测，请重新确认来源');
    if (section.status !== 'confirmed')
      throw new Error(
        section.status === 'rejected'
          ? '该作业区域已被忽略，来源不可用'
          : '请先确认有效作业区域，再添加任务',
      );
    if (section.sectionType === 'solution')
      throw new Error('答案区域不能直接作为作业任务');
    const checked = this.database.assignments.validateSection(section);
    if (!checked.valid) throw new Error(checked.reason);
    return section;
  }

  async prepare(sectionId: string) {
    const section = this.section(sectionId);
    const citation = await this.resolver.createCitation(
      this.database.assignments.citationSource(section.id),
    );
    const resolved = await this.resolver.resolveCitation(citation);
    if (!resolved.valid || !resolved.file)
      throw new Error(resolved.reason || '作业来源不可用');
    this.section(sectionId);
    return {
      section,
      citation,
      file: resolved.file,
      sectionFingerprint: fingerprint(section),
    };
  }

  async resolve(input: TaskKnowledgeSource): Promise<TaskSourceResolution> {
    const source = normalizeTaskKnowledgeSource(input);
    const base = {
      file: null,
      pageStart: null,
      pageEnd: null,
      sectionId: source.sectionId,
      citationId: source.citationId,
    };
    const invalid = (
      status: TaskSourceResolution['status'],
      reason: string,
    ): TaskSourceResolution => ({ ...base, valid: false, status, reason });
    const section = this.database.assignments.get(source.sectionId);
    if (!section)
      return invalid(
        'missing_document',
        '作业区域已不存在或重新检测，请重新确认来源',
      );
    if (section.sectionType === 'solution')
      return invalid('invalid_location', '答案区域不能直接作为作业任务来源');
    if (section.status === 'rejected')
      return invalid(
        'rejected_section',
        '作业区域已被忽略，不能继续使用旧页码',
      );
    const checked = this.database.assignments.validateSection(section);
    if (!checked.valid)
      return invalid(checked.status, checked.reason || '作业区域已失效');
    if (section.status !== 'confirmed')
      return invalid('unconfirmed_section', '作业区域需要重新确认');
    if (
      section.fileHash !== source.fileHash ||
      section.documentId !== source.documentId ||
      section.sourceParserVersion !== source.parserVersion ||
      section.pageStart !== source.pageStart ||
      section.pageEnd !== source.pageEnd ||
      fingerprint(section) !== source.sectionFingerprint
    )
      return invalid('invalid_location', '作业区域定位已变化，请重新确认');
    const citation = this.database.citations.get(source.citationId);
    if (!citation)
      return invalid('missing_document', '来源引用已不存在，请重新确认');
    const expected = this.database.assignments.citationSource(section.id);
    const actual: KnowledgeCitationSource = {
      fileHash: citation.fileHash,
      documentId: citation.documentId,
      parserVersion: citation.parserVersion,
      pageNumber: citation.pageNumber,
      locator: citation.locator,
      contentFingerprint: citation.contentFingerprint,
    };
    if (!isDeepStrictEqual(expected, actual))
      return invalid('invalid_location', '引用与作业区域不一致，请重新确认');
    const resolved = await this.resolver.resolveCitation(citation);
    if (!resolved.valid || !resolved.file)
      return invalid(resolved.status, resolved.reason || '原文件不可用');
    // Reviews/parsers may finish during disk verification. Recheck synchronously before returning/committing.
    try {
      const latest = this.section(section.id);
      if (fingerprint(latest) !== source.sectionFingerprint)
        return invalid('invalid_location', '区域已变化，请重新确认');
    } catch (error) {
      return invalid(
        'invalid_location',
        error instanceof Error ? error.message : '作业区域已失效',
      );
    }
    return {
      ...base,
      valid: true,
      status: 'valid',
      file: resolved.file,
      pageStart: section.pageStart,
      pageEnd: section.pageEnd,
    };
  }
}

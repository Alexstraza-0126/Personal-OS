import path from 'node:path';
import { knowledgeFileType, type KnowledgeFile, type KnowledgeFolder } from '../../contracts/knowledge-types';
import { associateCourse, metadataHints, normalizeCourseName } from '../analysis/course-association';
import { isDocumentCategory, type DocumentCategory, type KnowledgeCourse } from '../../contracts/analysis/analysis-types';
import { CURRENT_PARSER_VERSION } from '../../contracts/parser/document-types';
import type { ExplorerSnapshot } from './explorer-store';
import type { ExplorerFile } from '../../contracts/explorer/explorer-types';
import { explorerSource } from './explorer-metadata';

export function explorerView(node: ExplorerSnapshot, folders: KnowledgeFolder[], courses: KnowledgeCourse[]): ExplorerFile {
  const file: KnowledgeFile = { id: `knowledge_${node.hash}`, hash: node.hash ?? '', path: node.path, filename: node.name, extension: node.extension, size: node.size,
    sourceFolderId: node.folderId, createdAt: '', modifiedAt: node.modifiedAt, indexedAt: '', locations: [{ path: node.path, filename: node.name, extension: node.extension, size: node.size, sourceFolderId: node.folderId, createdAt: '', modifiedAt: node.modifiedAt }] };
  const hints = metadataHints(file, folders, '', courses); hints.contentCourses = node.contentCourses;
  let course = associateCourse(node.name, hints, node.cachedCourse, courses);
  if (node.manualCourse !== null) { const known = courses.find(item => normalizeCourseName(item.name) === normalizeCourseName(node.manualCourse!));
    course = { courseName: known?.name ?? (node.manualCourse || null), courseId: known?.id ?? null, source: 'user' }; }
  const root = folders.find(folder => folder.id === node.folderId)!.path;
  // Include the chosen folder itself, without using unrelated ancestors outside the library.
  const relative = path.join(path.basename(root), path.relative(root, node.path));
  let rule: DocumentCategory = 'other';
  for (const [pattern, category] of [[/答案|解答|solutions?|answers?/i, 'solution'], [/作业|习题|homework|assignment/i, 'assignment'], [/试卷|考试|exam/i, 'exam'], [/教材|textbook/i, 'textbook'], [/笔记|notes?/i, 'note'], [/参考|reference/i, 'reference'], [/课件|讲义|lecture|(?:^|[\\/])ppt[\\/]/i, 'lecture_slide']] as const) {
    if (pattern.test(relative)) { rule = category; break; }
  }
  if (rule === 'other' && ['ppt', 'pptx'].includes(node.extension)) rule = 'lecture_slide';
  if (rule === 'other' && node.extension === 'pdf' && course.courseName && /^\d+(?:\.\d+)+\s/.test(node.name)) rule = 'lecture_slide';
  const legacy: Record<string, DocumentCategory> = { courseware: 'course_material', notes: 'note', assignment: 'assignment', reference: 'reference', unknown: 'unknown' };
  const manual = node.manualCategory ?? (node.legacyCategory ? legacy[node.legacyCategory] : null);
  const category = isDocumentCategory(manual) ? manual : isDocumentCategory(node.cachedCategory) ? node.cachedCategory : rule;
  const reviewReasons: string[] = [];
  if (node.kind === 'file' && !node.missing) {
    if (category === 'unknown' || category === 'other' && !manual) reviewReasons.push('资料类别待核对');
    else if (!manual && node.cachedCategory && (node.confidence ?? 0) < 0.8) reviewReasons.push('已有分类置信度较低');
    if (node.manualCourse === null && (!course.courseName || course.match || course.source !== 'existing')) reviewReasons.push(course.match ? '课程名称相近，待确认' : !course.courseName ? '课程归属待确认' : '课程来自目录或内容推测，待核对');
  }
  return { folderId: node.folderId, key: node.key, parentKey: node.parentKey, path: node.path, name: node.name, kind: node.kind, hash: node.hash, extension: node.extension,
    size: node.size, modifiedAt: node.modifiedAt, missing: node.missing, recognizedHash: node.recognizedHash, category, categorySource: manual ? 'user' : node.cachedCategory ? 'ai' : 'rule', course,
    status: node.missing ? 'missing' : knowledgeFileType(node.extension) === 'unknown' ? 'unsupported' : node.documentStatus === 'failed' ? 'failed'
      : node.documentStatus === 'completed' && node.parserVersion === CURRENT_PARSER_VERSION ? 'ready' : node.documentStatus === 'processing' || node.documentStatus === 'pending' ? 'processing' : 'pending',
    assignmentCount: node.assignmentCount, hasAssignment: node.hasAssignment, assignmentLocations: [],
    source: explorerSource({ folderId: node.folderId, path: node.path, course }, folders.find(folder => folder.id === node.folderId)!),
    needsReview: reviewReasons.length > 0, reviewReasons, confidence: node.confidence };
}

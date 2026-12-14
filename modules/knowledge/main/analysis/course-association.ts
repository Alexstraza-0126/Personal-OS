import path from 'node:path';
import type { KnowledgeFile, KnowledgeFolder } from '../../contracts/knowledge-types';
import { hasControlText, type CourseAssociation, type DeterministicHints, type KnowledgeCourse } from '../../contracts/analysis/analysis-types';

export function normalizeCourseName(value: string) { return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ''); }
/** A weak, explicit candidate only: long CJK titles differing in a conventional suffix. */
export function similarCourseTitle(left: string, right: string) {
  const a = normalizeCourseName(left), b = normalizeCourseName(right);
  const stemA = a.replace(/(?:物理|材料|基础|概论|导论|课程)$/, ''), stemB = b.replace(/(?:物理|材料|基础|概论|导论|课程)$/, '');
  return a !== b && a !== stemA && b !== stemB && stemA === stemB && /^[\p{Script=Han}]{4,}$/u.test(stemA);
}
export function normalizeCourses(value: unknown): KnowledgeCourse[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const courses = value.slice(0, 500).flatMap(item => {
    if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 200 || typeof item.name !== 'string'
      || !item.name.trim() || item.name.length > 160 || hasControlText(item.name) || seen.has(item.id)) return [];
    seen.add(item.id); return [{ id: item.id, name: item.name.trim() }];
  });
  // Timetable rows can repeat the same course on multiple weekdays.
  const names = new Map<string, KnowledgeCourse>();
  for (const course of courses.sort((a, b) => a.id.localeCompare(b.id))) {
    const key = normalizeCourseName(course.name); if (key && !names.has(key)) names.set(key, course);
  }
  return [...names.values()];
}
export function metadataHints(file: KnowledgeFile, folders: KnowledgeFolder[], content: string, courses: KnowledgeCourse[]): DeterministicHints {
  const categories: DeterministicHints['categories'] = [];
  const name = file.filename;
  for (const [pattern, category] of [[/homework|assignment|作业|习题/i, 'assignment'], [/solution|答案|解答/i, 'solution'],
    [/lecture|课件|第\s*[一二三四五六七八九十\d]+章|chapter/i, 'course_material'], [/笔记|notes?/i, 'note'], [/exam|试卷|考试/i, 'exam']] as const) if (pattern.test(name)) categories.push(category);
  const folderNames = [...new Set(file.locations.flatMap(location => {
    const root = folders.find(folder => folder.id === location.sourceFolderId)?.path;
    if (!root) return [];
    return [path.basename(root), ...path.relative(root, path.dirname(location.path)).split(/[\\/]/).filter(Boolean)];
  }))].filter(folder => folder.length <= 100 && !/^(?:资料|大学资料|大学课程资料|课程资料|资料库|课程|课件|讲义|笔记|作业|习题|答案|解答|参考(?:资料)?|试卷|考试|教材|其他|ppt|notes?|lectures?|courseware|homework|assignments?|solutions?|answers?|references?|exams?|textbooks?|others?|source|backup|备份|大[一二三四]|第.*章|\d[\d.\s-]*)$/i.test(folder)).slice(0, 8);
  const match = name.replace(/\.[^.]+$/, '').match(/^(.{2,80}?(?:物理(?:学)?|数学|化学|英语|计算机|数据结构|材料学|电路|力学|高等代数|线性代数))(?=[\s_\-第\d]|$)/);
  const contentCourses = courses.filter(course => normalizeCourseName(content).includes(normalizeCourseName(course.name))).map(course => course.name).slice(0, 5);
  return { categories, folderNames, filenameCourse: match?.[1] ?? null, contentCourses };
}
/** Existing named courses are preferred only when evidence matches, never by catalog order. */
export function associateCourse(filename: string, hints: DeterministicHints, aiName: string | null, courses: KnowledgeCourse[]): CourseAssociation {
  const ranked = courses.flatMap(course => {
    const name = normalizeCourseName(course.name); if (name.length < 2) return [];
    const rank = hints.folderNames.some(folder => normalizeCourseName(folder).includes(name)) ? 0
      : normalizeCourseName(filename).includes(name) ? 1 : hints.contentCourses.some(item => normalizeCourseName(item) === name) ? 2
        : aiName && normalizeCourseName(aiName) === name ? 3 : -1;
    return rank < 0 ? [] : [{ course, rank, length: name.length }];
  }).sort((a, b) => a.rank - b.rank || b.length - a.length);
  if (ranked.length) {
    const first = ranked[0], tied = ranked.filter(item => item.rank === first.rank && item.length === first.length);
    const peers = ranked.filter(item => item.rank === first.rank);
    if (peers.some(item => !normalizeCourseName(first.course.name).includes(normalizeCourseName(item.course.name)))) return { courseName: null, courseId: null, source: 'none' };
    if (tied.length === 1) return { courseName: first.course.name, courseId: first.course.id, source: 'existing' };
    return { courseName: null, courseId: null, source: 'none' };
  }
  const similar = courses.filter(course => hints.folderNames.some(folder => similarCourseTitle(folder, course.name)));
  if (similar.length === 1) return { courseName: similar[0].name, courseId: similar[0].id, source: 'existing', match: 'title_stem' };
  if (similar.length > 1) return { courseName: null, courseId: null, source: 'none' };
  const folders = [...new Set(hints.folderNames.map(value => value.trim()).filter(value => value.length >= 2))];
  if (folders.length === 1) return { courseName: folders[0], courseId: null, source: 'folder' };
  if (hints.filenameCourse) return { courseName: hints.filenameCourse, courseId: null, source: 'filename' };
  if (hints.contentCourses.length === 1) return { courseName: hints.contentCourses[0], courseId: null, source: 'content' };
  return { courseName: aiName, courseId: null, source: aiName ? 'ai' : 'none' };
}

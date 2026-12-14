import path from 'node:path';
import { pathKey } from '../knowledge-indexer';
import type { ExplorerFile, ExplorerSource } from '../../contracts/explorer/explorer-types';
import type { KnowledgeFolder } from '../../contracts/knowledge-types';
import type { AssignmentSection } from '../../contracts/assignment/assignment-types';
import {
  normalizeCourseName,
  similarCourseTitle,
} from '../analysis/course-association';

const categoryDirectory =
  /^(?:课件|讲义|笔记|作业|习题|答案|解答|参考(?:资料)?|补充材料|试卷|考试|教材|其他|ppt|notes?|lectures?|courseware|homework|assignments?|solutions?|answers?|references?|exams?|textbooks?|others?)$/i;
/** Source is an actual indexed directory, never a course name or an invented disk folder. */
export function explorerSource(
  file: Pick<ExplorerFile, 'folderId' | 'path' | 'course'>,
  folder: KnowledgeFolder,
): ExplorerSource {
  const relative = path
    .relative(folder.path, path.dirname(file.path))
    .split(path.sep)
    .filter(Boolean);
  const boundary = relative.findIndex((segment) =>
    categoryDirectory.test(segment),
  );
  let directory = folder.path;
  if (boundary >= 0)
    directory = path.join(folder.path, ...relative.slice(0, boundary));
  else {
    const candidates = [
      folder.path,
      ...relative.map((_, index) =>
        path.join(folder.path, ...relative.slice(0, index + 1)),
      ),
    ];
    const course = file.course.courseName;
    directory =
      (course &&
        candidates
          .filter(
            (candidate) =>
              normalizeCourseName(path.basename(candidate)).includes(
                normalizeCourseName(course),
              ) || similarCourseTitle(path.basename(candidate), course),
          )
          .at(-1)) ||
      path.dirname(file.path);
  }
  if (path.relative(folder.path, directory).split(path.sep)[0] === '..')
    directory = folder.path;
  return {
    key: JSON.stringify([folder.id, pathKey(directory)]),
    folderId: folder.id,
    directoryKey: pathKey(directory),
    path: directory,
    name: path.basename(directory),
  };
}
export function assignmentLocation(section: AssignmentSection): string {
  const first = section.locator.ranges[0]?.location,
    last = section.locator.ranges.at(-1)?.location;
  if (first?.kind === 'line_range' && last?.kind === 'line_range')
    return `第 ${first.startLine}–${last.endLine} 行`;
  if (first?.kind === 'document_text') return '文档段落区域（逻辑文本页 1）';
  return `第 ${section.pageStart}${section.pageStart === section.pageEnd ? '' : `–${section.pageEnd}`} ${first?.kind === 'slide' ? '张幻灯片' : '页'}`;
}

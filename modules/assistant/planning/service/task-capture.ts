import { normalizeTaskDraft, type StudyTask, type TaskDraft } from '../../../tasks/domain.mjs';
import { readTaskDeadline } from './planning-dialogue';
import { taskOperations } from '../task-intent';
import { homeworkDeadlines, isHomeworkTask } from '../../../../lib/homework-deadlines';

export type TaskCourse = { key: string; name: string };
export type TaskCapture = { draft: Required<TaskDraft>; editing?: StudyTask; similar: StudyTask[] };
export type TaskReference = { target: StudyTask | null; candidates: StudyTask[]; reason: 'matched' | 'ambiguous' | 'missing' };
const clean = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const isAsciiWordChar = (char: string | undefined) => char !== undefined && /[a-z0-9]/i.test(char);
const isCourseSymbolChar = (char: string | undefined) => char !== undefined && /[+#]/.test(char);

function hasRawCourseToken(rawTitle: string, rawName: string): boolean {
  let start = 0;
  while (start <= rawTitle.length - rawName.length) {
    const index = rawTitle.indexOf(rawName, start);
    if (index < 0) return false;
    const before = index > 0 ? rawTitle[index - 1] : undefined;
    const after = index + rawName.length < rawTitle.length ? rawTitle[index + rawName.length] : undefined;
    if (!isAsciiWordChar(before) && !isAsciiWordChar(after) && !isCourseSymbolChar(after)) return true;
    start = index + 1;
  }
  return false;
}

function matchesCourseName(title: string, courseName: string): boolean {
  const cleanedName = clean(courseName);
  if (!cleanedName) return false;
  const cleanedTitle = clean(title);
  if (cleanedName.length >= 2) return cleanedTitle.includes(cleanedName);
  const rawTitle = title.normalize('NFKC').trim().toLowerCase();
  const rawName = courseName.normalize('NFKC').trim().toLowerCase();
  if (rawName.length >= 2) return hasRawCourseToken(rawTitle, rawName);
  return rawTitle === rawName;
}

export const deadlineLabel = (dueAt?: string | null): string => {
  if (!dueAt) return '未设置截止日期';
  const ms = Date.parse(dueAt);
  if (!Number.isFinite(ms)) return '截止时间无效';
  const shifted = new Date(ms + 8 * 3600000);
  const year = shifted.getUTCFullYear();
  if (!Number.isInteger(year) || year < 1 || year > 9999) return '截止时间无效';
  return shifted.toISOString().slice(0, 16).replace('T', ' ') + '（北京时间）';
};

/** Extraction only; authorization, persistence and Calendar confirmation stay with their callers. */
export function readCaptureDraft(input: string, now: string, courses: readonly TaskCourse[] = []): Required<TaskDraft> {
  const deadline = readTaskDeadline(input.normalize('NFKC'), now);
  if (deadline.error) throw new Error(deadline.error);
  if (!deadline.matched && /截止|到期|(?:下周|明天|周[一二三四五六日天]).*交/.test(input))
    throw new Error('截止日期没有识别清楚，请提供具体日期后再登记。');
  let title = deadline.text
    .replace(/(?:并|然后|再)?(?:帮我|请)?安排.*$/, '')
    .replace(/(?:帮我|给我|请|麻烦)?(?:记一下|记下来|登记|记录到|记在|记到|记入)/g, '')
    .replace(/(?:新增|新建|创建|添加|加入|加到|放进)(?:一个|一项|个)?/g, '')
    .replace(/(?:到|在)?(?:我的)?待办(?:事项|任务)?(?:里|中)/g, '')
    .replace(/^\s*(?:待办|任务)(?:事项)?[:：]?/, '')
    .replace(/^(?:我有|我还有|我需要|有个|有一项|请|帮我|把|一个|一项|任务[:：])/g, '')
    .replace(/^[\s，,。:：的]+|[\s，,。！!的]+$/g, '').trim();
  title = title.replace(/^[“「]|[”」]$/g, '');
  if (!title || /[，,；;\n]|以及|还有/.test(title) || title.length > 500)
    throw new Error('这次要登记哪一项任务？请提供一个任务名称。');
  const matches = [...new Map(courses.filter(course => matchesCourseName(title, course.name)).map(course => [course.key, course])).values()];
  const course = matches.length === 1 ? matches[0] : undefined;
  return normalizeTaskDraft({ title, dueAt: deadline.dueAt, source: course?.name || '个人任务', courseKey: course?.key || '' });
}

/** UI capture can retain an explicit title while an explicitly uncertain deadline stays blank. */
export function readTaskCaptureInput(input: string, now: string, courses: readonly TaskCourse[] = []) {
  const noteMatch = input.match(/[，,；;\n]\s*(?:说明|备注|要求)[：:]?\s*([\s\S]+)$/);
  let text = noteMatch ? input.slice(0, noteMatch.index) : input;
  const note = noteMatch?.[1].trim() || '';
  const notices: string[] = [];
  // Invalid calendar dates and multiple conflicting deadlines still require clarification.
  const parsed = readTaskDeadline(text.normalize('NFKC'), now);
  if (parsed.error) throw new Error(parsed.error);
  if (!parsed.matched) {
    const uncertainDate = /(?:截止(?:日期|时间)?(?:尚未确定|待定|不确定|还没通知|还不知道)|(?:月底|下个月|下周末?|周末|待定|还不知道哪天|还不确定哪天|某天|以后)(?:交|截止|到期))/;
    if (uncertainDate.test(text)) {
      text = text.replace(uncertainDate, '').replace(/[，,；;]\s*([，,；;])/g, '$1');
      notices.push('截止日期还不明确，已留空；可以先保存任务，之后补充。');
    }
  }
  const draft = readCaptureDraft(text, now, courses);
  return { draft: normalizeTaskDraft({ ...draft, note }), notices };
}

export function taskDuplicates(draft: TaskDraft, tasks: readonly StudyTask[]) {
  const title = clean(draft.title);
  const similar = tasks.filter(task => {
    const other = clean(task.title);
    return title.length > 1 && other.length > 1 && (title.includes(other) || other.includes(title));
  });
  const exact = similar.filter(task => clean(task.title) === title
    && (task.dueAt ? Date.parse(task.dueAt) : null) === (draft.dueAt ? Date.parse(draft.dueAt) : null)
    && (!draft.courseKey || (task.courseKey ? task.courseKey === draft.courseKey : task.source === draft.source && draft.source !== '课程作业')));
  return { similar, existing: similar.length === 1 && exact.length === 1 ? exact[0] : null };
}

/** Resolve an actual discussion target; a different named task must never fall back to the recent ID. */
export function resolveTaskReference(input: string, tasks: readonly StudyTask[], currentId?: string | null, requireNamedTarget = false): TaskReference {
  const unique = [...new Map(tasks.map(task => [task.id, task])).values()];
  const text = input.normalize('NFKC').trim();
  const result = (candidates: StudyTask[]): TaskReference => ({ target: candidates.length === 1 ? candidates[0] : null, candidates, reason: candidates.length === 1 ? 'matched' : candidates.length ? 'ambiguous' : 'missing' });
  // Look only before the requested field/action. Remove conversational pointers, not arbitrary names.
  const boundary = text.search(/截止|到期|(?:已经|已|刚刚|刚)?(?:做完|完成|写完|搞定)|什么时候|哪天|何时|状态/);
  const literal = (boundary < 0 ? text : text.slice(0, boundary))
    .replace(/^(?:(?:老师|教授|助教)(?:说|通知)?|请|麻烦|帮我|给我|现在|再|把|将|标记|设为|改为|我)+/, '')
    .replace(/的\s*$/, '').trim();
  const literalMatches = unique.filter(task => !/^(?:作业|任务|待办|报告)$/.test(task.title) && clean(task.title) === clean(literal));
  if (literalMatches.length) return result(literalMatches);
  const prefix = literal
    .replace(/^(?:刚才|刚刚)(?:登记|记录|添加|讨论)的/, '')
    .replace(/^(?:(?:这|那)(?:一)?(?:份|项|个|门)?(?:作业|任务|待办|报告)?|当前(?:讨论的)?(?:作业|任务|待办)?|它)(?:的)?/, '')
    .replace(/[\s，,。:：]/g, '');
  const generic = !prefix || /^(?:作业|任务|待办|报告)$/.test(prefix);
  if (!generic) {
    const named = unique.filter(task => clean(task.title) === clean(prefix));
    if (named.length) return result(named);
    // Several fully named records may be selected together, but no substring may absorb an unknown title.
    const mentioned = unique.filter(task => !/^(?:作业|任务|待办|报告)$/.test(task.title) && clean(task.title).length > 1 && clean(prefix).includes(clean(task.title)));
    let rest = clean(prefix);
    for (const task of [...mentioned].sort((a, b) => b.title.length - a.title.length)) rest = rest.replace(clean(task.title), '');
    return result(mentioned.length > 1 && /^(?:和|与|以及|还有|都|及)*$/.test(rest) ? mentioned : []);
  }
  if (requireNamedTarget) return result([]);
  const homeworkOnly = /作业|homework|assignment/i.test(text);
  const current = currentId && unique.find(task => task.id === currentId && (!homeworkOnly || isHomeworkTask(task)));
  if (current) return result([current]);
  if (currentId) return result([]);
  const candidates = unique.filter(task => !['done', 'cancelled'].includes(task.status) && (!homeworkOnly || isHomeworkTask(task)));
  return result(candidates);
}

/** Normalize conversational change verbs, then delegate all date/time interpretation to the existing parser. */
export function readTaskDeadlineRevision(input: string, now: string) {
  const text = input.normalize('NFKC')
    .replace(/(?:截止|到期)(?:日期|时间)?\s*(?:延后|推迟|延期|提前|延长)(?:了)?(?:到|至|为)?\s*/g, '截止日期改到')
    .replace(/(?:延后|推迟|延期|提前)\s*(?:截止|到期)(?:日期|时间)?(?:到|至|为)?\s*/g, '截止日期改到');
  return readTaskDeadline(text, now);
}

export function queryHomeworkTasks(input: string, tasks: readonly StudyTask[], now: string, courses: readonly TaskCourse[] = []) {
  const groups = homeworkDeadlines(tasks, now, courses);
  const overdueOnly = /逾期|过期/.test(input) && !/近期|最近|快到期|即将到期/.test(input);
  const entries = overdueOnly ? groups.overdue : [...groups.overdue, ...groups.urgent, ...groups.recent];
  if (!entries.length) return overdueOnly ? '目前没有已逾期的未完成作业。' : '目前没有已逾期或未来 7 天内截止的未完成作业。';
  return `${overdueOnly ? '已逾期的未完成作业' : '已逾期及未来 7 天内截止的未完成作业'}：\n${entries.map(item => `• ${item.title} · ${item.course}；${item.deadlineLabel}；${item.remainingLabel}。`).join('\n')}`;
}

export function queryTasks(input: string, tasks: readonly StudyTask[], currentId?: string | null, now = new Date().toISOString(), courses: readonly TaskCourse[] = [], requireNamedTarget = false) {
  if (taskOperations(input).homeworkQuery) return queryHomeworkTasks(input, tasks, now, courses);
  const reference = resolveTaskReference(input, tasks, currentId, requireNamedTarget);
  const matches = reference.candidates;
  if (!matches.length) return '没有找到可核实的任务记录，暂时无法确定截止日期或状态。可以核对课程资料或老师的通知。';
  const labels: Record<string, string> = { inbox: '待接取', ready: '已安排', scheduled: '已安排', in_progress: '进行中', done: '已完成', cancelled: '已取消', blocked: '受阻' };
  return matches.map(task => `“${task.title}”：${deadlineLabel(task.dueAt)}；${labels[task.status] || task.status}。`).join('\n');
}

/** Only an explicit work announcement plus a scheduling command may introduce an unrecorded task. */
export function hasNewWorkToPlan(input: string) {
  const operations = taskOperations(input);
  return operations.plan && (operations.capture || /^(?:我有|我还有|有个|有一项)/.test(input)
    || /^[^，,。]*(?:作业|报告|项目|任务|考试)[^，,。]*(?:交|截止|到期)/.test(input));
}

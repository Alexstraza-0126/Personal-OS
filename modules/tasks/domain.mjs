import { shiftDate, validDate } from '../calendar/domain.mjs';

/** Provenance metadata only: never a path, excerpt, or second document body. */
export function normalizeTaskKnowledgeSource(value) {
  const keys=['kind','fileHash','documentId','sectionId','citationId','parserVersion','sectionFingerprint','pageStart','pageEnd','filename','courseId','courseName'];
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==keys.length || keys.some(key=>!Object.hasOwn(value,key))) throw new Error('作业来源字段无效');
  const text=(key,max)=>typeof value[key]==='string' && value[key].length>0 && value[key].length<=max && !Array.from(value[key]).some(char=>char.charCodeAt(0)<32 || char.charCodeAt(0)===127);
  if (value.kind!=='knowledge_assignment' || !/^[a-f0-9]{64}$/.test(value.fileHash) || !/^[a-f0-9]{64}$/.test(value.sectionFingerprint)
    || value.documentId!==`document_${value.fileHash}` || !/^section_[a-f0-9-]{36}$/.test(value.sectionId) || !text('citationId',120)
    || !text('parserVersion',100) || !text('filename',500) || /[\\/]/.test(value.filename)
    || !Number.isInteger(value.pageStart) || value.pageStart<1 || !Number.isInteger(value.pageEnd) || value.pageEnd<value.pageStart || value.pageEnd>2000
    || (value.courseId!==null && !text('courseId',200)) || (value.courseName!==null && !text('courseName',160))) throw new Error('作业来源定位信息无效');
  return Object.fromEntries(keys.map(key=>[key,value[key]]));
}
export function assignmentTaskKey(source) { return `${source.fileHash}:${source.sectionFingerprint}`; }

/** Task metadata has no execution time. A deadline is not a calendar appointment. */
export function normalizeTaskDraft(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['title','note','source','courseKey','project','dueAt','priority','estimatedMinutes'].includes(key))) throw new Error('任务草案字段无效');
  const text = (key, max, fallback = '') => { const result = value[key] ?? fallback; if (typeof result !== 'string' || result.length > max || result.includes('\0')) throw new Error('任务文字字段无效'); return result.trim(); };
  const title = text('title',500); if (!title) throw new Error('请填写任务标题');
  const priority = value.priority ?? 'normal'; if (!['low','normal','high'].includes(priority)) throw new Error('任务优先级无效');
  const dueAt = value.dueAt ?? null;
  let normalizedDueAt = null;
  if (dueAt !== null) {
    if (typeof dueAt !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(dueAt)
      || Number(dueAt.slice(0, 4)) < 1
      || !validDate(dueAt.slice(0, 10))
      || !Number.isFinite(Date.parse(dueAt))) throw new Error('任务截止日期无效');
    normalizedDueAt = new Date(dueAt).toISOString();
    if (normalizedDueAt.length !== 24 || Number(normalizedDueAt.slice(0, 4)) < 1) throw new Error('任务截止日期无效');
  }
  const estimatedMinutes = value.estimatedMinutes ?? null;
  if (estimatedMinutes !== null && (!Number.isInteger(estimatedMinutes) || estimatedMinutes < 1 || estimatedMinutes > 1440)) throw new Error('任务预计时长须为 1–1440 分钟');
  return { title, note:text('note',10000), source:text('source',160,'个人任务'), courseKey:text('courseKey',200), project:text('project',160),
    dueAt:normalizedDueAt, priority, estimatedMinutes };
}
export function matchTaskGoal(input, tasks) {
  const clean = value => value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
  const goal = clean(input);
  return tasks.filter(task => !['done','cancelled','blocked'].includes(task.status) && typeof task.title === 'string' && clean(task.title).length >= 2 && goal.includes(clean(task.title))).map(task=>task.id);
}
/** Only explicit creation of work is a new task. Ordinary meetings remain calendar-only. */
export function readNewTaskGoal(input, now) {
  const match = input.normalize('NFKC').match(/^(?:新增|新建|创建)(?:一个|一项|个)?(.+?)\s*[，,]?\s*(?:并|然后|且)(?:帮我|帮)?安排(.+)$/);
  if (!match || !/作业|报告|项目|目标|任务/.test(match[1])) return null;
  let title = match[1], dueAt = null;
  const today = new Date(Date.parse(now) + 8*3600000).toISOString().slice(0,10);
  const explicit = title.match(/(\d{4}-\d{2}-\d{2})\s*截止(?:的)?/);
  const weekday = title.match(/((?:本|这|下)?周([一二三四五六日天]))\s*截止(?:的)?/);
  if (explicit) { if (!validDate(explicit[1])) throw new Error('截止日期无效'); dueAt = `${explicit[1]}T23:59:59+08:00`; title=title.replace(explicit[0],''); }
  else if (weekday) { const current = new Date(`${today}T12:00:00+08:00`).getUTCDay() || 7, target={一:1,二:2,三:3,四:4,五:5,六:6,日:7,天:7}[weekday[2]];
    const delta=weekday[1].startsWith('下')?7-current+target: /^(本|这)/.test(weekday[1])?target-current:(target-current+7)%7;
    dueAt=`${shiftDate(today,delta)}T23:59:59+08:00`; title=title.replace(weekday[0],''); }
  else if (/截止/.test(title)) throw new Error('请用 YYYY-MM-DD截止或周五截止明确任务截止日期');
  title=title.replace(/^[\s的]+|[\s，,。]+$/g,'');
  const draft=normalizeTaskDraft({title,dueAt});
  return { draft, planningGoal:`帮我安排${title}，${match[2]}` };
}

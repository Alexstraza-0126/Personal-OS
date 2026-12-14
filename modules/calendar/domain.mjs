// Shared by the renderer and SQLite boundary: no UI, network, or platform APIs.
export const SEMESTER_START = '2026-08-31';
export function courseCatalogReferences(courses) {
  return Array.isArray(courses) ? courses.filter(course => typeof course?.id === 'string').map(({ id, name }) => ({ id, name })) : [];
}
const starts = ['08:30', '10:20', '14:30', '16:20', '19:30', '21:10'];
const ends = ['10:05', '11:55', '16:05', '17:55', '21:05', '21:55'];
export const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export const validTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
export const shiftDate = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
export const dateForPosition = (week, day) => shiftDate(SEMESTER_START, (week - 1) * 7 + day - 1);
export function positionForDate(date) {
  const days = Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${SEMESTER_START}T00:00:00Z`)) / 86400000);
  return { week: Math.floor(days / 7) + 1, day: ((days % 7) + 7) % 7 + 1 };
}

export function interval(entry) {
  const date = entry.date || dateForPosition(entry.week, entry.day);
  const startTime = entry.startTime ?? starts[(entry.row || 1) - 1];
  const endTime = entry.endTime ?? ends[(entry.row || 1) - 1];
  const endDate = entry.endDate || (endTime === '00:00' && startTime !== '00:00' ? shiftDate(date, 1) : date);
  if (!validDate(date) || !validDate(endDate) || !validTime(startTime) || !validTime(endTime)) throw new Error('请补充有效的开始和结束日期、时间');
  const start = Date.parse(`${date}T${startTime}:00+08:00`);
  const end = Date.parse(`${endDate}T${endTime}:00+08:00`);
  if (end <= start) throw new Error('时间无效：结束时间需要晚于开始时间');
  return { date, endDate, startTime, endTime, start, end };
}

export function normalizedBlock(entry) {
  if (typeof entry?.id !== 'string' || !entry.id || entry.id.startsWith('course:')) throw new Error('个人日程 ID 无效');
  const time = interval(entry);
  return { ...entry, date: time.date, endDate: time.endDate, startTime: time.startTime, endTime: time.endTime, ...positionForDate(time.date), row: Number.isInteger(entry.row) ? entry.row : 1, startAt: new Date(time.start).toISOString(), endAt: new Date(time.end).toISOString(), timeZone: 'Asia/Shanghai' };
}

export function courseOccurrences(courses) {
  return (courses || []).flatMap((course) => (course.activeWeeks || []).map((week) => {
    const first = Math.max(0, Math.min(5, (course.row || 1) - 1));
    const last = Math.min(5, first + (course.span || 1) - 1);
    return { id: `course:${course.id}:${week}`, courseId: course.id, title: course.name || '课程', date: shiftDate(course.semesterStart || SEMESTER_START, (week - 1) * 7 + course.day - 1), startTime: String(course.time).match(/\d{1,2}:\d{2}/)?.[0]?.padStart(5, '0') || starts[first], endTime: String(course.time).match(/[–—-]\s*(\d{1,2}:\d{2})/)?.[1]?.padStart(5, '0') || course.fallbackEnd || ends[last], fixed: true };
  }));
}

export function courseWeekOnDate(course, date) {
  return Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${course.semesterStart || SEMESTER_START}T00:00:00Z`)) / (7 * 86400000)) + 1;
}

export function holidayForCourse(annotations, date, courseId) {
  return annotations.find((item) => item.status !== 'revoked' && item.date <= date && date <= item.endDate && (!item.courseIds?.length || item.courseIds.includes(courseId)));
}

export function effectiveCourses(courses, annotations = []) {
  return courseOccurrences(courses).filter((item) => !holidayForCourse(annotations, item.date, item.courseId));
}

export function assertCoursesUnchanged(previous, next) {
  if (!Array.isArray(next)) throw new Error('课程数据格式无效');
  // One-time initialization only. Afterwards even direct IPC/import cannot alter rules.
  if (previous === null || previous === undefined) return;
  const stable = (value) => JSON.stringify(value, Object.keys(value).sort());
  if (!Array.isArray(previous) || previous.length !== next.length || previous.some((course) => !next.some((item) => item.id === course.id && stable(course) === stable(item)))) throw new Error('课程记录保持固定；请通过假期标注调整当天的出席安排');
}

export function normalizeActions(actions) {
  if (!Array.isArray(actions) || actions.length > 50) throw new Error('草案最多包含 50 项');
  return actions.map((input) => {
    if (!input || typeof input !== 'object' || !['upsert', 'holiday', 'remove_holiday'].includes(input.type)) throw new Error('不支持这类日程操作');
    const allowed = ['type', 'kind', 'id', 'title', 'date', 'endDate', 'startTime', 'endTime', 'note', 'courseIds'];
    if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Error('草案包含未授权字段');
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 120) throw new Error('请填写事项名称（最多 120 字）');
    if (input.id !== undefined && (typeof input.id !== 'string' || !input.id || input.id.startsWith('course:'))) throw new Error('课程记录保持固定；可以添加假期标注');
    if (input.type === 'remove_holiday' && !input.id) throw new Error('请选择要撤销的假期标注');
    for (const key of ['date', 'endDate', 'startTime', 'endTime', 'note']) if (input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > (key === 'note' ? 2000 : 10))) throw new Error('草案字段格式无效');
    if (input.kind !== undefined && !['event', 'travel'].includes(input.kind)) throw new Error('日程类型无效');
    if (input.courseIds !== undefined && (!Array.isArray(input.courseIds) || input.courseIds.length > 500 || input.courseIds.some((id) => typeof id !== 'string'))) throw new Error('课程范围无效');
    return { ...input, title: input.title.trim(), date: input.date || '', endDate: input.endDate || '', startTime: input.startTime || '', endTime: input.endTime || '' };
  });
}

export function missingFields(action) {
  if (action.type === 'remove_holiday') return [];
  const missing = [];
  if (!validDate(action.date)) missing.push('开始日期');
  if (action.type === 'holiday') {
    if (!validDate(action.endDate)) missing.push('结束日期');
  } else {
    if (!validTime(action.startTime)) missing.push('开始时间');
    if (!validDate(action.endDate || (action.kind === 'travel' ? '' : action.date))) missing.push('结束日期');
    if (!validTime(action.endTime)) missing.push(action.kind === 'travel' ? '返程时间' : '结束时间');
  }
  return missing;
}

export function overlap(a, b) {
  const x = interval(a), y = interval(b);
  return x.start < y.end && y.start < x.end;
}

export function validateEventWrites(next, previous, courses, annotations, now = new Date()) {
  const normalized = next.map(normalizedBlock);
  const occupied = [...normalized.filter((item) => !item.completed), ...effectiveCourses(courses, annotations)];
  for (const entry of normalized) {
    const before = previous.find((item) => item.id === entry.id);
    const time = interval(entry);
    if (entry.completed || time.end <= now.getTime()) continue;
    if (before && interval(before).start === time.start && interval(before).end === time.end) continue;
    const collision = occupied.find((item) => item.id !== entry.id && overlap(entry, item));
    if (collision) throw new Error(`“${entry.title}”与“${collision.title}”冲突，请调整时间或先确认假期标注`);
  }
}

// Inspection performs every ordinary validation, but returns each overlap for explicit review.
export function inspectPlanChanges(rawActions, state, now = new Date(), makeId = () => globalThis.crypto.randomUUID()) {
  const actions = normalizeActions(rawActions);
  if (!actions.length) throw new Error('请选择要确认的草案');
  let annotations = [...(state.annotations || [])];
  const seen = new Set();
  for (const action of actions) {
    const missing = missingFields(action);
    if (missing.length) throw new Error(`${action.title}：请补充${missing.join('、')}`);
    if (action.id) {
      const key = `${action.type === 'upsert' ? 'event' : 'holiday'}:${action.id}`;
      if (seen.has(key)) throw new Error('同一事项不能在一批草案中重复修改');
      seen.add(key);
    }
    if (action.type === 'upsert') continue;
    const previous = action.id && annotations.find((item) => item.id === action.id);
    if (action.id && !previous) throw new Error('假期标注不存在，请刷新草案');
    annotations = annotations.filter((item) => item.id !== action.id);
    if (action.type === 'remove_holiday') continue;
    if (action.endDate < action.date) throw new Error('假期结束日期不能早于开始日期');
    if (action.courseIds?.some((id) => !(state.courses || []).some((course) => course.id === id))) throw new Error('假期标注关联了不存在的课程');
    const annotation = { id: action.id || makeId(), kind: 'holiday', title: action.title, date: action.date, endDate: action.endDate, courseIds: action.courseIds || [], note: action.note || '', source: 'user_confirmed', status: 'active', createdAt: previous?.createdAt || now.toISOString(), updatedAt: now.toISOString() };
    annotation.courseRefs = courseOccurrences(state.courses).filter((item) => holidayForCourse([annotation], item.date, item.courseId)).map((item) => ({ occurrenceId: item.id, courseId: item.courseId, date: item.date, title: item.title, startTime: item.startTime, endTime: item.endTime }));
    annotations.push(annotation);
  }
  const changes = actions.filter((action) => action.type === 'upsert').map((action) => {
    const old = action.id && state.events.find((item) => item.id === action.id);
    if (action.id && !old) throw new Error('待修改日程不存在');
    if (old && (old.fixed || old.completed)) throw new Error('该安排已固定或已完成，请保留原记录');
    const time = interval(action);
    if (time.start <= now.getTime()) throw new Error('开始时间已过去，请重新选择');
    return normalizedBlock({ ...old, id: old?.id || makeId(), title: action.title, kind: action.kind || old?.kind || 'event', date: time.date, endDate: time.endDate, startTime: time.startTime, endTime: time.endTime, note: action.note ?? old?.note ?? '', completed: false, row: 1 });
  });
  const events = [...state.events.filter((item) => !changes.some((next) => next.id === item.id)), ...changes];
  const occupiedCourses = effectiveCourses(state.courses, annotations);
  const changeIndices = new Map(changes.map((change, index) => [change.id, actions.map((action, i) => action.type === 'upsert' ? i : -1).filter(i => i >= 0)[index]]));
  const reference = (entry) => {
    const time = interval(entry), actionIndex = changeIndices.get(entry.id);
    return { kind: actionIndex !== undefined ? 'proposal' : entry.courseId ? 'course' : 'event',
      id: actionIndex !== undefined ? actions[actionIndex].id ?? null : entry.id,
      actionIndex: actionIndex ?? null, title: entry.title, startAt: new Date(time.start).toISOString(), endAt: new Date(time.end).toISOString() };
  };
  const conflicts = new Map();
  for (const change of changes) {
    for (const other of [...events.filter(item => item.id !== change.id && !item.completed), ...occupiedCourses]) {
      if (!overlap(change, other)) continue;
      const candidate = reference(change), occupied = reference(other);
      const key = JSON.stringify([JSON.stringify(candidate), JSON.stringify(occupied)].sort());
      const startAt = new Date(Math.max(interval(change).start, interval(other).start)).toISOString();
      const endAt = new Date(Math.min(interval(change).end, interval(other).end)).toISOString();
      if (!conflicts.has(key)) conflicts.set(key, { key, candidate, occupied, startAt, endAt });
    }
  }
  const previouslyOccupied = new Set(effectiveCourses(state.courses, state.annotations).map((course) => course.id));
  for (const course of occupiedCourses.filter((item) => !previouslyOccupied.has(item.id))) {
    if (events.some((item) => !item.completed && overlap(item, course))) throw new Error(`撤销或缩短假期会恢复“${course.title}”的出席安排，请先调整重叠的行程`);
  }
  return { events, annotations, changes, conflicts: [...conflicts.values()] };
}

export function planChanges(rawActions, state, now = new Date(), makeId = () => globalThis.crypto.randomUUID(), acceptedConflictKeys = []) {
  const result = inspectPlanChanges(rawActions, state, now, makeId);
  if (!Array.isArray(acceptedConflictKeys) || new Set(acceptedConflictKeys).size !== acceptedConflictKeys.length
    || acceptedConflictKeys.some(key => typeof key !== 'string' || !result.conflicts.some(item => item.key === key))) throw new Error('重叠确认已变化，请重新核对');
  const conflict = result.conflicts.find(item => !acceptedConflictKeys.includes(item.key));
  if (conflict) throw new Error(`“${conflict.candidate.title}”与“${conflict.occupied.title}”的实际时间重叠，请调整时间或明确确认本次重叠`);
  const { conflicts: _conflicts, ...plan } = result;
  return plan;
}

export function eventOnDate(entry, date) {
  const time = interval(entry);
  const start = Date.parse(`${date}T00:00:00+08:00`);
  return time.start < start + 86400000 && start < time.end;
}

export function dailySegments(entries, startDate, days) {
  return Array.from({ length: days }, (_, index) => shiftDate(startDate, index)).flatMap((date) => entries.filter((entry) => eventOnDate(entry, date)).map((entry) => {
    const time = interval(entry);
    return { ...entry, ...positionForDate(date), date, endDate: time.endDate > date ? shiftDate(date, 1) : date, startTime: time.date < date ? '00:00' : time.startTime, endTime: time.endDate > date ? '00:00' : time.endTime, displayDate: date };
  }));
}

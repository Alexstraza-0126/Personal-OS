import { SEMESTER_START, validDate, validTime, shiftDate, courseOccurrences, effectiveCourses, interval } from '../domain.mjs';

export const DEFAULT_PERIOD_MAP = '1-2 08:30-10:05\n3-4 10:20-11:55\n5-6 14:30-16:05\n7-8 16:20-17:55\n9-10 19:30-21:05\n11 21:10-21:55';
const fail = message => { throw new Error(message); };
const clean = value => String(value ?? '').normalize('NFKC').trim();
const keyText = value => clean(value).replace(/\s+/g, '').toLowerCase();
const boundedText = (value, label, max = 160) => {
  const text = clean(value);
  if (text.length > max || Array.from(text).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) fail(`${label}过长或含控制字符`);
  return text;
};

export function parseWeekList(raw) {
  const input = clean(raw)
    // Preserve list boundaries before stripping ordinal markers and padding.
    .replace(/(\d)(?:\s*周\s*第?\s*|\s*第\s*|\s+)(?=\d)/g, '$1,');
  let text = clean(input).replace(/[第周\s]/g, '').replace(/[–—~～至]/g, '-').replace(/[，、;；]/g, ',');
  text = text.toLowerCase();
  const weeks = new Set();
  for (const part of text.split(',')) {
    const match = part.match(/^(\d+)(?:-(\d+))?(?:\((单|双|odd|even)\)|(单|双|odd|even))?$/);
    if (!match) fail('请逐段填写教学周，例如 1-16、1-8,10-16 或 1-4(单),6');
    const start = Number(match[1]), end = Number(match[2] ?? match[1]);
    const condition = match[3] || match[4] || '';
    const odd = /单|odd/.test(condition), even = /双|even/.test(condition);
    if (start === end && (odd && start % 2 === 0 || even && start % 2 === 1)) fail('该单双周范围没有上课周');
    if (start < 1 || end > 30 || start > end) fail('教学周范围须为 1–30，结束周不得早于开始周');
    for (let week = start; week <= end; week++) if ((!odd || week % 2 === 1) && (!even || week % 2 === 0)) weeks.add(week);
  }
  if (!weeks.size) fail('该单双周范围没有上课周');
  return [...weeks].sort((a, b) => a - b);
}

export function parseDay(input) {
  const text = clean(input).toLowerCase().replace(/星期|礼拜|周/g, '');
  const names = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6, sun: 7, sunday: 7 };
  return names[text] ?? (/^[1-7]$/.test(text) ? Number(text) : null);
}

export function parsePeriodRange(input) {
  const text = clean(input).replace(/[第节\s]/g, '').replace(/[–—~～至,，]/g, '-');
  const match = text.match(/^(\d{1,2})(?:-(\d{1,2}))?$/);
  return match ? [Number(match[1]), Number(match[2] ?? match[1])] : null;
}

export function readPeriodMap(raw) {
  if (typeof raw !== 'string' || raw.length > 3000) fail('节次时间表无效');
  const slots = raw.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const match = line.trim().match(/^(\d{1,2})(?:[-–](\d{1,2}))?\s+(\d{2}:\d{2})[-–](\d{2}:\d{2})$/);
    if (!match) fail('节次格式应为「1-2 08:30-10:05」，每行一个时间段');
    const startPeriod = Number(match[1]), endPeriod = Number(match[2] ?? match[1]);
    if (startPeriod < 1 || endPeriod > 24 || endPeriod < startPeriod || !validTime(match[3]) || !validTime(match[4]) || match[3] >= match[4]) fail('节次或真实时间无效');
    return { startPeriod, endPeriod, startTime: match[3], endTime: match[4] };
  }).sort((a, b) => a.startPeriod - b.startPeriod);
  if (!slots.length) fail('请先填写并核对学校的节次时间表');
  for (let i = 1; i < slots.length; i++) {
    if (slots[i].startPeriod <= slots[i - 1].endPeriod || slots[i].startTime < slots[i - 1].endTime) fail('节次时间表存在重复或倒序');
  }
  return slots;
}

function courseFromRow(row, config, slots) {
  const name = boundedText(row.name, '课程名称');
  if (!name) fail('缺少课程名称');
  const day = parseDay(row.day);
  if (!day) fail('缺少或无法识别星期');
  const startPeriod = Number(row.startPeriod), endPeriod = Number(row.endPeriod);
  if (!Number.isInteger(startPeriod) || !Number.isInteger(endPeriod) || startPeriod < 1 || endPeriod < startPeriod || endPeriod > 24) fail('请核对开始与结束节次');
  const first = slots.find(slot => slot.startPeriod === startPeriod), last = slots.find(slot => slot.endPeriod === endPeriod);
  if (!first || !last || first.startTime >= last.endTime) fail(`第 ${startPeriod}–${endPeriod} 节没有完整真实时间映射，请编辑节次时间表`);
  for (let period = startPeriod; period <= endPeriod; period++) {
    if (!slots.some(slot => slot.startPeriod <= period && slot.endPeriod >= period)) fail(`第 ${period} 节缺少真实时间映射`);
  }
  const activeWeeks = parseWeekList(row.weeksText || config.defaultWeeks);
  const semesterStart = boundedText(row.semesterStart || config.semesterStart, '学期起点');
  if (!validDate(semesterStart) || new Date(`${semesterStart}T12:00:00Z`).getUTCDay() !== 1) fail('请把学期起点设为第一教学周的周一');
  if (!/^[\w-]{1,80}$/.test(row.id)) fail('候选记录标识无效');
  const bands = ['08:30', '10:20', '14:30', '16:20', '19:30', '21:10'];
  const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const band = bands.reduce((best, time, index) => Math.abs(minutes(time) - minutes(first.startTime)) < Math.abs(minutes(bands[best]) - minutes(first.startTime)) ? index : best, 0);
  const source = row.source && typeof row.source === 'object' ? row.source : {};
  const filename = boundedText(source.file ?? '手动补录', '来源文件', 250);
  if (/[\\/]/.test(filename)) fail('来源只允许文件名');
  return { id: `import-${row.id}`, name, teacher: boundedText(row.teacher, '教师'), location: boundedText(row.location, '教室'), code: boundedText(row.code, '课程代码'),
    day, row: band + 1, span: 1, time: `${first.startTime}–${last.endTime}`, activeWeeks, weeks: `${activeWeeks.join(',')}周`, tone: 'blue', semesterStart,
    semesterName: boundedText(row.semesterName || config.semesterName, '学期名称'), startPeriod, endPeriod,
    importSource: { file: filename, sheet: boundedText(source.sheet, '工作表'), page: Number.isInteger(source.page) ? source.page : null,
      row: Number.isInteger(source.row) ? source.row : null, confidence: Math.max(0, Math.min(1, Number(row.confidence) || 0)),
      ...(/^[0-9a-f]{64}$/.test(source.contentHash) && /^\d+:\d+$/.test(source.recordKey) ? { contentHash: source.contentHash, recordKey: source.recordKey } : {}) } };
}

const scheduleKey = course => JSON.stringify([keyText(course.name), keyText(course.teacher), keyText(course.location), course.day,
  course.time.replace(/[—-]/g, '–'), course.semesterStart || SEMESTER_START]);
const exactKey = course => JSON.stringify([keyText(course.name), keyText(course.teacher), keyText(course.location),
  courseOccurrences([course]).map(item => [item.date, item.startTime, item.endTime]).sort((a, b) => a.join('|').localeCompare(b.join('|')))]);

function checkCourseIdentity(existing, candidate) {
  if (clean(existing.code) && clean(candidate.code) && clean(existing.code) !== clean(candidate.code)) {
    fail(`课程代码不同（已有 ${existing.code}，候选 ${candidate.code}），请核对代码或排除此行后重新预览`);
  }
}

export function buildImportPreview(state, request) {
  if (!request || !Array.isArray(request.rows) || request.rows.length > 300 || !request.config || !['add', 'merge', 'update'].includes(request.strategy)) fail('导入请求无效，单批最多 300 条');
  if (!request.config.confirmed) fail('请先核对学期和节次时间映射');
  const slots = readPeriodMap(request.config.periodMap);
  const courses = structuredClone(state.courses ?? []), changes = [], results = [], usedIds = new Set(), updated = new Set();
  for (const row of request.rows) {
    if (!row.selected) continue;
    try {
      if (usedIds.has(row.id)) fail('候选标识重复');
      usedIds.add(row.id);
      const course = courseFromRow(row, request.config, slots);
      const warnings = [];
      if (!course.teacher) warnings.push('教师待核对');
      if (!course.location) warnings.push('教室待核对');
      // Exact original-file identity survives manual corrections and filename changes.
      // A different semester or explicit update still follows the normal preview path.
      const origin = course.importSource;
      const imported = request.strategy === 'add' && origin.contentHash && courses.find(item => item.semesterStart === course.semesterStart
        && item.importSource?.contentHash === origin.contentHash && item.importSource?.recordKey === origin.recordKey);
      if (imported) checkCourseIdentity(imported, course);
      if (imported) { results.push({ id: row.id, status: 'duplicate', messages: ['此文件中的这条安排已导入；如需修改请选择更新策略'], course: imported }); continue; }
      const duplicate = courses.find(item => exactKey(item) === exactKey(course));
      if (duplicate) checkCourseIdentity(duplicate, course);
      if (duplicate) { results.push({ id: row.id, status: 'duplicate', messages: ['相同教学安排已存在，跳过'], course: duplicate }); continue; }
      let before = null, after = course;
      if (request.strategy === 'update') {
        before = courses.find(item => item.id === row.updateTargetId);
        if (!before) fail('更新策略需要逐条选择现有教学安排');
        if (updated.has(before.id)) fail('同一批次只能更新一条目标一次');
        after = { ...before, ...course, id: before.id, code: before.code };
        if (!before.code?.trim() && before.name !== after.name) {
          const linked = [...(state.tasks ?? []).map(task => task.courseKey), ...(state.materialCollections ?? []).flatMap(item => [item.courseKey, item.id])];
          if (linked.includes(before.name.trim())) fail('旧课程按名称关联了任务或资料，请保留名称后导入');
        }
      } else if (request.strategy === 'merge') {
        before = courses.find(item => scheduleKey(item) === scheduleKey(course)) ?? null;
        if (before) {
          checkCourseIdentity(before, course);
          after = { ...before, activeWeeks: [...new Set([...before.activeWeeks, ...course.activeWeeks])].sort((a, b) => a - b) };
          after.weeks = `${after.activeWeeks.join(',')}周`;
          if (JSON.stringify(after.activeWeeks) === JSON.stringify(before.activeWeeks)) {
            results.push({ id: row.id, status: 'duplicate', messages: ['现有安排已包含这些教学周，跳过'], course: before });
            continue;
          }
        }
      }
      if (before) {
        const prior = changes.find(change => change.after.id === before.id);
        if (prior) {
          if (request.strategy !== 'merge') fail('同批目标重复');
          prior.after = after;
        } else changes.push({ kind: request.strategy, before: structuredClone(before), after });
        updated.add(before.id);
        courses[courses.findIndex(item => item.id === before.id)] = after;
      } else {
        if (courses.some(item => item.id === after.id)) fail('候选标识已存在，请重新选择文件');
        courses.push(after); changes.push({ kind: 'add', before: null, after });
      }
      results.push({ id: row.id, status: 'ready', messages: warnings, course: after });
    } catch (error) { results.push({ id: row.id, status: 'invalid', messages: [error.message] }); }
  }
  if (courses.length > 500) fail('导入后课程超过 500 条，请减少本批选中项');
  const conflicts = [], seen = new Set();
  const changed = new Set(changes.map(change => change.after.id));
  const occurrences = effectiveCourses(courses, state.annotations ?? []);
  const occupied = [...occurrences, ...(state.events ?? []).filter(item => !item.completed)]
    .map(item => ({ item, ...interval(item) })).sort((a, b) => a.start - b.start);
  // Sweep chronological intervals. Cross-midnight events remain active until their actual end.
  let active = [];
  for (const current of occupied) {
    active = active.filter(other => other.end > current.start);
    for (const previous of active) {
      const event = changed.has(current.item.courseId) ? current.item : previous.item;
      const other = event === current.item ? previous.item : current.item;
      if (!changed.has(event.courseId)) continue;
      if (event.id === other.id || other.courseId === event.courseId) continue;
      const key = [event.id, other.id].sort((a, b) => a.localeCompare(b)).join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      if (conflicts.length < 300) conflicts.push({ key, courseId: event.courseId, date: event.date, time: `${event.startTime}–${event.endTime}`, title: event.title, other: other.title || '已有日程' });
      if (seen.size > 300) fail('冲突超过 300 项，请按学期或文件分批处理');
    }
    active.push(current);
  }
  if (seen.size > 300) fail('冲突超过 300 项，请按学期或文件分批处理');
  return { expectedRevision: state.calendarRevision, changes, results, conflicts, courses,
    valid: results.some(result => result.status !== 'invalid') && !results.some(result => result.status === 'invalid') };
}

export function importedCourseDate(course, week) {
  return shiftDate(course.semesterStart || SEMESTER_START, (week - 1) * 7 + course.day - 1);
}

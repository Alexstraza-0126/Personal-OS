import { effectiveCourses, interval, validDate, validTime } from '../../calendar/domain.mjs';
import type { EventInput } from '../../calendar/domain.mjs';
import type { HolidayAnnotation } from '../../../lib/personal-os-model';
import type { CalendarContext, CalendarContextEvent, CalendarSnapshot, ContextInterval, DateRange } from './context-types';
import { ContextReadError, freezeContext, readMetadata, readRange, requireContext, requireId, requireUniqueIds } from './context-validation';

function readInterval(entry: Partial<EventInput>): ContextInterval {
  try {
    const time = interval(entry);
    return { date: time.date, endDate: time.endDate, startTime: time.startTime, endTime: time.endTime,
      startAt: new Date(time.start).toISOString(), endAt: new Date(time.end).toISOString() };
  } catch {
    throw new ContextReadError('INVALID_INPUT', '日程包含无效的日期或起止时间，无法可靠计算空闲');
  }
}

/** Pure read adapter: accepts saved snapshots, never calls IPC, storage or an AI provider. */
export function readCalendarContext(snapshot: CalendarSnapshot, requestedRange: DateRange): CalendarContext {
  const metadata = readMetadata(snapshot);
  const { range, start, end } = readRange(requestedRange);
  requireContext(Array.isArray(snapshot.courses) && Array.isArray(snapshot.events) && Array.isArray(snapshot.annotations), '课程、日程和假期数据必须完整提供');
  requireUniqueIds(snapshot.courses);
  requireUniqueIds(snapshot.events);
  requireUniqueIds(snapshot.annotations);

  const courses = snapshot.courses.map((course) => {
    requireContext(Number.isInteger(course.day) && course.day >= 1 && course.day <= 7
      && Array.isArray(course.activeWeeks) && course.activeWeeks.every((week: number) => Number.isInteger(week) && week > 0)
      && new Set(course.activeWeeks).size === course.activeWeeks.length, '课程日期或周次无效');
    requireContext(typeof course.time === 'string' && (course.name === undefined || typeof course.name === 'string'), '课程时间或名称无效');
    for (const value of [course.row, course.span]) requireContext(value === undefined || (Number.isInteger(value) && value >= 1 && value <= 6), '课程节次无效');
    requireContext(course.fallbackEnd === undefined || validTime(course.fallbackEnd), '课程结束时间无效');
    requireContext(course.semesterStart === undefined || (validDate(course.semesterStart) && new Date(`${course.semesterStart}T12:00:00Z`).getUTCDay() === 1), '课程学期起点无效');
    return { ...course, activeWeeks: [...course.activeWeeks] };
  });
  const annotations: HolidayAnnotation[] = snapshot.annotations.map((item) => {
    requireContext(item.status === 'active' && item.kind === 'holiday' && validDate(item.date) && validDate(item.endDate)
      && item.date <= item.endDate && Array.isArray(item.courseIds), '假期出席数据无效');
    item.courseIds.forEach(requireId);
    // Attendance computation needs no notes or historical courseRefs.
    return { id: item.id, kind: 'holiday', title: '', date: item.date, endDate: item.endDate,
      courseIds: [...item.courseIds], note: '', source: 'user_confirmed', status: 'active', createdAt: '', updatedAt: '', courseRefs: [] };
  });
  const events: CalendarContextEvent[] = effectiveCourses(courses, annotations).map((course) => ({
    ...readInterval(course), id: course.id, title: course.title, kind: 'course', courseId: course.courseId,
    taskId: null, revision: null, fixed: true, completed: false, blocksTime: true,
  }));
  for (const event of snapshot.events) {
    requireContext(!event.id.startsWith('course:') && typeof event.title === 'string', '个人日程身份或标题无效');
    requireContext(event.kind === undefined || event.kind === 'event' || event.kind === 'travel', '个人日程类型无效');
    for (const value of [event.fixed, event.completed]) requireContext(value === undefined || typeof value === 'boolean', '日程标记无效');
    requireContext(event.revision === undefined || (Number.isSafeInteger(event.revision) && event.revision >= 0), '日程实体版本无效');
    if (event.taskId != null) requireId(event.taskId);
    // Legacy row/week fields are valid, but missing values must not imply a made-up time.
    if (!event.date) requireContext(Number.isInteger(event.week) && Number(event.week) > 0
      && Number.isInteger(event.day) && Number(event.day) >= 1 && Number(event.day) <= 7, '日程缺少有效日期');
    if (event.startTime === undefined || event.endTime === undefined) requireContext(Number.isInteger(event.row) && Number(event.row) >= 1 && Number(event.row) <= 6, '日程缺少有效时间');
    events.push({ ...readInterval(event), id: event.id, title: event.title, kind: event.kind ?? 'event', courseId: null,
      taskId: event.taskId ?? null, revision: event.revision ?? null, fixed: event.fixed ?? false,
      completed: event.completed ?? false, blocksTime: !event.completed });
  }
  return freezeContext({ ...metadata, range, events: events
    .filter((event) => Date.parse(event.startAt) < end && Date.parse(event.endAt) > start)
    .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id)) });
}

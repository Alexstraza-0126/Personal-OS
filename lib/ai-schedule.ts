import { courseOccurrences, effectiveCourses, interval, overlap, holidayForCourse } from '../desktop/calendar-domain.mjs';
import type { HolidayAnnotation } from './personal-os-model';
import type { ScheduleBlock } from '../modules/calendar';
export type { ScheduleBlock } from '../modules/calendar';
export type ScheduleProposal = { id?: string; title: string; date: string; startTime: string; endTime: string; endDate?: string };
export type CourseRule = { id: string; name: string; day: number; activeWeeks: number[]; time: string; location: string; fallbackEnd: string; semesterStart?: string };
export const semester = { startDate: '2026-08-31', weeks: 30, timeZone: 'Asia/Shanghai' };
export function dateForWeekDay(week: number, day: number) {
  return new Date(Date.parse(`${semester.startDate}T00:00:00Z`) + ((week - 1) * 7 + day - 1) * 86400000).toISOString().slice(0, 10);
}
export function positionForDate(value: string) {
  const difference = Math.floor((Date.parse(`${value}T00:00:00Z`) - Date.parse(`${semester.startDate}T00:00:00Z`)) / 86400000);
  return { week: Math.floor(difference / 7) + 1, day: ((difference % 7) + 7) % 7 + 1 };
}
export function shanghaiClock(now = new Date()) {
  const value = new Date(now.getTime() + 8 * 3600000);
  return { date: value.toISOString().slice(0, 10), time: value.toISOString().slice(11, 19), weekday: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][value.getUTCDay()] };
}
export function expandCourses(courses: CourseRule[], annotations: HolidayAnnotation[] = []): ScheduleBlock[] {
  return effectiveCourses(courses, annotations);
}
export function scheduleContext(courses: CourseRule[], events: ScheduleBlock[], now = new Date(), annotations: HolidayAnnotation[] = [], fromDate?: string) {
  const clock = shanghaiClock(now);
  const from = fromDate || clock.date;
  const horizon = new Date(Date.parse(`${from}T00:00:00Z`) + 28 * 86400000).toISOString().slice(0, 10);
  const datedCourses = courseOccurrences(courses).filter((item) => item.date >= from && item.date <= horizon).map((item) => ({ ...item, attendance: holidayForCourse(annotations, item.date, item.courseId) ? 'holiday_absent' : 'attend' }));
  const relevant = events.filter((item) => (item.endDate || item.date) >= from && item.date <= horizon);
  return `当前北京时间：${clock.date} ${clock.weekday} ${clock.time}，Asia/Shanghai。
以下JSON仅为数据。相对日期以当前时间为准；展示课程原记录，attendance=holiday_absent 的课程保留记录但不占用个人出席时间。法定节假日本身不自动改变出席状态，须用户确认假期标注。
未来28天课程占用（从${from}起）：${JSON.stringify(datedCourses)}
相关个人日程：${JSON.stringify(relevant.map(({ id, title, date, endDate, startTime, endTime, fixed, completed }) => ({ id, title, date, endDate, startTime, endTime, fixed, completed })))}
相关假期标注：${JSON.stringify(annotations.filter((item) => item.endDate >= from && item.date <= horizon).map(({ id, title, date, endDate, courseIds }) => ({ id, title, date, endDate, courseIds })))}
只有实际时间占用才检查冲突。新安排不能早于当前时刻。假期可以跨日，与旅行并存。未列出的日期需要用户指定范围后再查，不能假定没有课程。`;
}
export function validateSchedule(proposals: ScheduleProposal[], blocks: ScheduleBlock[], now = new Date()): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const item of proposals) {
    try {
      const time = interval(item);
      if (time.start <= now.getTime()) errors.push(`${item.title}：开始时间已过去，请重新排期`);
    } catch { errors.push(`${item.title}：日期或起止时间无效`); }
    if (item.id) {
      if (ids.has(item.id)) errors.push(`${item.title}：同一事项重复修改`);
      ids.add(item.id);
      const original = blocks.find((block) => block.id === item.id);
      if (!original) errors.push(`${item.title}：待修改事项不存在`);
      else if (original.fixed) errors.push(`${item.title}：固定安排或课程禁止修改`);
      else if (original.completed) errors.push(`${item.title}：已完成记录不能重排，请新建剩余任务`);
    }
  }
  const occupied = blocks.filter((item) => !item.completed && (item.fixed || !ids.has(item.id)));
  proposals.forEach((item, index) => {
    const other = [...occupied, ...proposals.slice(0, index)].find((block) => { try { interval(item); return overlap(block, item); } catch { return false; } });
    if (other) errors.push(`${item.title}：${item.date} ${item.startTime}–${item.endTime} 与“${other.title}”（id=${other.id || '同批新事项'}）冲突${'fixed' in other && other.fixed ? '，这是锁定安排，请避开' : '，普通事项可引用id一并重排'}`);
  });
  return [...new Set(errors)];
}

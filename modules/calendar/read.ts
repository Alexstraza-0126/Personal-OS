import { courseOccurrences, courseWeekOnDate, dateForPosition, effectiveCourses, interval, shiftDate, validDate } from './domain.mjs';
import type { CalendarSnapshot, Course, DateRange } from './contracts';
import { courseMaterialKey } from './format';

export function selectCoursesForWeek(courses: readonly Course[], week: number) {
  return courses.filter(course => course.activeWeeks.includes(courseWeekOnDate(course, dateForPosition(week, course.day))));
}

export function getCourseCatalog(courses: readonly Course[]) {
  return [...new Map(courses.map(course => [courseMaterialKey(course), {
    key: courseMaterialKey(course), name: course.name,
  }])).values()];
}

export function queryCalendar(snapshot: CalendarSnapshot, range: DateRange) {
  if (!validDate(range.startDate) || !validDate(range.endDate) || range.startDate > range.endDate
    || range.endDate > shiftDate(range.startDate, 90)) {
    throw new Error('请选择不超过 91 天的有效日期范围');
  }
  const starts = Date.parse(`${range.startDate}T00:00:00+08:00`);
  const ends = Date.parse(`${shiftDate(range.endDate, 1)}T00:00:00+08:00`);
  const events = snapshot.events.filter(event => {
    const time = interval(event);
    return time.start < ends && time.end > starts;
  });
  const courses = courseOccurrences([...snapshot.courses])
    .filter(course => course.date >= range.startDate && course.date <= range.endDate);
  const attended = new Set(effectiveCourses([...snapshot.courses], [...snapshot.annotations]).map(course => course.id));
  return {
    revision: snapshot.revision,
    events,
    courses: courses.map(course => ({ ...course, absent: !attended.has(course.id) })),
  };
}

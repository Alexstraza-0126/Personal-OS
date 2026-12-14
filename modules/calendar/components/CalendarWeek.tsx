'use client';

import { dateForPosition as dateForWeekDay, holidayForCourse } from '../domain.mjs';
import { dayNames, customTime, timeMinutes } from '../format';
import { slotTimes } from '../schedule-safety';
import { holidayForDate } from '../china-holidays';
import type { CalendarEvent, CalendarSnapshot, Course } from '../contracts';

export type CalendarWeekProps = {
  weekNumber: number;
  weekDates: readonly { label: string; date: string; month: number; active: boolean }[];
  livePosition: { week: number; day: number };
  visibleCourses: readonly Course[];
  visibleCustom: readonly CalendarEvent[];
  annotations: CalendarSnapshot['annotations'];
  onDay: (day: number) => void;
  onCreate: (day: number, start: string, end: string) => void;
  openCourse: (course: Course) => void;
  openCustom: (event: CalendarEvent) => void;
};

export function CalendarWeek({ weekNumber, weekDates, livePosition, visibleCourses, visibleCustom, annotations,
  onDay, onCreate, openCourse, openCustom }: CalendarWeekProps) {
  return (<div className="calendar-scroll">
                <div className="week-grid">
                  <div className="corner-label">GMT+8</div>
                  {weekDates.map((day, index) => (
                    <button key={`${day.month}-${day.date}`} className={`day-head ${day.active ? 'active' : ''}`} onClick={() => onDay(index + 1)}>
                      <span>{day.label}</span><strong>{day.date}</strong>{holidayForDate(dateForWeekDay(weekNumber, index + 1)) && <em className="holiday-badge">{holidayForDate(dateForWeekDay(weekNumber, index + 1))!.work ? '班' : '休'} · {holidayForDate(dateForWeekDay(weekNumber, index + 1))!.name}</em>}
                    </button>
                  ))}
                  {slotTimes.map((time, index) => <div key={time.label} className="time-label" style={{ gridRow: index + 2 }}>{time.label}</div>)}
                  {Array.from({ length: 42 }).map((_, index) => (
                    <button key={index} aria-label={`${dayNames[index % 7]} ${slotTimes[Math.floor(index / 7)].section}新建日程`} className={`grid-cell ${weekNumber === livePosition.week && index % 7 === livePosition.day - 1 ? 'today-column' : ''}`} style={{ gridColumn: (index % 7) + 2, gridRow: Math.floor(index / 7) + 2 }} onDoubleClick={() => { const range = slotTimes[Math.floor(index / 7)].range; onCreate(index % 7 + 1, range.slice(0, 5), range.slice(-5)); }} />
                  ))}
                  {Array.from({ length: 42 }, (_, index) => {
                    const day = index % 7 + 1, row = Math.floor(index / 7) + 1;
                    const courses = visibleCourses.filter((course) => course.day === day && row >= course.row && row < course.row + course.span);
                    const events = visibleCustom.filter((event) => {
                      const start = timeMinutes(customTime(event));
                      const displayRow = slotTimes.reduce((best, slot, index) => Math.abs(timeMinutes(slot.range) - start) < Math.abs(timeMinutes(slotTimes[best].range) - start) ? index : best, 0) + 1;
                      return event.day === day && displayRow === row;
                    });
                    if (!courses.length && !events.length) return null;
                    return <div key={`stack-${index}`} className="week-event-stack" style={{ gridColumn: day + 1, gridRow: row + 1 }}>{courses.map((course) => <button key={course.id} className={`course-card ${course.tone} ${holidayForCourse([...annotations], dateForWeekDay(weekNumber, course.day), course.id) ? 'holiday-absent' : ''}`} onClick={() => openCourse(course)}><span className="course-dot" /><strong>{course.name}{row > course.row ? '（续）' : ''}</strong><small>{course.time} · {course.location}</small>{holidayForCourse([...annotations], dateForWeekDay(weekNumber, course.day), course.id) && <em>课程记录保留 · 假期不出席</em>}</button>)}{events.map((event) => <button key={event.id} className="course-card custom" onClick={() => openCustom(event)}><span className="course-dot" /><strong>{event.completed ? '✓ ' : ''}{event.title}</strong><small>{customTime(event)} · 个人</small></button>)}</div>;
                  })}
                </div>
              </div>);
}

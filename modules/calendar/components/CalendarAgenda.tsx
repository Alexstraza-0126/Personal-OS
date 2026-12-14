'use client';

import { CalendarClock, ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CalendarEvent as CustomEvent, Course } from '../contracts';
import { dateForPosition as dateForWeekDay, holidayForCourse } from '../domain.mjs';
import { holidayForDate } from '../china-holidays';
import { customStart, customTime, dayNames, timeMinutes } from '../format';
import type { CalendarWeekProps } from './CalendarWeek';

type CalendarViewPorts = Pick<CalendarWeekProps, 'weekDates' | 'weekNumber' | 'openCourse' | 'openCustom'> & {
  annotations: NonNullable<Parameters<typeof holidayForCourse>[0]>;
};

export function CalendarAgenda({ weekDates, weekNumber, selectedDay, annotations, dayItems,
  onSelectDay, onCreate, openCourse, openCustom }: CalendarViewPorts & {
  selectedDay: number; dayItems: readonly (Course | CustomEvent)[];
  onSelectDay: (day: number) => void; onCreate: () => void;
}) {
  return (<><div className="day-selector">
                  {weekDates.map((day, index) => <button key={day.date} className={selectedDay === index + 1 ? 'active' : ''} onClick={() => onSelectDay(index + 1)}><span>{day.label}</span><b>{day.date}</b>{holidayForDate(dateForWeekDay(weekNumber, index + 1)) && <em className="holiday-badge">{holidayForDate(dateForWeekDay(weekNumber, index + 1))!.work ? '班' : '休'}</em>}</button>)}
                </div>
                <div className="day-agenda">
                  <div className="day-agenda-title"><div><span>{weekDates[selectedDay - 1].month} 月 {weekDates[selectedDay - 1].date} 日</span><h2>{dayNames[selectedDay - 1]}安排</h2></div><small>{dayItems.length} 项日程</small></div>
                  {dayItems.length ? <div className="agenda-list daily-timeline">{dayItems.map((item) => {
                    const isCourse = 'location' in item;
                    return <button key={item.id} onClick={() => isCourse ? openCourse(item as Course) : openCustom(item as CustomEvent)}><time>{isCourse ? (item as Course).time : customTime(item as CustomEvent)}</time><i className={isCourse ? (item as Course).tone : 'custom'} /><span><strong>{isCourse ? (item as Course).name : (item as CustomEvent).title}</strong><small>{isCourse ? (holidayForCourse(annotations, dateForWeekDay(weekNumber, (item as Course).day), item.id) ? '课程记录保留 · 假期不出席' : (item as Course).location) : ((item as CustomEvent).note || '个人安排')}</small></span><ChevronRight /></button>;
                  })}</div> : <div className="empty-state"><CalendarClock /><h3>这一天还没有安排</h3><p>可以按分钟自由安排，不受课程时间段限制。</p><Button onClick={onCreate}><Plus />安排一段时间</Button></div>}
                </div>
                </>);
}

export function CalendarList({ weekDates, weekNumber, viewedWeek, visibleCourses, visibleCustom, annotations, openCourse, openCustom }:
  CalendarViewPorts & Pick<CalendarWeekProps, 'visibleCourses' | 'visibleCustom'> & { viewedWeek: number }) {
  return (<div className="list-view">
                <div className="list-heading"><div><span>第 {viewedWeek} 周</span><h2>全部日程</h2></div><small>{visibleCourses.length + visibleCustom.length} 项</small></div>
                <div className="schedule-list">{dayNames.map((day, index) => {
                  const items = [...visibleCourses.filter((item) => item.day === index + 1), ...visibleCustom.filter((item) => item.day === index + 1)].sort((a, b) => timeMinutes('location' in a ? a.time : customStart(a)) - timeMinutes('location' in b ? b.time : customStart(b)));
                  if (!items.length) return null;
                  return <section key={day}><h3>{day}<span>{weekDates[index].month}/{weekDates[index].date}</span></h3>{items.map((item) => {
                    const isCourse = 'location' in item;
                    return <button key={item.id} onClick={() => isCourse ? openCourse(item as Course) : openCustom(item as CustomEvent)}><i className={isCourse ? (item as Course).tone : 'custom'} /><span><strong>{isCourse ? (item as Course).name : (item as CustomEvent).title}</strong><small>{isCourse ? (holidayForCourse(annotations, dateForWeekDay(weekNumber, (item as Course).day), item.id) ? '课程记录保留 · 假期不出席' : `${(item as Course).location} · ${(item as Course).teacher}`) : ((item as CustomEvent).note || '个人日程')}</small></span><time>{isCourse ? (item as Course).time : customTime(item as CustomEvent)}</time></button>;
                  })}</section>;
                })}</div>
              </div>);
}

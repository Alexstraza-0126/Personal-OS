import { interval, overlap, shiftDate, validTime, type EventInput } from './domain.mjs';
import { queryCalendar } from './read';
import type { CalendarSnapshot, DateRange } from './contracts';

export function checkConflicts(snapshot: CalendarSnapshot, candidate: EventInput) {
  const { date, endDate } = interval(candidate);
  const view = queryCalendar(snapshot, { startDate: date, endDate });
  return {
    revision: view.revision,
    conflicts: [...view.courses.filter(course => !course.absent), ...view.events.filter(event => !event.completed)]
      .filter(event => event.id !== candidate.id && overlap(candidate, event)),
  };
}

export function findFreeSlots(range: DateRange, rangeEnd: number, window: { startTime: string; endTime: string },
  occupied: readonly { start: number; end: number }[], now: number, minDurationMinutes: number) {
  const merged: { start: number; end: number }[] = [];
  for (const busy of [...occupied].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const previous = merged.at(-1);
    if (previous && busy.start <= previous.end) previous.end = Math.max(previous.end, busy.end);
    else merged.push({ start: busy.start, end: busy.end });
  }
  const freeSlots: { date: string; endDate: string; startTime: string; endTime: string; startAt: string; endAt: string; durationMinutes: number }[] = [];
  const local = (time: number) => new Date(time + 8 * 3600000).toISOString();
  const append = (start: number, end: number) => {
    const durationMinutes = (end - start) / 60000;
    if (durationMinutes < minDurationMinutes) return;
    const from = local(start), to = local(end);
    freeSlots.push({
      date: from.slice(0, 10), endDate: to.slice(0, 10), startTime: from.slice(11, 16), endTime: to.slice(11, 16),
      startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), durationMinutes,
    });
  };
  const earliestStart = (Math.floor(now / 60000) + 1) * 60000;
  for (let date = range.startDate; date <= range.endDate; date = shiftDate(date, 1)) {
    const endDate = window.endTime === '00:00' ? shiftDate(date, 1) : date;
    const daily = interval({ ...window, date, endDate });
    let cursor = Math.max(daily.start, earliestStart);
    const end = Math.min(daily.end, rangeEnd);
    if (cursor >= end) continue;
    for (const busy of merged) {
      if (busy.end <= cursor) continue;
      if (busy.start >= end) break;
      append(cursor, Math.min(busy.start, end));
      cursor = Math.max(cursor, busy.end);
      if (cursor >= end) break;
    }
    append(cursor, end);
  }
  return freeSlots;
}

export function queryAvailability(snapshot: CalendarSnapshot, range: DateRange, window: { startTime: string; endTime: string },
  now: Date, minDurationMinutes: number) {
  const view = queryCalendar(snapshot, range);
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(minDurationMinutes) || minDurationMinutes < 1 || minDurationMinutes > 1440) {
    throw new Error('请选择有效的计算时间和 1–1440 分钟的最短时长');
  }
  if (!validTime(window.startTime) || !validTime(window.endTime) || (window.endTime !== '00:00' && window.endTime <= window.startTime)) {
    throw new Error('每日查询窗口必须在同一天内，或结束于次日零点');
  }
  const occupied = [...view.courses.filter(course => !course.absent), ...view.events.filter(event => !event.completed)].map(interval);
  const end = Date.parse(`${shiftDate(range.endDate, 1)}T00:00:00+08:00`);
  return { revision: view.revision, freeSlots: findFreeSlots(range, end, window, occupied, now.getTime(), minDurationMinutes) };
}

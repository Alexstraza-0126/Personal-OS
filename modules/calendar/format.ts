import { slotRange } from './schedule-safety';
import type { CalendarEvent, Course } from './contracts';

export function timeMinutes(value?: string) {
  const match = value?.match(/(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
}

export function formatMinutes(value: number) {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

export function customTime(item: CalendarEvent) {
  const showEndDate = !item.displayDate && item.endDate && item.endDate !== item.date;
  return item.startTime && item.endTime ? `${item.startTime}–${showEndDate ? item.endDate + ' ' : ''}${item.endTime === '00:00' && !showEndDate ? '24:00' : item.endTime}` : slotRange(item.row);
}

export function customStart(item: CalendarEvent) {
  return item.startTime ?? slotRange(item.row).slice(0, 5);
}

export function courseMaterialKey(course: Course) {
  return course.code?.trim() || course.name.trim() || course.id;
}

export const dayNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

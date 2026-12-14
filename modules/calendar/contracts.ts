import type { HolidayAnnotation } from '../../lib/personal-os-model';
import type { CourseInput, EventInput } from './domain.mjs';

export type Course = CourseInput & {
  name: string;
  row: number;
  span: number;
  location: string;
  teacher: string;
  weeks: string;
  code: string;
  tone: CalendarTone;
  semesterName?: string;
  startPeriod?: number;
  endPeriod?: number;
};
export type CalendarTone = 'violet' | 'orange' | 'blue' | 'green' | 'pink' | 'ink' | 'cyan' | 'muted' | 'custom';
export type CalendarEvent = EventInput & {
  day: number;
  row: number;
  week: number;
  note: string;
  important?: boolean;
  displayDate?: string;
  isRest?: boolean;
  materialCollectionId?: string;
  taskId?: string;
};
export type CourseReview = { id: string; courseId: string; courseName: string; date: string; summary: string; createdAt: string };
export type CalendarSnapshot = Readonly<{
  revision: number;
  courses: readonly Course[];
  events: readonly CalendarEvent[];
  annotations: readonly HolidayAnnotation[];
}>;
export type CalendarReader = { read: () => Promise<CalendarSnapshot> };
export type DateRange = Readonly<{ startDate: string; endDate: string }>;
export type EventDraft = { title: string; note: string; date: string; endDate?: string; startTime: string; endTime: string };

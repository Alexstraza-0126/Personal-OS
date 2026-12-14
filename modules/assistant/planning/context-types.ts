import type { CourseInput, EventInput } from '../../calendar/domain.mjs';
import type { CalendarBlockRecord, HolidayAnnotation, TaskRecord, TaskStatus } from '../../../lib/personal-os-model';

export const AGENT_TIME_ZONE = 'Asia/Shanghai' as const;
export const MAX_CONTEXT_DAYS = 7;
export type ContextSource = 'desktop' | 'local-preview';
export type DateRange = Readonly<{ startDate: string; endDate: string }>;

/** Supplied by the caller after a successful, complete read of saved data. */
export type SnapshotMetadata = Readonly<{
  source: ContextSource;
  capturedAt: string;
  calendarRevision: number | null;
  complete: true;
}>;
export type ContextMetadata = SnapshotMetadata & Readonly<{ timeZone: typeof AGENT_TIME_ZONE }>;
export type CalendarSnapshot = SnapshotMetadata & Readonly<{
  courses: readonly (Readonly<Omit<CourseInput, 'activeWeeks'>> & { readonly code?: string; readonly activeWeeks: readonly number[] })[];
  events: readonly Readonly<EventInput & { taskId?: string | null; revision?: number }>[];
  annotations: readonly (Readonly<Omit<HolidayAnnotation, 'courseIds' | 'courseRefs'>> & {
    readonly courseIds: readonly string[];
    readonly courseRefs: readonly Readonly<HolidayAnnotation['courseRefs'][number]>[];
  })[];
}>;

export type ContextInterval = Readonly<{
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  startAt: string;
  endAt: string;
}>;
export type CalendarContextEvent = ContextInterval & Readonly<{
  id: string;
  title: string;
  kind: 'course' | 'event' | 'travel';
  courseId: string | null;
  taskId: string | null;
  revision: number | null;
  fixed: boolean;
  completed: boolean;
  blocksTime: boolean;
}>;
export type CalendarContext = ContextMetadata & Readonly<{
  range: DateRange;
  events: readonly CalendarContextEvent[];
}>;

/** Structural subset of page StudyTask; importing the page would couple the agent to React. */
export type LegacyTaskInput = Readonly<{
  id: string;
  title: string;
  status: 'inbox' | 'scheduled' | 'done';
  source: string;
  scheduledEventId?: string;
}>;
export type TaskSnapshot = SnapshotMetadata & (
  | Readonly<{
    format: 'records';
    tasks: readonly Readonly<TaskRecord>[];
    calendarBlocks: readonly Readonly<Pick<CalendarBlockRecord, 'id' | 'taskId'>>[];
  }>
  | Readonly<{ format: 'legacy'; tasks: readonly LegacyTaskInput[] }>
);
export type TaskContextItem = Readonly<{
  id: string;
  title: string;
  status: TaskStatus;
  estimatedMinutes: number | null;
  remainingMinutes: number | null;
  dueAt: string | null;
  source: string;
  revision: number | null;
  /** null means unavailable, whereas [] means a complete read found no linked blocks. */
  calendarBlockIds: readonly string[] | null;
  /** A legacy hint, never treated as an authoritative CalendarBlock.taskId association. */
  legacyScheduledEventId: string | null;
}>;
export type TaskContext = Omit<ContextMetadata, 'complete'> & Readonly<{
  format: TaskSnapshot['format'];
  tasks: readonly TaskContextItem[];
  totalMatching: number;
  complete: boolean;
  truncated: boolean;
}>;
export type TaskReadOptions = Readonly<{
  taskIds?: readonly string[];
  includeCompleted?: boolean;
  limit?: number;
}>;

export type AvailabilityOptions = Readonly<{
  /** Explicit clock, with timezone offset, for deterministic future-only calculations. */
  now: string;
  minDurationMinutes: number;
  /** Explicit daily search window. End 00:00 means the following midnight. */
  dailyWindow: Readonly<{ startTime: string; endTime: string }>;
}>;
export type Availability = ContextMetadata & Readonly<{
  range: DateRange;
  calculatedAt: string;
  dailyWindow: AvailabilityOptions['dailyWindow'];
  minDurationMinutes: number;
  freeSlots: readonly (ContextInterval & Readonly<{ durationMinutes: number }>)[];
}>;

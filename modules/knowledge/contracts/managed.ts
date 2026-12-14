import type { CalendarTone as Tone } from '../../calendar';

export type CourseMaterial = { id: string; courseId: string; name: string; storedPath: string; size: number; extension: string; addedAt: string; folder?: string; topic?: string };
export type MaterialCollection = { courseKey?: string; id: string; name: string; note: string; tone: Tone };

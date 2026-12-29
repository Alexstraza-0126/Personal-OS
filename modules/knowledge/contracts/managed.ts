import type { CalendarTone as Tone } from '../../calendar';

export type CourseMaterial = { id: string; courseId: string; name: string; storedPath: string; size: number; extension: string; addedAt: string; folder?: string; topic?: string };
export type MaterialCollection = { courseKey?: string; id: string; name: string; note: string; tone: Tone };

export type MaterialCheck = {
  path: string;
  kind: 'staged' | 'registered' | 'unknown' | 'missing' | 'skipped';
  bytes?: number;
  group?: number;
};

export type MaterialReviewPort = {
  inspect: () => Promise<MaterialCheck[]>;
  onOpenChange?: (open: boolean) => void;
  sources: { id: string; title: string }[];
  resolve?: (taskId: string) => Promise<{ valid: boolean; reason?: string }>;
};

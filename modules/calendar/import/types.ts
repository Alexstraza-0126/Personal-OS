export type ImportSource = { file: string; sheet?: string; page?: number | null; row?: number | null; contentHash?: string; recordKey?: string };
export type ImportRow = {
  id: string; name: string; teacher: string; location: string; code: string;
  day: number | string; startPeriod: number | string; endPeriod: number | string; weeksText: string;
  semesterStart?: string; semesterName?: string; selected: boolean; updateTargetId: string;
  source: ImportSource; raw: string; confidence: number;
};
export type ImportedCourse = {
  id: string; name: string; teacher: string; location: string; code: string; day: number;
  row: number; span: number; time: string; activeWeeks: number[]; weeks: string; tone: 'violet' | 'orange' | 'blue' | 'green' | 'pink' | 'ink' | 'cyan' | 'muted' | 'custom';
  semesterStart?: string; semesterName?: string; startPeriod?: number; endPeriod?: number; importSource?: ImportSource;
};
export type ImportConfig = { semesterStart: string; semesterName: string; defaultWeeks: string; periodMap: string; confirmed: boolean };
export type ImportRequest = { rows: ImportRow[]; config: ImportConfig; strategy: 'add' | 'merge' | 'update' };
export type ImportConflict = { key: string; courseId: string; date: string; time: string; title: string; other: string };
export type ImportPreview = {
  expectedRevision: number; fingerprint: string; request: ImportRequest;
  changes: { kind: string; before: ImportedCourse | null; after: ImportedCourse }[];
  results: { id: string; status: 'ready' | 'duplicate' | 'invalid'; messages: string[]; course?: ImportedCourse }[];
  conflicts: ImportConflict[]; courses: ImportedCourse[]; valid: boolean;
};
export type ImportPage = { source: ImportSource; headers: string[]; layout: string; warning?: string; ocr: boolean; text: string };
export type ImportJob = {
  id: string; status: 'ready' | 'running' | 'done' | 'cancelled'; progress: string;
  files: { name: string; error?: string; done?: boolean }[]; rows: ImportRow[]; pages: ImportPage[];
};
export type CourseImportApi = {
  select: () => Promise<ImportJob | null>;
  drop: (files: File[]) => Promise<ImportJob>;
  start: (id: string, headers: Record<string, string>) => Promise<void>;
  status: (id: string) => Promise<ImportJob>;
  cancel: (id: string) => Promise<void>;
  preview: (request: ImportRequest) => Promise<ImportPreview>;
  apply: (preview: ImportPreview, acceptConflicts: boolean) => Promise<{ courses: ImportedCourse[]; calendarRevision: number; count: number }>;
};

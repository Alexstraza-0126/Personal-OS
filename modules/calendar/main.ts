import type { DatabaseSync } from 'node:sqlite';

export function readLinkedBlockIds(db: DatabaseSync, taskId: string) {
  return (db.prepare('SELECT id FROM calendar_blocks WHERE task_id=? ORDER BY id').all(taskId) as { id: string }[]).map(row => row.id);
}

export function readDayPlanningFacts(db: DatabaseSync, day: { startAt: string; endAt: string }) {
  const events = (db.prepare(`SELECT id,date,start_time AS startTime,end_time AS endTime,start_at AS startAt,end_at AS endAt,
    fixed,completed,revision,json_extract(payload,'$.endDate') AS endDate,json_extract(payload,'$.kind') AS kind
    FROM calendar_blocks WHERE start_at<? AND end_at>? ORDER BY id LIMIT 1001`).all(day.endAt, day.startAt) as Array<Record<string, unknown>>)
    .map(row => ({ ...row, title: '', fixed: Boolean(row.fixed), completed: Boolean(row.completed), kind: row.kind ?? 'event', endDate: row.endDate ?? row.date }));
  const courses = db.prepare(`SELECT json_extract(j.value,'$.id') AS id,json_extract(j.value,'$.day') AS day,
    json_extract(j.value,'$.activeWeeks') AS activeWeeks,json_extract(j.value,'$.time') AS time,
    json_extract(j.value,'$.row') AS row,json_extract(j.value,'$.span') AS span,json_extract(j.value,'$.fallbackEnd') AS fallbackEnd,
    json_extract(j.value,'$.semesterStart') AS semesterStart
    FROM documents d,json_each(d.value) j WHERE d.key='courses' LIMIT 501`).all() as Array<Record<string, unknown>>;
  const hasCourses = Boolean(db.prepare("SELECT key FROM documents WHERE key='courses'").get());
  const annotations = db.prepare(`SELECT id,json_extract(payload,'$.date') AS date,json_extract(payload,'$.endDate') AS endDate,
    json_extract(payload,'$.courseIds') AS courseIds FROM calendar_annotations WHERE status='active' LIMIT 1001`).all() as Array<Record<string, unknown>>;
  return { events, courses, annotations, hasCourses };
}

/** Explicit linked-slot review only. A sentinel keeps partial results from being used. */
export function readLinkedIntervals(db: DatabaseSync, taskId: string) {
  return db.prepare(`SELECT start_at AS startAt, end_at AS endAt
    FROM calendar_blocks WHERE task_id=? ORDER BY id LIMIT 1001`).all(taskId) as Array<{
    startAt: string | null; endAt: string | null;
  }>;
}

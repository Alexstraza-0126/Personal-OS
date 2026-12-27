import type { DatabaseSync } from 'node:sqlite';

export function readDueTaskFacts(db: DatabaseSync, risk: boolean, taskId?: string | null, scanIds?: readonly string[], window?: { after: string; through: string }) {
  const taskQuery = `SELECT id,title,status,revision,json_extract(payload,'$.dueAt') AS dueAt FROM tasks`;
  if (risk && scanIds && window) {
    const ids = scanIds.map(() => '?').join(',') || 'NULL';
    const sql = `${taskQuery} WHERE id IN (${ids}) OR (status NOT IN ('done','completed','cancelled')
      AND julianday(json_extract(payload,'$.dueAt')) > julianday(?)
      AND julianday(json_extract(payload,'$.dueAt')) <= julianday(?)) ORDER BY id LIMIT 101`;
    return db.prepare(sql).all(...scanIds, window.after, window.through) as Array<{
      id: string; title: string; status: import('./contracts').StudyTask['status']; revision: number; dueAt: string | null;
    }>;
  }
  const rows = (risk
    ? scanIds === undefined ? db.prepare(`${taskQuery} WHERE id=?`).all(taskId!)
      : db.prepare(`${taskQuery} WHERE status NOT IN ('done','completed','cancelled') OR id IN (${scanIds.map(() => '?').join(',') || 'NULL'}) ORDER BY id LIMIT 101`).all(...scanIds)
    : db.prepare(`${taskQuery} WHERE status NOT IN ('done','completed','cancelled') ORDER BY id LIMIT 101`).all()) as Array<{ id: string; title: string; status: import('./contracts').StudyTask['status']; revision: number; dueAt: string | null }>;
  return rows;
}

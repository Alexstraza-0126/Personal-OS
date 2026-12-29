import type { DatabaseSync } from 'node:sqlite';
import { readLinkedIntervals } from '../../calendar/main';
import { readDueTaskFacts } from '../../tasks/main';
import { validateSuggestionWriteOptions, validateSuggestionTimestamp } from '../suggestion-validation';
import { TASK_RISK_MAX_TASKS, TASK_RISK_WINDOW_HOURS } from '../task-risk/task-risk-policy';
import { normalizeTaskRiskTimestamp } from '../task-risk/task-risk-validation';
import { SuggestionError } from '../types';
import type { SuggestionSnapshot, SuggestionUserWriteOptions } from '../types';
import type { LinkedScheduleWarning, SuggestionCheckSummary } from '../experience/experience-types';

function classify(intervals: ReturnType<typeof readLinkedIntervals>, deadline: string) {
  if (intervals.length > 1000) return 'incomplete';
  let allLate = true;
  for (const slot of intervals) {
    try {
      const start = normalizeTaskRiskTimestamp(slot.startAt);
      const end = normalizeTaskRiskTimestamp(slot.endAt);
      if (start >= end) return 'incomplete';
      if (start <= deadline) allLate = false;
    } catch { return 'incomplete'; }
  }
  return intervals.length && allLate ? 'late' : null;
}

/** Each call is a single, user-initiated review. It never creates an unscheduled-task record. */
export function checkLateSchedules(db: DatabaseSync, read: () => SuggestionSnapshot,
  options: SuggestionUserWriteOptions, clock = new Date().toISOString()) {
  const { expectedVersion } = validateSuggestionWriteOptions(options, true);
  const snapshot = read();
  if (snapshot.generation !== expectedVersion.generation || snapshot.revision !== expectedVersion.revision) {
    throw new SuggestionError('VERSION_CONFLICT', '建议已变化，请重新载入。');
  }
  if (!snapshot.policy.enabled || !snapshot.policy.scenarios.task_risk) {
    throw new SuggestionError('POLICY_DISABLED', '请先启用任务风险提醒。');
  }
  const now = validateSuggestionTimestamp(clock);
  if (snapshot.lastMutationAt && snapshot.lastMutationAt > now) throw new SuggestionError('CLOCK_ROLLBACK', '请先核对时钟。');
  const linkedWarnings: LinkedScheduleWarning[] = [];
  db.exec('BEGIN');
  try {
    const rows = readDueTaskFacts(db, true, undefined, []);
    if (rows.length > TASK_RISK_MAX_TASKS) throw new SuggestionError('INVALID_INPUT', '未完成任务超过 100 条（含无截止时间的任务），待办超过检查范围，请手动核对。');
    for (const task of rows) {
      if (!task.dueAt) continue;
      const deadline = normalizeTaskRiskTimestamp(task.dueAt);
      if (deadline <= now || Date.parse(deadline) - Date.parse(now) > TASK_RISK_WINDOW_HOURS * 3600000) continue;
      const reason = classify(readLinkedIntervals(db, task.id), deadline);
      if (reason) linkedWarnings.push({ taskId: task.id, title: task.title.slice(0, 100), deadline, reason });
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  const check: SuggestionCheckSummary = { status: 'completed', createdCount: 0, invalidatedCount: 0, linkedWarnings,
    message: linkedWarnings.length ? '请核对以上任务，未修改日程。' : '未来 48 小时截止的任务中，未发现全部排期过晚的情况。' };
  return { snapshot, check };
}

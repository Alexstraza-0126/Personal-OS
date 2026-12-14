import type { SuggestionPolicy } from '../types';
import { validateCreateSuggestion } from '../suggestion-validation';
import { checkTaskRiskPolicy, TASK_RISK_WINDOW_HOURS } from './task-risk-policy';
import { normalizeTaskRiskTimestamp, validateTaskRiskContext } from './task-risk-validation';
import { TaskRiskError } from './types';
import type { TaskRiskCandidate, TaskRiskDetectionResult, TaskRiskExcludedReason } from './types';

function displayTitle(value: string): string {
  const plain = value.replace(/\s+/g, ' ').trim();
  let title = '';
  for (const character of plain) { if (title.length + character.length > 80) break; title += character; }
  return title.length < plain.length ? `${title}…` : title;
}
/** Pure detection only: no Store, service, business reads, planning or execution. */
export function detectTaskRisks(context: unknown, options: Readonly<{ policy: SuggestionPolicy; now: string }>): TaskRiskDetectionResult {
  try {
    const gate = checkTaskRiskPolicy(options.policy);
    if (!gate.allowed) return Object.freeze({ status: 'disabled', reason: gate.reason === 'global_disabled' ? 'global_disabled' : 'scenario_disabled', suggestions: Object.freeze([] as const) });
    const now = normalizeTaskRiskTimestamp(options.now), checked = validateTaskRiskContext(context, now);
    const suggestions: TaskRiskCandidate[] = [], excluded: { taskId: string; reason: TaskRiskExcludedReason }[] = [];
    for (const task of checked.tasks) {
      let reason: TaskRiskExcludedReason | null = null;
      if (task.status === 'done') reason = 'completed';
      else if (task.status === 'cancelled') reason = 'cancelled';
      else if (task.deadline === null) reason = 'no_deadline';
      else if (task.hasLinkedSchedule) reason = 'linked_schedule';
      else if (task.deadline <= now) reason = 'deadline_passed';
      else if (Date.parse(task.deadline) - Date.parse(now) > TASK_RISK_WINDOW_HOURS * 3600000) reason = 'outside_window';
      if (reason !== null) { excluded.push(Object.freeze({ taskId: task.id, reason })); continue; }
      const deadline = task.deadline!;
      const localDeadline = new Date(Date.parse(deadline) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
      const candidate = validateCreateSuggestion({ type: 'task_risk', taskId: task.id, title: `待核对：${displayTitle(task.title)}`,
        description: `任务将在 ${localDeadline}（北京时间）截止，目前未发现关联日程。可以查看任务并决定是否安排时间。`,
        priority: 'attention', deadline, dedupeKey: `task-risk:${task.id}:${deadline}`,
        topicKey: `task-risk:${encodeURIComponent(task.id)}`, episodeKey: deadline, expiresAt: deadline,
        taskRiskBasis: { ...checked.basis, taskRevision: task.revision } }) as TaskRiskCandidate;
      suggestions.push(candidate);
    }
    suggestions.sort((a, b) => a.deadline < b.deadline ? -1 : a.deadline > b.deadline ? 1 : a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0);
    return Object.freeze({ status: 'ready', suggestions: Object.freeze(suggestions), excluded: Object.freeze(excluded),
      checkedTasks: Object.freeze(checked.tasks.map(task => Object.freeze({ taskId: task.id, revision: task.revision, deadline: task.deadline }))),
      basis: checked.basis, detectedAt: now });
  } catch (error) {
    return Object.freeze({ status: error instanceof TaskRiskError && error.code === 'INSUFFICIENT_CONTEXT' ? 'insufficient_context' : 'invalid_input',
      reason: error instanceof TaskRiskError ? error.code : 'INVALID_INPUT', message: error instanceof Error ? error.message : '无法核对 Task Context', suggestions: Object.freeze([] as const) });
  }
}

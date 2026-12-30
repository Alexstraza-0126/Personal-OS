import { checkTopicCooldown } from './suggestion-policy';
import { SuggestionError } from './types';
import type { Suggestion, SuggestionService, SuggestionSnapshot, SuggestionUserWriteOptions, SuggestionVersion } from './types';
import type { ProactiveBusinessContext, SuggestionCheckSummary } from './experience/experience-types';
import { validateSuggestionTimestamp, validateSuggestionWriteOptions } from './suggestion-validation';
import { generateTaskRiskSuggestions } from './task-risk/task-risk-suggestion-service';
import { generateDailyPlanningSuggestion } from './daily-planning/daily-planning-suggestion-service';
import { getDailyPlanningDay } from './daily-planning/daily-planning-validation';

export type SuggestionCheckScope = Readonly<{ taskRisk: boolean; dailyPlanning: boolean; riskTaskIds: readonly string[]; recentOnly?: boolean }>;
export type SuggestionCheckContext = Readonly<{ taskRisk: ProactiveBusinessContext['tasks']; dailyPlanning: ProactiveBusinessContext | null }>;
export type SuggestionCheckContextReader = (scope: SuggestionCheckScope, now: string) => SuggestionCheckContext | Promise<SuggestionCheckContext>;
export type { SuggestionCheckSummary } from './experience/experience-types';
export type SuggestionCheckResult = Readonly<{ snapshot: SuggestionSnapshot; check: SuggestionCheckSummary }>;
class CheckFailure extends Error { constructor(public readonly code: string, message: string) { super(message); } }
function version(snapshot: SuggestionSnapshot): SuggestionVersion { return { generation: snapshot.generation, revision: snapshot.revision }; }
function same(expected: SuggestionVersion, actual: SuggestionSnapshot): void {
  if (expected.generation !== actual.generation || expected.revision !== actual.revision) throw new SuggestionError('VERSION_CONFLICT', '检查期间建议或授权已变化，请重新检查。');
}
/** Explicit user invocation only. No subscriptions, clocks scheduled in the background, Planner or UI. */
export function createSuggestionCheckService(service: SuggestionService, readContext: SuggestionCheckContextReader,
  now: () => string = () => new Date().toISOString(),
  serviceAtClock: (clock: string) => SuggestionService = () => service) {
  let running = false;
  return Object.freeze({ check: async (options: SuggestionUserWriteOptions, recentOnly = false): Promise<SuggestionCheckResult> => {
    if (running) throw new SuggestionError('INVALID_TRANSITION', '检查正在进行，请等待本次结果。');
    running = true; const created: Suggestion[] = [], invalidated = new Set<string>();
    let duplicate = 0, cooldown = 0, pastDeadline = 0;
    const retry: string[] = [];
    function explain() {
      const reasons: string[] = [];
      if (duplicate) reasons.push(`已有 ${duplicate} 条同周期记录`);
      if (cooldown) reasons.push(`${cooldown} 项仍在冷却`);
      if (!reasons.length) reasons.push('当前没有符合条件的事项');
      if (pastDeadline) reasons.push(`${pastDeadline} 项在截止前冷却不会结束`);
      const pending = service.listAvailableSuggestions().length;
      if (pending) reasons.push(`当前待处理共 ${pending} 条`);
      if (retry.length) reasons.push(`最早可于 ${new Date(retry.sort()[0]).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（北京时间）复查冷却项`);
      return reasons.join('，') + '。';
    }
    function result(status: SuggestionCheckSummary['status'], message: string, errorCode?: string): SuggestionCheckResult {
      return Object.freeze({ snapshot: service.getSnapshot(), check: Object.freeze({ status, createdCount: created.length, invalidatedCount: invalidated.size,
        message, ...(status === 'completed' && !created.length && { explanation: explain() }), ...(errorCode ? { errorCode } : {}) }) });
    }
    try {
      const checked = validateSuggestionWriteOptions(options, true), initial = service.getSnapshot();
      same(checked.expectedVersion, initial);
      if (!initial.policy.enabled) return result('disabled', '主动辅助已关闭，请在设置中开启后再检查。');
      const scope: SuggestionCheckScope = Object.freeze({ taskRisk: initial.policy.scenarios.task_risk, dailyPlanning: !recentOnly && initial.policy.scenarios.daily_planning,
        ...(recentOnly && { recentOnly }),
        riskTaskIds: Object.freeze([...new Set(initial.suggestions.filter(item => item.type === 'task_risk' && item.taskId && ['new', 'snoozed'].includes(item.status)).map(item => item.taskId!))]) });
      if (!scope.taskRisk && !scope.dailyPlanning) return result('disabled', '请先开启任务截止提醒或每日规划邀请场景。');
      const startedAt = validateSuggestionTimestamp(now());
      if (initial.lastMutationAt !== null && startedAt < initial.lastMutationAt) throw new SuggestionError('CLOCK_ROLLBACK', '请核对系统时间后重新检查。');
      let expected = version(initial);
      const context = await readContext(scope, startedAt);
      same(expected, service.getSnapshot());
      const detectionAt = validateSuggestionTimestamp(now());
      if (detectionAt < startedAt || getDailyPlanningDay(detectionAt).localDate !== getDailyPlanningDay(startedAt).localDate) {
        throw new SuggestionError('INVALID_INPUT', '读取期间日期或系统时间已变化，请重新检查。');
      }
      // The existing generation bridges use one explicit detection instant for their batch.
      // Compose a Core service using that same instant; retain the real clock as a write fence.
      const writes = serviceAtClock(detectionAt);
      function liveClock(): string {
        const clock = validateSuggestionTimestamp(now());
        if (clock < detectionAt || getDailyPlanningDay(clock).localDate !== getDailyPlanningDay(detectionAt).localDate) {
          throw new SuggestionError('CLOCK_ROLLBACK', '保存期间日期或系统时间已变化，请重新检查。');
        }
        return clock;
      }
      function afterWrite(previous: SuggestionVersion): void {
        const fresh = service.getSnapshot();
        if (fresh.revision !== previous.revision + 1 || (previous.generation !== null && fresh.generation !== previous.generation)) {
          throw new SuggestionError('VERSION_CONFLICT', '保存期间建议或授权已变化，请重新检查。');
        }
        expected = version(fresh);
      }
      const guarded = Object.freeze({
        getSnapshot: () => { const snapshot = service.getSnapshot(); same(expected, snapshot); return snapshot; },
        createSuggestion: (...args: Parameters<SuggestionService['createSuggestion']>) => {
          same(expected, service.getSnapshot());
          if (args[0].expiresAt <= liveClock()) throw new SuggestionError('INVALID_INPUT', '建议在保存前已到期，请重新检查。');
          const previous = expected, saved = writes.createSuggestion(...args);
          created.push(saved); afterWrite(previous); return saved;
        },
        updateSuggestionStatus: (...args: Parameters<SuggestionService['updateSuggestionStatus']>) => {
          same(expected, service.getSnapshot()); liveClock(); const previous = expected, saved = writes.updateSuggestionStatus(...args);
          if (saved.status === 'expired') invalidated.add(saved.id); afterWrite(previous); return saved;
        },
      });
      if (scope.taskRisk) {
        const outcome = generateTaskRiskSuggestions(context.taskRisk, guarded, detectionAt);
        for (const entry of outcome.suppressed) {
          if (entry.reason === 'duplicate') { duplicate++; continue; }
          cooldown++;
          const gate = checkTopicCooldown(service.getSnapshot(),
            { type: 'task_risk', topicKey: 'task-risk:' + encodeURIComponent(entry.taskId), episodeKey: entry.dedupeKey }, detectionAt);
          if (!gate.allowed && gate.retryAt) {
            const dueAt = context.taskRisk?.tasks.find(task => task.id === entry.taskId)?.dueAt;
            if (dueAt && Date.parse(gate.retryAt) < Date.parse(dueAt)) retry.push(gate.retryAt);
            else pastDeadline++;
          }
        }
        if (outcome.status !== 'completed') throw new CheckFailure(outcome.error?.code ?? 'TASK_CONTEXT_INVALID', outcome.error?.message ?? '任务风险检查未完成，请重新检查。');
      }
      if (scope.dailyPlanning) {
        const outcome = generateDailyPlanningSuggestion(context.dailyPlanning, guarded, detectionAt);
        if (['error', 'invalid_input', 'insufficient_context', 'disabled'].includes(outcome.status)) {
          throw new CheckFailure(outcome.error?.code ?? 'DAILY_CONTEXT_INVALID', outcome.error?.message ?? '每日规划邀请检查未完成，请重新检查。');
        }
        if (outcome.detection?.status === 'suppressed') {
          if (outcome.detection.reason === 'duplicate') duplicate++;
          if (outcome.detection.reason === 'cooldown') cooldown++;
          if (outcome.detection.retryAt) retry.push(outcome.detection.retryAt);
        }
        if (outcome.detection?.status === 'suppressed' && outcome.detection.reason === 'clock_rollback') {
          throw new CheckFailure('CLOCK_ROLLBACK', '每日邀请检查检测到时钟回拨，请重新检查。');
        }
      }
      same(expected, service.getSnapshot());
      return result('completed', created.length ? `已生成 ${created.length} 条新建议。` : '暂无新的建议');
    } catch (error) {
      const message = error instanceof Error ? error.message : '建议检查失败，请重试。';
      return result('error', `${created.length ? `已保存 ${created.length} 条新建议；` : ''}本次检查未完成：${message}`, error instanceof SuggestionError || error instanceof CheckFailure ? error.code : 'CHECK_FAILED');
    } finally { running = false; }
  } });
}

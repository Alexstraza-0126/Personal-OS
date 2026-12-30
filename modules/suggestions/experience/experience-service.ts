import { canDeferInvitation } from '../snooze-window';
import { SuggestionError } from '../types';
import type { Suggestion, SuggestionService, SuggestionSnapshot, SuggestionUserWriteOptions } from '../types';
import { checkScenarioPolicy, checkTopicCooldown } from '../suggestion-policy';
import { validateSuggestionId, validateSuggestionTimestamp, validateSuggestionWriteOptions } from '../suggestion-validation';
import { detectTaskRisks } from '../task-risk/task-risk-detector';
import { getDailyPlanningDay, validateDailyPlanningContext } from '../daily-planning/daily-planning-validation';
import type { ProactiveFactReader, ProactivePlanningDraft } from './experience-types';

function version(snapshot: SuggestionSnapshot) { return { generation: snapshot.generation, revision: snapshot.revision }; }
function key(item: Suggestion) { return { type: item.type, topicKey: item.topicKey, episodeKey: item.episodeKey }; }
/** User commands manage Suggestion metadata or prepare editable input; never invoke Planner. */
export function createProactiveExperience(service: SuggestionService, readFacts: ProactiveFactReader,
  hasPendingProposal: () => boolean, now: () => string = () => new Date().toISOString()) {
  function current(options: SuggestionUserWriteOptions): SuggestionSnapshot {
    const checked = validateSuggestionWriteOptions(options, true), snapshot = service.getSnapshot();
    if (snapshot.generation !== checked.expectedVersion.generation || snapshot.revision !== checked.expectedVersion.revision) {
      throw new SuggestionError('VERSION_CONFLICT', '建议或授权已变化，请重新载入后核对。');
    }
    return snapshot;
  }
  function eligible(snapshot: SuggestionSnapshot, id: string, clock: string, resume = false): Suggestion {
    validateSuggestionId(id);
    const item = snapshot.suggestions.find(record => record.id === id);
    if (!item) throw new SuggestionError('NOT_FOUND', '建议已不存在，请重新载入。');
    if (!checkScenarioPolicy(snapshot.policy, key(item)).allowed) throw new SuggestionError('POLICY_DISABLED', '请先开启主动辅助及对应场景；尚未读取业务数据。');
    if (snapshot.lastMutationAt !== null && clock < snapshot.lastMutationAt) throw new SuggestionError('CLOCK_ROLLBACK', '请核对系统时间后重新载入。');
    if (item.expiresAt <= clock || (resume ? item.status !== 'accepted' : !['new', 'snoozed'].includes(item.status))) throw new SuggestionError('INVALID_TRANSITION', '此建议当前不可开始处理，请重新载入。');
    return item;
  }
  function draft(item: Suggestion, snapshot: SuggestionSnapshot, clock: string): ProactivePlanningDraft {
    if (item.type === 'goal_review') throw new SuggestionError('INVALID_INPUT', '目标复盘暂未提供规划交接，请手动核对。');
    if (item.type === 'task_risk' && (!item.taskId || !item.taskRiskBasis)) throw new SuggestionError('INVALID_INPUT', '旧建议缺少可靠任务依据，不能直接进入规划。');
    if (item.type === 'daily_planning' && (!item.localDate || !item.dailyPlanningBasis)) throw new SuggestionError('INVALID_INPUT', '旧邀请缺少日期依据，请手动核对。');
    const facts = readFacts(item, clock);
    if (item.type === 'task_risk') {
      const detection = detectTaskRisks(facts.tasks, { policy: snapshot.policy, now: clock });
      if (detection.status !== 'ready') throw new SuggestionError('INVALID_INPUT', '任务信息尚未可靠核对，请重新载入或手动规划。');
      const candidate = detection.suggestions.find(value => value.taskId === item.taskId && value.deadline === item.deadline);
      if (!candidate) throw new SuggestionError('INVALID_TRANSITION', '任务已完成、已安排或截止已变化；此建议已不适用。');
      const task = facts.tasks!.tasks.find(value => value.id === item.taskId)!;
      return Object.freeze({ taskId: task.id, prompt: `帮我安排这项任务：${task.title}。截止时间：${new Date(item.deadline!).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}。请先核对日程；缺少日期、时段或时长时请向我确认。` });
    }
    const day = getDailyPlanningDay(clock);
    if (day.localDate !== item.localDate) throw new SuggestionError('INVALID_TRANSITION', '邀请日期已结束，请重新载入。');
    const { basis } = validateDailyPlanningContext(facts, day);
    if (!Number(basis.unfinishedTaskCount) && !Number(basis.todayEventCount)) throw new SuggestionError('INVALID_TRANSITION', '当前已没有这条邀请的事实依据，请重新载入。');
    return Object.freeze({ taskId: null, prompt: '帮我规划今天的一项安排。请先核对已有日程和待办，让我确认目标、时段与时长，再生成待确认方案。' });
  }
  return Object.freeze({
    getSnapshot: () => service.getSnapshot(),
    updatePolicy: (input: Parameters<SuggestionService['updatePolicy']>[0], options: SuggestionUserWriteOptions) => {
      // Goal Review is not an authorized UI scene in this phase.
      if (input.scenarios && Object.hasOwn(input.scenarios, 'goal_review')) throw new SuggestionError('INVALID_INPUT', '目标复盘暂不可授权。');
      if (Object.hasOwn(input, 'cooldownMinutes')) throw new SuggestionError('INVALID_INPUT', '此入口不修改冷却规则。');
      service.updatePolicy(input, options); return service.getSnapshot();
    },
    ignore: (id: string, options: SuggestionUserWriteOptions) => { service.updateSuggestionStatus(id, { status: 'dismissed' }, options); return service.getSnapshot(); },
    snooze: (id: string, until: string, options: SuggestionUserWriteOptions) => {
      const snapshot = current(options);
      const item = snapshot.suggestions.find(record => record.id === id);
      if (item && !canDeferInvitation(item, snapshot.policy, validateSuggestionTimestamp(now())))
        throw new SuggestionError('COOLDOWN_ACTIVE', '邀请到期前没有可用的恢复时间，请直接处理或忽略。');
      service.updateSuggestionStatus(id, { status: 'snoozed', snoozedUntil: until }, options); return service.getSnapshot();
    },
    refresh: (options: SuggestionUserWriteOptions) => {
      let snapshot = current(options); const clock = validateSuggestionTimestamp(now());
      service.expireSuggestions({ expectedVersion: version(snapshot) }); snapshot = service.getSnapshot();
      for (const record of snapshot.suggestions.filter(item => item.status === 'snoozed')) {
        if (!checkScenarioPolicy(snapshot.policy, key(record)).allowed || record.expiresAt <= clock || !record.snoozedUntil || record.snoozedUntil > clock
          || !checkTopicCooldown(snapshot, key(record), clock).allowed) continue;
        try { draft(record, snapshot, clock); } // Revalidate before returning a deferred suggestion to the visible list.
        catch (error) {
          if (!(error instanceof SuggestionError) || error.code !== 'INVALID_TRANSITION') throw error;
          service.updateSuggestionStatus(record.id, { status: 'expired' }, { expectedVersion: version(snapshot) });
          snapshot = service.getSnapshot(); continue;
        }
        service.updateSuggestionStatus(record.id, { status: 'new' }, { expectedVersion: version(snapshot) }); snapshot = service.getSnapshot();
      }
      return snapshot;
    },
    resumePlanning: (id: string, options: SuggestionUserWriteOptions) => {
      const snapshot = current(options), clock = validateSuggestionTimestamp(now());
      const item = eligible(snapshot, id, clock, true);
      if (hasPendingProposal()) throw new SuggestionError('INVALID_TRANSITION', '请先处理已有方案。');
      const prepared = draft(item, snapshot, clock);
      eligible(current(options), id, validateSuggestionTimestamp(now()), true);
      if (hasPendingProposal()) throw new SuggestionError('INVALID_TRANSITION', '已有待确认方案，请先核对。');
      return Object.freeze({ snapshot, draft: prepared });
    },
    preparePlanning: (id: string, options: SuggestionUserWriteOptions) => {
      let snapshot = current(options); const clock = validateSuggestionTimestamp(now()), item = eligible(snapshot, id, clock);
      if (hasPendingProposal()) throw new SuggestionError('INVALID_TRANSITION', '请先确认或取消已有方案，再开始处理建议。');
      if (item.status === 'snoozed') {
        if (!item.snoozedUntil || item.snoozedUntil > clock || !checkTopicCooldown(snapshot, key(item), clock).allowed) throw new SuggestionError('COOLDOWN_ACTIVE', '稍后时间或冷却尚未结束，请先等待并重新载入。');
        throw new SuggestionError('INVALID_TRANSITION', '请先重新载入，核对恢复后的建议。');
      }
      let prepared: ProactivePlanningDraft;
      try { prepared = draft(item, snapshot, clock); }
      catch (error) {
        if (error instanceof SuggestionError && error.code === 'INVALID_TRANSITION') service.updateSuggestionStatus(item.id, { status: 'expired' }, options);
        throw error;
      }
      service.updateSuggestionStatus(item.id, { status: 'accepted' }, options); snapshot = service.getSnapshot();
      return Object.freeze({ snapshot, draft: prepared });
    },
  });
}

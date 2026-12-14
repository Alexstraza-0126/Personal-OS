import type { Suggestion, SuggestionSnapshot, SuggestionStatus, SuggestionType } from '../types';
export const suggestionTypeLabels: Record<SuggestionType, string> = { task_risk: '任务截止提醒', daily_planning: '每日规划邀请', goal_review: '目标复盘' };
export const suggestionStatusLabels: Record<SuggestionStatus, string> = { new: '待处理', dismissed: '已忽略', snoozed: '稍后处理', accepted: '已开始处理', expired: '已失效' };
export function displaySuggestionStatus(item: Suggestion, now: string): SuggestionStatus { return item.expiresAt <= now ? 'expired' : item.status; }
export function selectSuggestions(snapshot: SuggestionSnapshot, history: boolean, now: string, paused = false): readonly Suggestion[] {
  return snapshot.suggestions.filter(item => {
    const active = !paused && snapshot.policy.enabled && snapshot.policy.scenarios[item.type] && displaySuggestionStatus(item, now) === 'new'
      && (snapshot.lastMutationAt === null || now >= snapshot.lastMutationAt);
    return history ? !active : active;
  }).sort((a, b) => Number(b.type === 'task_risk') - Number(a.type === 'task_risk') || a.expiresAt.localeCompare(b.expiresAt) || a.id.localeCompare(b.id));
}
export function proactiveTime(value: string): string { return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }); }

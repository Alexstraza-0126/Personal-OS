import { validDate, validTime } from '../calendar/domain.mjs';
import type { PlanAction } from '../../lib/personal-os-model';
import { shanghaiClock } from '../../lib/ai-schedule';
import { parseQuickEvent } from '../../lib/quick-parse';

/** A single explicit date in the current message, never a date inferred from old chat. */
export function requestedPlanningDate(input: string, requestedAt: Date): string | undefined {
  // Multiple date references and descriptions of an old plan are not replacement instructions.
  if (/原日期|原定|原来|之前|上次|历史/.test(input)) return undefined;
  const mentions = input.normalize('NFKC').match(/\d{4}[年/-]\d{1,2}[月/-]\d{1,2}[日号]?|\d{1,2}月\d{1,2}[日号]?|大后天|后天|明天|明晚|今天|今晚|(?:(?:下下|下|这|本)周|周|星期|礼拜)[一二三四五六日天]|(?:下个|这个|本|下)?周末/g);
  if (mentions?.length !== 1) return undefined;
  const parsed = parseQuickEvent(input, shanghaiClock(requestedAt).date);
  return parsed?.error ? undefined : parsed?.date;
}

/** Provider replies do not pass through CandidatePlan. Validate before staging any Proposal. */
export function assertCurrentPlanningResponse(actions: readonly PlanAction[], input: string, requestedAt: Date, now: Date): void {
  if (!Number.isFinite(now.getTime()) || !Number.isFinite(requestedAt.getTime())) throw new Error('当前时间无效，请检查系统时间后重新规划');
  for (const action of actions) {
    if (action.type !== 'upsert' || !validDate(action.date) || !validTime(action.startTime)) continue;
    const start = Date.parse(`${action.date}T${action.startTime}:00+08:00`);
    if (start <= now.getTime()) throw new Error('AI 返回了已经过去的时间，本次未生成草案，请重新规划');
  }
  // Only a single new ordinary arrangement can be bound to one unambiguous requested day.
  // Holidays, multi-day travel and edits keep their existing explicit confirmation flow.
  const action = actions.length === 1 ? actions[0] : undefined;
  if (!action || action.type !== 'upsert' || action.id || action.kind === 'travel' || !validDate(action.date)) return;
  const date = requestedPlanningDate(input, requestedAt);
  if (date && action.date !== date) throw new Error(`AI 返回的日期 ${action.date} 与本次要求的 ${date} 不一致，本次未生成草案，请重新规划`);
}

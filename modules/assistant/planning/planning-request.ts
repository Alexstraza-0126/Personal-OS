import { shiftDate, validDate, validTime } from '../../calendar/domain.mjs';
import { AGENT_TIME_ZONE } from './context-types';
import type { DateRange } from './context-types';
import { freezeContext, readRange, readTimestamp } from './context-validation';
import { getContextPolicy } from './context-policy';
import { readAgentInput, routeAgentIntent } from './intent-router';
import { PlanningRequestError } from './request-types';
import type { PlanningConstraints, PlanningRequest, PlanningRequestOptions, PlanningTimeframe, RequestClarification } from './request-types';

function timeframeFromText(text: string, today: string, issues: RequestClarification[]): DateRange | null {
  const dates = [...text.matchAll(/(?:^|[^\d])(\d{4}-\d{2}-\d{2})(?!\d)/g)].map((match) => match[1]);
  const relative = [...text.matchAll(/今天|明天|后天/g)].map((match) => match[0]);
  if (/(昨天|前天|大后天|今晚|周末|(?:本|这|下)周|周[一二三四五六日天]|星期|下(?:个)?月|未来|每天|每日|每周|每月|[\d一二两三四五六七八九十]+\s*天|\d{1,2}月\d{1,2}[日号])/.test(text)) {
    issues.push({ field: 'timeframe', reason: 'unsupported', message: '请提供明确日期，或使用今天、明天、后天。' });
    return null;
  }
  if (dates.length && relative.length || new Set(relative).size > 1 || dates.length > 2) {
    issues.push({ field: 'timeframe', reason: 'ambiguous', message: '发现多个日期目标，请确认一个连续日期范围。' });
    return null;
  }
  if (dates.length) {
    if (dates.some((date) => !validDate(date))) {
      issues.push({ field: 'timeframe', reason: 'invalid', message: '日期无效，请核对年月日。' });
      return null;
    }
    if (dates.length === 2 && !/\d{4}-\d{2}-\d{2}\s*(?:到|至|[-~～—])\s*\d{4}-\d{2}-\d{2}/.test(text)) {
      issues.push({ field: 'timeframe', reason: 'ambiguous', message: '两个日期是否表示起止范围？请明确说明。' });
      return null;
    }
    return { startDate: dates[0], endDate: dates[1] ?? dates[0] };
  }
  if (relative.length) {
    const date = shiftDate(today, { 今天: 0, 明天: 1, 后天: 2 }[relative[0]] ?? 0);
    return { startDate: date, endDate: date };
  }
  // Do not silently interpret other unsupported date forms as "today".
  if (/\d{1,4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}月|日期/.test(text)) {
    issues.push({ field: 'timeframe', reason: 'unsupported', message: '请用 YYYY-MM-DD 表示日期。' });
    return null;
  }
  return { startDate: today, endDate: today };
}

const CN_DURATION_DIGITS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

function parseChineseDurationInteger(raw: string): number | null {
  if (raw.length === 1 && Object.hasOwn(CN_DURATION_DIGITS, raw)) return CN_DURATION_DIGITS[raw];
  const tens = raw.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/);
  if (tens) {
    return (tens[1] ? CN_DURATION_DIGITS[tens[1]] : 1) * 10 + (tens[2] ? CN_DURATION_DIGITS[tens[2]] : 0);
  }
  return null;
}

function parseDurationNumber(raw: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  return parseChineseDurationInteger(raw);
}

const DURATION_TOKEN_PATTERN =
  /(?<![\d零一二两三四五六七八九十百千万.])(?:(\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万]+)\s*个?半\s*小时|(\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万]+)\s*个?\s*小时(半(?!\s*小时))?|(\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万]+)\s*分钟|([零一二两三四五六七八九十百千万]+点[零一二三四五六七八九]+)\s*个?\s*(?:小时|分钟))|(?<![\d零一二两三四五六七八九十百千万个大小半.])半\s*个?\s*小时/g;

function durationFromText(text: string, issues: RequestClarification[]): number | null {
  if (/[-−]\s*\d+(?:\.\d+)?\s*(?:个半|个)?\s*(?:分钟|小时)/.test(text)) {
    issues.push({ field: 'durationMinutes', reason: 'invalid', message: '目标时长不能为负数。' });
    return null;
  }
  const values: number[] = [];
  for (const match of text.matchAll(DURATION_TOKEN_PATTERN)) {
    if (match[5]) {
      issues.push({ field: 'durationMinutes', reason: 'unsupported', message: '请用明确数字或常见中文表示时长，例如“1.5小时”或“一个半小时”。' });
      return null;
    }
    if (match[1] !== undefined) {
      const hours = parseDurationNumber(match[1]);
      if (hours === null) {
        issues.push({ field: 'durationMinutes', reason: 'unsupported', message: '请用明确数字或常见中文表示时长，例如“1.5小时”或“一个半小时”。' });
        return null;
      }
      if (!Number.isInteger(hours) || hours < 1) {
        issues.push({ field: 'durationMinutes', reason: 'invalid', message: '目标时长须为 1–1440 个整数分钟。' });
        return null;
      }
      values.push(hours * 60 + 30);
    } else if (match[2] !== undefined) {
      const hours = parseDurationNumber(match[2]);
      if (hours === null) {
        issues.push({ field: 'durationMinutes', reason: 'unsupported', message: '请用明确数字或常见中文表示时长，例如“1.5小时”或“一个半小时”。' });
        return null;
      }
      if (match[3]) {
        if (!Number.isInteger(hours) || hours < 1) {
          issues.push({ field: 'durationMinutes', reason: 'invalid', message: '目标时长须为 1–1440 个整数分钟。' });
          return null;
        }
        values.push(hours * 60 + 30);
      } else {
        values.push(hours * 60);
      }
    } else if (match[4] !== undefined) {
      const minutes = parseDurationNumber(match[4]);
      if (minutes === null) {
        issues.push({ field: 'durationMinutes', reason: 'unsupported', message: '请用明确数字或常见中文表示时长，例如“45分钟”或“一小时”。' });
        return null;
      }
      values.push(minutes);
    } else {
      values.push(30);
    }
  }
  if (new Set(values).size > 1) {
    issues.push({ field: 'durationMinutes', reason: 'ambiguous', message: '发现多个时长，请明确本次目标时长。' });
    return null;
  }
  const duration = values[0] ?? null;
  if (duration !== null && (!Number.isInteger(duration) || duration < 1 || duration > 1440)) {
    issues.push({ field: 'durationMinutes', reason: 'invalid', message: '目标时长须为 1–1440 个整数分钟。' });
    return null;
  }
  return duration;
}

function windowFromText(text: string, issues: RequestClarification[]): PlanningConstraints['dailyWindow'] {
  const times = [...text.matchAll(/\d{1,2}:\d{2}/g)].map((match) => match[0].padStart(5, '0'));
  if (!times.length) return null;
  if (times.length !== 2 || !/\d{1,2}:\d{2}\s*(?:到|至|[-~～—])\s*\d{1,2}:\d{2}/.test(text)) {
    issues.push({ field: 'dailyWindow', reason: 'ambiguous', message: '请明确可用时段的开始和结束时间。' });
    return null;
  }
  if (!validTime(times[0]) || !validTime(times[1]) || times[1] !== '00:00' && times[1] <= times[0]) {
    issues.push({ field: 'dailyWindow', reason: 'invalid', message: '请提供同日有效时段，或明确结束于次日零点。' });
    return null;
  }
  return { startTime: times[0], endTime: times[1] };
}

/** Standardizes an input goal and read requirements; never produces scheduled actions. */
export function createPlanningRequest(input: string, options: PlanningRequestOptions): PlanningRequest {
  const userGoal = readAgentInput(input);
  const route = routeAgentIntent(userGoal);
  if (!options || typeof options !== 'object') throw new PlanningRequestError('INVALID_INPUT', '需要应用提供当前时间');
  const now = readTimestamp(options.now);
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const text = userGoal.normalize('NFKC');
  const clarifications: RequestClarification[] = [];
  let timeframe: PlanningTimeframe | null = null;
  const active = route.intent === 'schedule_planning' || route.intent === 'task_organization';
  if (active && (route.intent === 'schedule_planning' || options.timeframe || /今天|明天|后天|周|星期|\d{4}-\d{2}-\d{2}|月|日期|未来/.test(text))) {
    const dateIssues: RequestClarification[] = [];
    const parsed = timeframeFromText(text, today, dateIssues);
    const selected = options.timeframe ?? parsed;
    if (options.timeframe) readRange(options.timeframe);
    if (!options.timeframe) clarifications.push(...dateIssues);
    if (selected) {
      try {
        readRange(selected);
        if (selected.startDate < today) clarifications.push({ field: 'timeframe', reason: 'invalid', message: '规划日期不能早于今天，请重新确认范围。' });
        else timeframe = { startDate: selected.startDate, endDate: selected.endDate, timeZone: AGENT_TIME_ZONE,
          source: options.timeframe ? 'explicit' : /今天|明天|后天|\d{4}-\d{2}-\d{2}/.test(text) ? 'user_text' : 'default_today' };
      } catch {
        clarifications.push({ field: 'timeframe', reason: 'out_of_range', message: '请确认连续 1–7 天的有效范围。' });
      }
    }
  }
  const explicit = options.constraints;
  if (explicit?.durationMinutes !== undefined && (!Number.isInteger(explicit.durationMinutes) || explicit.durationMinutes < 1 || explicit.durationMinutes > 1440)) {
    throw new PlanningRequestError('INVALID_INPUT', '显式时长必须为 1–1440 个整数分钟');
  }
  if (explicit?.dailyWindow && (!validTime(explicit.dailyWindow.startTime) || !validTime(explicit.dailyWindow.endTime)
    || explicit.dailyWindow.endTime !== '00:00' && explicit.dailyWindow.endTime <= explicit.dailyWindow.startTime)) {
    throw new PlanningRequestError('INVALID_INPUT', '显式可用时段无效');
  }
  const taskIds = explicit?.selectedTaskIds ?? [];
  if (!Array.isArray(taskIds) || taskIds.length > 30 || taskIds.some((id) => typeof id !== 'string' || !id.trim()) || new Set(taskIds).size !== taskIds.length) {
    throw new PlanningRequestError('INVALID_INPUT', '所选任务必须为最多 30 个不重复的有效 ID');
  }
  // Explicit, user-confirmed options resolve prose ambiguity, including follow-up clarifications.
  const durationMinutes = active ? explicit?.durationMinutes ?? durationFromText(text, clarifications) : null;
  const dailyWindow = active ? explicit?.dailyWindow ?? windowFromText(text, clarifications) : null;
  if (route.intent === 'unknown') clarifications.push({ field: 'intent', reason: 'unknown_intent', message: '请明确是安排日程、整理待办，还是普通聊天。' });
  if (route.intent === 'schedule_planning') {
    if (durationMinutes === null && !clarifications.some((item) => item.field === 'durationMinutes')) clarifications.push({ field: 'durationMinutes', reason: 'missing', message: '本次安排需要多长时间？' });
    if (dailyWindow === null && !clarifications.some((item) => item.field === 'dailyWindow')) clarifications.push({ field: 'dailyWindow', reason: 'missing', message: '希望在哪个明确时段安排？' });
  }
  return freezeContext({ intent: route.intent, userGoal, timeframe,
    constraints: { durationMinutes, dailyWindow: dailyWindow ? { startTime: dailyWindow.startTime, endTime: dailyWindow.endTime } : null, selectedTaskIds: active ? [...taskIds] : [] },
    requiredContext: [...getContextPolicy(route.intent).requiredContext], clarifications, needsClarification: clarifications.length > 0 });
}

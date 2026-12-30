import {
  shiftDate,
  validTime,
  validDate,
} from '../../../calendar/domain.mjs';
import {
  parseQuickEvent,
  parseQuickDuration,
  DEFAULT_EVENT_DURATION_MINUTES,
} from '../../../../lib/quick-parse';
import type { PlanningMemoryBasis } from '../memory/types';
import type { DateRange } from '../context-types';
import type { PlanAction } from '../../../../lib/personal-os-model';
import type { PlanningRequestOptions } from '../request-types';
import type { TaskDraft } from '../../../tasks/domain.mjs';

/** Session-local requirements and draft references. Never stores confirmation authority or business snapshots. */
export type FocusPreference = Readonly<{ minutes: number; basis: PlanningMemoryBasis }>;
export type PlanningDialogue = {
  goal: string;
  selectedTaskIds: string[];
  durationMinutes: number | null;
  effectiveDurationMinutes: number | null;
  timeframe: DateRange | null;
  dailyWindow: { startTime: string; endTime: string } | null;
  dueAt: string | null;
  preferNow: boolean;
  issues: Partial<Record<'duration' | 'date' | 'window' | 'deadline' | 'draft', string>>;
  newTask: Required<TaskDraft> | null;
  pendingQuestion: { kind: 'target' | 'course' | 'constraint'; message: string; options?: { id: string; label: string }[] } | null;
  draft: { status: 'candidate' | 'pending' | 'invalid'; proposalId?: string; startAt: string; endAt: string; durationMinutes: number } | null;
  recovery: 'adjust_constraints' | 'refresh_facts' | 'regenerate' | null;
  afterCourse: { id: string | null; title: string | null } | null;
  offeredFocus?: FocusPreference;
  /** A confirmed preference remains conditional on current task facts and settings. */
  selectedFocus?: FocusPreference;
  notBefore: string | null;
  excludedSlots: { startAt: string; endAt: string }[];
};
const dateToken =
  '(?:(?:下下|下|本|这)?周[一二三四五六日天]|(?:下下|下|本|这)?星期[一二三四五六日天]|今天|明天|大后天|后天|今晚|明晚|昨天|前天|\\d{4}-\\d{2}-\\d{2})';
const deadlineClock = "(?:\\s*(?:上午|下午|晚上|早上|中午|傍晚|凌晨)?\\s*(?:[零一二两三四五六七八九十\\d]{1,3}[:点时](?:[零一二两三四五六七八九十\\d]{1,3}|半)?分?)?)?";
const deadlinePattern = new RegExp(
  String.raw`(${dateToken})${deadlineClock}\s*(?:交|截止|到期|前完成|之前)`,
);
const deadlinePrefix = new RegExp(
  String.raw`截止(?:日期|时间)?(?:改成|改为|改到|调整到)?[是为：:\s]*(${dateToken})${deadlineClock}`,
);

/** Shared deadline extraction. The remainder alone may supply an execution date. */
export function readTaskDeadline(input: string, now: string) {
  const today = new Date(Date.parse(now) + 8 * 3600000).toISOString().slice(0, 10);
  const match = input.match(deadlinePattern) ?? input.match(deadlinePrefix);
  if (!match) return { text: input, dueAt: null, matched: false, error: '' };
  const text = input.replace(match[0], '');
  const parsed = parseQuickEvent(match[0], today);
  const another = text.match(deadlinePattern) ?? text.match(deadlinePrefix);
  if (another || parsed?.error || !parsed?.matched.date || !parsed.date)
    return { text, dueAt: null, matched: true, error: '截止日期没有识别清楚，请确认一个具体日期。' };
  const explicitClock = parsed.matched.time && /[点时:：]/.test(parsed.matched.time);
  return { text, matched: true, error: '', dueAt: new Date(`${parsed.date}T${explicitClock && parsed.startTime ? `${parsed.startTime}:00` : '23:59:59'}+08:00`).toISOString() };
}

export function isPlanningFollowup(input: string) {
  const text = input.trim().replace(/(?:麻烦|请|帮我|帮忙|能不能|能否)/g, '');
  if (/^(?:重试|再试一次|继续(?:排期)?|重新生成(?:草案)?)[。！!\s]*$/.test(text)) return true;
  if (/^(?:再|多|少|增加|减少|延长|缩短|加|减).*(?:半小时|小时|分钟)/.test(text)) return true;
  if (/^(?:(?:还是|这个方案|这个时间|时间|感觉|有点|太|再|稍微|能不能|往后|往前|换|重新|不合适|，|,|。|吧|了)|早|晚|一点|一个|找|方案|安排|不行|推迟|提前)+[。！!\s]*$/.test(text)
      && /早|晚|重新|换|推迟|提前/.test(text)) return true;
  if (/^(?:把它|把这个|放|安排|改|挪|移|就|那|到|在|成|为|那门|这门|课|之后|后|吧|。|\s)+$/.test(text) && /课后|课之后/.test(text)) return true;
  if (/^(?:放到|安排到|改到|挪到|放在).{1,40}(?:课后|课之后)[。！!\s]*$/.test(text)) return true;
  if (text.length > 120 || /^(?:什么是|解释|讲解|谢谢|你好)/.test(text))
    return false;
  const rest = text
    .replace(new RegExp(dateToken, 'g'), '')
    .replace(
      /(?:改成|改为|改到|调整到|挪到|定在|放到|换成|或者|或|我想|这次|还是|希望|那就|就|现在|立即|马上|开始|安排|优先|从|做|需要|预计|大约|给我|先按|可以|吧|呢|好|点|分|钟|个|半|小时|分钟|上午|下午|晚上|早上|中午|傍晚|凌晨|周末|截止|日期|时间|交|到期|之前|前完成|一|二|两|三|四|五|六|七|八|九|十|零|\d|[\s，,。！!：:至到\-–—~～])/g,
      '',
    );
  return (
    !rest &&
    /现在|立即|马上|今天|明天|后天|昨天|前天|周|星期|分钟|小时|\d[:点时]|\d{4}-\d{2}-\d{2}|上午|下午|晚上/.test(
      text,
    )
  );
}

export function updatePlanningDialogue(
  input: string,
  previous: PlanningDialogue | null,
  selectedTaskIds: readonly string[],
  now: string,
  followup: boolean,
  purpose: 'plan' | 'inspect' = 'plan',
): PlanningDialogue {
  const today = new Date(Date.parse(now) + 8 * 3600000)
    .toISOString()
    .slice(0, 10);
  const next: PlanningDialogue =
    previous && followup
      ? {
          ...previous,
          selectedTaskIds: [...previous.selectedTaskIds],
          issues: { ...previous.issues },
          draft: previous.draft ? { ...previous.draft, status: 'invalid' } : null,
          excludedSlots: [...previous.excludedSlots],
        }
      : {
          goal: input,
          selectedTaskIds: [...selectedTaskIds],
          durationMinutes: null,
          effectiveDurationMinutes: null,
          timeframe: null,
          dailyWindow: null,
          dueAt: null,
          preferNow: false,
          issues: {},
          newTask: null,
          pendingQuestion: null,
          draft: null,
          recovery: null,
          afterCourse: null,
          notBefore: null,
          excludedSlots: [],
        };
  delete next.issues.draft;
  // The task-board prompt includes quoted source/note metadata, which is not a new time instruction.
  let text = input.startsWith('请结合我后续的课程和个人日程')
    ? input.split(/来源[:：]/)[0]
    : input;
  const deadline = readTaskDeadline(text, now);
  if (deadline.matched) {
    if (deadline.error) next.issues.deadline = deadline.error;
    else { next.dueAt = deadline.dueAt; delete next.issues.deadline; }
    text = deadline.text;
  }
  try {
    const duration = parseQuickDuration(text);
    if (duration !== undefined) {
      const delta = text.match(/(?:再加|再多|增加|延长|多加|加上|再减|减少|缩短|少用|多用|加|减)\s*(?:[零一二两三四五六七八九十\d.]+个?)?半?(?:小时|分钟)/)?.[0];
      const relative = !!delta;
      // A delta alone cannot turn a conditional memory choice into an independent manual constraint.
      if (relative && previous?.selectedFocus && previous.durationMinutes === null)
        throw new Error('原时长来自专注偏好，请直接说明调整后的总时长。');
      const base = previous?.durationMinutes ?? previous?.effectiveDurationMinutes ?? previous?.draft?.durationMinutes;
      const value = relative
        ? base == null ? null : base + (/减|缩短|少用/.test(delta ?? '') ? -duration : duration)
        : duration;
      if (value === null || value < 1 || value > 1440)
        throw new Error(value === null ? '还不知道原来需要多久，这次总共安排多长时间？' : '总时长需要在 1–1440 分钟之间，请确认本次总时长。');
      next.durationMinutes = value;
      delete next.issues.duration;
    }
  } catch (error) {
    next.issues.duration = (error as Error).message;
  }
  // The quick form also recognizes M-D dates: do not let "09:00-12:00" become "00-12".
  // Numeric clocks are parsed separately below; preserve only actual date and period text here.
  const parsed = parseQuickEvent(text.replace(/\d{1,2}:\d{2}/g, '').replace(/(?:晚|早)(?:一点|点)/g, ''), today);
  const nowPreference = /(?:就)?现在|立即|马上/.test(text);
  const range = text.match(
    /(\d{4}-\d{2}-\d{2})\s*(?:到|至|[-~～—])\s*(\d{4}-\d{2}-\d{2})/,
  );
  const dates = [...text.matchAll(new RegExp(dateToken, 'g'))].map(
    (match) => match[0],
  );
  if (nowPreference) {
    next.preferNow = true;
    next.timeframe = null;
    next.dailyWindow = { startTime: '00:00', endTime: '00:00' };
    delete next.issues.date;
    delete next.issues.window;
  } else if (range) {
    if (
      !validDate(range[1]) ||
      !validDate(range[2]) ||
      (purpose === 'plan' && range[1] < today) ||
      range[2] < range[1] ||
      range[2] > shiftDate(range[1], 6)
    )
      next.issues.date = purpose === 'plan' ? '请确认今天以后的连续日期范围，每次最多 7 天。' : '请确认连续日期范围，每次最多 7 天。';
    else {
      next.timeframe = { startDate: range[1], endDate: range[2] };
      next.preferNow = false;
      delete next.issues.date;
    }
  } else if (new Set(dates).size > 1)
    next.issues.date = '这次安排哪一天？请确认一个日期或明确的连续日期范围。';
  else if (purpose === 'inspect' && /昨天|前天/.test(text)) {
    const date = shiftDate(today, text.includes('昨天') ? -1 : -2);
    next.timeframe = { startDate: date, endDate: date };
    delete next.issues.date;
  } else if (/昨天|前天/.test(text))
    next.issues.date = '过去的时间不能安排，请选择今天或以后的日期。';
  else if (parsed?.error) next.issues.date = parsed.error;
  else if (parsed?.matched.date && parsed.date) {
    next.timeframe = { startDate: parsed.date, endDate: parsed.date };
    next.preferNow = false;
    delete next.issues.date;
  }
  // A new day supersedes the old candidate-relative position, not the other explicit requirements.
  if (next.timeframe && JSON.stringify(next.timeframe) !== JSON.stringify(previous?.timeframe)) {
    next.notBefore = null;
    next.excludedSlots = [];
    if (next.afterCourse) next.afterCourse = { ...next.afterCourse, id: null };
  }
  if (/课后|课之后/.test(text)) {
    const title = text.match(/(?:到|在)(.+?)课(?:后|之后)/)?.[1]?.replace(/^(?:那门|这门|那|这)$/, '') || null;
    next.afterCourse = { id: null, title };
  }
  if (/晚一点|晚点|推迟|往后/.test(text)) {
    if (previous?.draft) {
      next.notBefore = new Date(Date.parse(previous.draft.startAt) + 30 * 60000).toISOString();
    } else next.issues.window = '希望最早几点开始？还没有可供往后调整的草案时间。';
  }
  if (/早一点|早点|提前|往前/.test(text)) next.issues.window = '希望最早几点开始？当前候选已按原条件选择最早的空闲时间，可以明确新的起始时刻。';
  if (/重新找|换一个|换个|重新安排/.test(text) && previous?.draft) {
    next.excludedSlots.push({ startAt: previous.draft.startAt, endAt: previous.draft.endAt });
  }
  let nextDayStart = false;
  let previousPeriod = '';
  let dawnStart = false;
  const times = [...text.matchAll(/(凌晨|早上|上午|中午|下午|傍晚|晚上|今晚|明晚)?\s*(\d{1,2}):(\d{2})/g)].map(([, explicit, h, m], index) => {
    let hour = Number(h);
    const period = explicit ?? (hour > 0 && (hour < 12 || (hour === 12 && /凌晨|晚上|今晚|明晚/.test(previousPeriod))) ? previousPeriod : '');
    previousPeriod = period;
    if (period === '凌晨' && hour === 12) hour = 0;
    if (period === '中午' && hour >= 1 && hour <= 2) hour += 12;
    if (/下午|傍晚|晚上|今晚|明晚/.test(period) && hour >= 1 && hour <= 11) hour += 12;
    if (/晚上|今晚|明晚/.test(period) && (hour === 12 || hour === 0)) {
      if (index === 0) {
        nextDayStart = true;
        previousPeriod = '凌晨';
      }
      hour = 0;
    }
    if (index === 0) dawnStart = previousPeriod === '凌晨';
    const dawnBoundary = index === 1 && hour === 6 && m === '00';
    if ((period === '凌晨' && hour >= 6 && !dawnBoundary) || (/早上|上午/.test(period) && hour > 12)
        || (period === '中午' && (hour < 11 || hour > 14))
        || (period === '下午' && (hour < 12 || hour > 18))
        || (/傍晚|晚上|今晚|明晚/.test(period) && hour !== 0 && hour < 17)) return '';
    return `${String(hour).padStart(2, '0')}:${m}`;
  });
  if (times.length === 2) text = text.replace(/(?:凌晨|早上|上午|中午|下午|傍晚|晚上)(?=\s*\d{1,2}:)/g, '');
  if (nextDayStart && (!parsed?.matched.date || !next.timeframe || next.timeframe.startDate !== next.timeframe.endDate)) {
    next.issues.window = '晚间零点跨到次日，请明确希望开始的日期和凌晨时刻。';
    return next;
  }
  if (nextDayStart && next.timeframe && !times.includes('')) {
    const date = shiftDate(next.timeframe.startDate, 1);
    next.timeframe = { startDate: date, endDate: date };
  }
  if (times.includes('')) {
    next.issues.window = '时段和钟点不一致，请用 24 小时制确认起止时间。';
  } else if (times.length) {
    if (times.length === 1 && validTime(times[0])) {
      next.dailyWindow = { startTime: times[0], endTime: '00:00' };
      next.preferNow = false;
      delete next.issues.window;
      next.notBefore = null;
    } else if (
      times.length !== 2 ||
      !/\d{1,2}:\d{2}\s*(?:到|至|[-~～—–])\s*\d{1,2}:\d{2}/.test(text) ||
      !validTime(times[0]) ||
      !validTime(times[1]) ||
      ((times[1] !== '00:00' || dawnStart) && times[1] <= times[0])
    )
      next.issues.window =
        '希望在哪个时间段？请给出起止时间，例如“09:00–12:00”。';
    else {
      next.dailyWindow = { startTime: times[0], endTime: times[1] };
      next.preferNow = false;
      delete next.issues.window;
      next.notBefore = null;
    }
  } else {
    const period = text.match(/上午|早上|下午|晚上|中午|傍晚|凌晨/)?.[0]
      ?? (/今晚|明晚/.test(text) ? '晚上' : undefined);
    const periods: Record<string, [string, string]> = {
      上午: ['08:00', '12:00'],
      早上: ['06:00', '12:00'],
      下午: ['12:00', '18:00'],
      晚上: ['18:00', '00:00'],
      中午: ['11:00', '14:00'],
      傍晚: ['17:00', '20:00'],
      凌晨: ['00:00', '06:00'],
    };
    if (
      parsed?.matched.time &&
      /点|时|:/.test(parsed.matched.time) &&
      parsed.startTime
    ) {
      next.dailyWindow = { startTime: parsed.startTime, endTime: '00:00' };
      delete next.issues.window;
      next.notBefore = null;
    } else if (period) {
      const [startTime, endTime] = periods[period];
      next.dailyWindow = { startTime, endTime };
      next.preferNow = false;
      delete next.issues.window;
      next.notBefore = null;
    }
  }
  return next;
}

export function invalidatePlanningDraft(state: PlanningDialogue | null, recovery: PlanningDialogue['recovery'] = 'refresh_facts'): PlanningDialogue | null {
  return state ? { ...state, recovery, draft: state.draft ? { ...state.draft, status: 'invalid' } : null } : null;
}

/** Resolve only a choice offered by this request; IDs never come from free prose or the model. */
export function resolveDialogueChoice(input: string, state: PlanningDialogue): string | null {
  const choices = state.pendingQuestion?.options ?? [];
  const text = input.trim().replace(/[。！!]/g, '');
  const named = choices.filter(item => item.label === text || state.pendingQuestion?.kind === 'course' && item.label.startsWith(`${text} `));
  if (named.length === 1) return named[0].id;
  const index = text.match(/^(?:第)?([一二三四五六七八九十]|\d+)(?:个|项|门)?$/)?.[1];
  const number = index ? (/^\d+$/.test(index) ? Number(index) : '一二三四五六七八九十'.indexOf(index) + 1) : 0;
  return choices[number - 1]?.id ?? null;
}

export function dialogueRequestOptions(
  state: PlanningDialogue,
  now: string,
  task?: {
    remainingMinutes: number | null;
    estimatedMinutes: number | null;
    dueAt: string | null;
  },
): {
  options: PlanningRequestOptions;
  defaultDuration: boolean;
  deadline: string | null;
} {
  const today = new Date(Date.parse(now) + 8 * 3600000)
    .toISOString()
    .slice(0, 10);
  const dueDates = [state.dueAt, task?.dueAt].filter(
    (value): value is string => !!value,
  );
  const deadline =
    dueDates.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  const lastDay = deadline
    ? new Date(Date.parse(deadline) + 8 * 3600000).toISOString().slice(0, 10)
    : shiftDate(today, 6);
  const timeframe = state.timeframe ?? {
    startDate: today,
    endDate: lastDay < shiftDate(today, 6) ? lastDay : shiftDate(today, 6),
  };
  const recorded = task?.remainingMinutes ?? task?.estimatedMinutes ?? null;
  const durationMinutes =
    state.durationMinutes ??
    (recorded && recorded > 0 ? recorded : DEFAULT_EVENT_DURATION_MINUTES);
  return {
    options: {
      now,
      timeframe,
      constraints: {
        durationMinutes,
        dailyWindow: state.dailyWindow ?? {
          startTime: '00:00',
          endTime: '00:00',
        },
        selectedTaskIds: state.selectedTaskIds,
      },
    },
    defaultDuration: state.durationMinutes === null && recorded === null,
    deadline,
  };
}

/** Reflect explicit card edits in the same request, without changing its task or confirmation basis. */
export function reflectPlanningDraft(state: PlanningDialogue | null, actions: readonly PlanAction[]): PlanningDialogue | null {
  const action = actions[0];
  if (!state?.draft || actions.length !== 1 || action.type !== 'upsert') return state;
  const issues = { ...state.issues };
  const endDate = action.endDate || (action.endTime === '00:00' && validDate(action.date) ? shiftDate(action.date, 1) : action.date);
  const start = Date.parse(action.date + 'T' + action.startTime + ':00+08:00');
  const end = Date.parse(endDate + 'T' + action.endTime + ':00+08:00');
  const minutes = (end - start) / 60000;
  if (!validDate(action.date) || !validDate(endDate) || !validTime(action.startTime) || !validTime(action.endTime)
      || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    issues.draft = '卡片中的时间还不完整，可以补齐，或在对话中继续调整并重新生成。';
    return { ...state, issues, draft: { ...state.draft, status: 'invalid' } };
  }
  delete issues.draft;
  const priorLocal = new Date(Date.parse(state.draft.startAt) + 8 * 3600000).toISOString();
  const dateChanged = action.date !== priorLocal.slice(0, 10);
  const timeChanged = action.startTime !== priorLocal.slice(11, 16);
  return { ...state, issues,
    timeframe: dateChanged ? { startDate: action.date, endDate: action.date } : state.timeframe,
    dailyWindow: timeChanged ? { startTime: action.startTime, endTime: state.dailyWindow?.endTime ?? '00:00' } : state.dailyWindow,
    durationMinutes: minutes !== state.draft.durationMinutes ? minutes : state.durationMinutes,
    effectiveDurationMinutes: minutes,
    notBefore: dateChanged || timeChanged ? null : state.notBefore,
    excludedSlots: dateChanged || timeChanged ? [] : state.excludedSlots,
    afterCourse: dateChanged && state.afterCourse ? { ...state.afterCourse, id: null } : state.afterCourse,
    draft: { ...state.draft, status: state.issues.draft && state.recovery === null ? 'pending' : state.draft.status,
      startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), durationMinutes: minutes },
  };
}

// 一句话建日程的本地中文解析器：纯函数、离线可用、平台无关（无 DOM / Electron / AI 依赖）。
// 只负责“文本 → 结构化字段”；识别不到的字段保持 undefined，由调用方决定是否保留原值，
// 因此预填表单时不会覆盖用户已手动填写的内容。规则刻意透明、可预期，不做模糊猜测：
// - 日期：今天/明天/后天/大后天/今晚/明晚、周X/星期X/礼拜X（这/下/下下前缀）、周末、
//   X月X日(号)、X号/X日、YYYY-MM-DD、M-D；无年份默认今年，已过则顺延。
// - 时间：时段词(凌晨/早上/上午/中午/下午/傍晚/晚上) + 钟点(中文或数字) + 可选分钟
//   (半/一刻/三刻/数字/中文数字)，或 HH:mm；“三点到五点”的结尾继承开始时间的时段。
//   无时段词时按字面理解（“三点”=03:00）；“今晚/明晚”未写钟点时默认 19:00。
// - 时长：X小时(半)/X个半小时/半小时/X分钟；未写时长默认 60 分钟，跨午夜截断为 23:59。
// - 标题：剔除日期/时间/时长片段与首尾语气词后的剩余文本，最长 60 字。

export type QuickParseResult = {
  error?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  title?: string;
  matched: { date?: string; time?: string; duration?: string };
};

export const DEFAULT_EVENT_DURATION_MINUTES = 60;
/** Same duration grammar as the quick form, without inventing a clock or truncating at midnight. */
export function parseQuickDuration(text: string): number | undefined {
  const parsed = takeDuration(text);
  if (/[-−]\s*\d+(?:\.\d+)?\s*(?:分钟|小时)|\d+\.\d+\s*分钟/.test(text)
    || parsed.minutes !== undefined && (!Number.isInteger(parsed.minutes) || parsed.minutes < 1 || parsed.minutes > 1440)
    || parsed.minutes === undefined && /(?:\d+|[零一二两三四五六七八九十]+)\s*(?:分钟|小时)/.test(text)) throw new Error('预计需要多久？请提供 1–1440 个整数分钟，例如“一小时”。');
  const values: number[] = [];
  let rest = text;
  for (let i = 0; i < 10; i++) {
    const part = takeDuration(rest);
    if (part.minutes === undefined) break;
    values.push(part.minutes); rest = part.rest;
  }
  if (new Set(values).size > 1) throw new Error('看到多个预计时长，本次需要多久？请确认一个时长。');
  return parsed.minutes;
}

const cnDigits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const weekdayMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

// 解析 0–99 的中文数字（含“十”组合）：二 / 十二 / 二十 / 四十五。
function cnNumber(text: string): number | null {
  if (/^\d{1,2}$/.test(text)) return Number(text);
  if (cnDigits[text] !== undefined) return cnDigits[text];
  const match = text.match(/^([零一二两三四五六七八九]?)十([零一二三四五六七八九]?)$/);
  if (match) return (match[1] ? cnDigits[match[1]] : 1) * 10 + (match[2] ? cnDigits[match[2]] : 0);
  return null;
}

const pad = (value: number) => String(value).padStart(2, '0');

// 与 lib/health.ts 的 shiftDate 同语义：ISO 日期串上的纯 UTC 运算，不受机器时区影响。
function addDays(todayIso: string, days: number): string {
  return new Date(Date.parse(`${todayIso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

function isValidIso(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const value = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date;
}

// 1=周一 … 7=周日。
function weekdayOf(dateIso: string): number {
  return new Date(`${dateIso}T00:00:00Z`).getUTCDay() || 7;
}

// 把匹配片段从原文中挖掉，用空格占位避免前后词粘连。
function cut(text: string, start: number | undefined, length: number): string {
  if (start === undefined || start < 0) return text;
  return text.slice(0, start) + ' ' + text.slice(start + length);
}

type DateTake = { rest: string; date?: string; token?: string; evening?: boolean; error?: string };

function dateTake(text: string, start: number, length: number, date: string, token: string, evening = false): DateTake {
  return { rest: cut(text, start, length), date, token: token.trim(), evening };
}

function takeDate(text: string, todayIso: string): DateTake {
  // 完整日期：2026-10-01 / 2026年10月1日 / 2026/10/1。
  let match = text.match(/(\d{4})\s*[年/-]\s*(\d{1,2})\s*[月/-]\s*(\d{1,2})\s*[日号]?/);
  if (match && match.index !== undefined) {
    const date = `${match[1]}-${pad(Number(match[2]))}-${pad(Number(match[3]))}`;
    if (isValidIso(date)) return dateTake(text, match.index, match[0].length, date, match[0]);
    return { rest: text, token: match[0].trim(), error: '日期无效，请检查年月日' };
  }
  // 月日：10月3日 / 10月3号 / 10-3。默认今年，已过顺延一年；后面紧跟点/冒号的（如“1-2点”）不当日期。
  match = text.match(/(?<![第\d:：])(\d{1,2})\s*[月/-]\s*(\d{1,2})(?!\d|\s*[点时:：])\s*[日号]?/);
  if (match && match.index !== undefined) {
    const iso = `${todayIso.slice(0, 4)}-${pad(Number(match[1]))}-${pad(Number(match[2]))}`;
    if (isValidIso(iso)) {
      const date = iso >= todayIso ? iso : `${Number(todayIso.slice(0, 4)) + 1}-${pad(Number(match[1]))}-${pad(Number(match[2]))}`;
      return dateTake(text, match.index, match[0].length, date, match[0]);
    }
    return { rest: text, token: match[0].trim(), error: '日期无效，请检查月份和日期' };
  }
  // X号 / X日：本月，已过顺延下月；“3号楼”这类门牌不算日期。
  match = text.match(/(?<!第)(\d{1,2})\s*[日号](?![楼\d])/);
  if (match && match.index !== undefined) {
    const day = Number(match[1]);
    const base = new Date(`${todayIso}T00:00:00Z`);
    let year = base.getUTCFullYear();
    let month = base.getUTCMonth() + 1;
    let iso = `${year}-${pad(month)}-${pad(day)}`;
    if (iso < todayIso) {
      month += 1;
      if (month > 12) { month = 1; year += 1; }
      iso = `${year}-${pad(month)}-${pad(day)}`;
    }
    if (isValidIso(iso)) return dateTake(text, match.index, match[0].length, iso, match[0]);
  }
  // 相对日：大后天 / 后天 / 明天 / 明晚 / 今天 / 今晚。
  const relatives: Array<[RegExp, number]> = [[/大后天/, 3], [/后天/, 2], [/明天|明晚/, 1], [/今天|今晚/, 0]];
  for (const [pattern, offset] of relatives) {
    const relative = text.match(pattern);
    if (relative && relative.index !== undefined) return dateTake(text, relative.index, relative[0].length, addDays(todayIso, offset), relative[0], relative[0].includes('晚'));
  }
  // 周X：下下周X / 下周X / 这周X / 周X / 星期X / 礼拜X。本周已过则自然落到下周。
  // (?<!一) 避免“提醒一下周五”里的“一下”被当作“下周”。
  match = text.match(/(?<!一)(下下|下|这)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天])/);
  if (match && match.index !== undefined) {
    const weeks = match[1] === '下下' ? 2 : match[1] === '下' ? 1 : 0;
    const weekdayDelta = weekdayMap[match[2] ?? '一'] - weekdayOf(todayIso);
    const delta = weeks ? weekdayDelta + weeks * 7 : (weekdayDelta + 7) % 7;
    return dateTake(text, match.index, match[0].length, addDays(todayIso, delta), match[0]);
  }
  // 周末：最近的周六（今天是周六则就是今天）；“下周末”顺延一周。
  match = text.match(/(下个|这个|本|下)?周末/);
  if (match && match.index !== undefined) {
    const weeks = match[1] === '下' || match[1] === '下个' ? 1 : 0;
    const weekdayDelta = 6 - weekdayOf(todayIso);
    const delta = weeks ? weekdayDelta + 7 : (weekdayDelta + 7) % 7;
    return dateTake(text, match.index, match[0].length, addDays(todayIso, delta), match[0]);
  }
  return { rest: text };
}

const periodText = '凌晨|早上|早晨|上午|中午|下午|傍晚|晚上';
const numeralText = '\\d{1,2}|[零一二两三四五六七八九十]{1,3}';
// 分钟的裸中文数字带排除词，避免“三点三楼”把“三”当成分钟；
// “中文数字+分”排除“钟/头”，让“十分钟”留给时长解析。
const minuteNumber = '(?:\\d{1,2}|[零一二三四五六七八九十]{1,3})';
const minuteText = `半|一刻|三刻|${minuteNumber}\\s*分(?![钟头])|${minuteNumber}(?![\\d零一二三四五六七八九十]|\\s*(?:[楼层号座室排分]|小时|钟头))`;
const clockSource = `(${periodText})?\\s*(${numeralText})\\s*(?:点|时|[:：])\\s*(${minuteText})?`;

function adjustHour(period: string | undefined, hour: number): number | null {
  if (hour > 23) return null;
  if (!period || /凌晨|早上|早晨|上午/.test(period)) return hour;
  if (period === '中午') return hour === 11 || hour === 12 ? hour : hour <= 11 ? hour + 12 : null;
  if (/下午|傍晚/.test(period)) return hour === 12 ? 12 : hour <= 11 ? hour + 12 : hour;
  // 晚上：晚上十二点按当天 00:00 理解。
  if (hour === 12) return 0;
  return hour <= 11 ? hour + 12 : hour;
}

function parseMinute(raw: string | undefined): number | null {
  if (raw === undefined) return 0;
  const token = raw.replace(/分$/, '').trim();
  if (token === '半') return 30;
  if (token === '一刻') return 15;
  if (token === '三刻') return 45;
  const value = cnNumber(token);
  return value !== null && value >= 0 && value <= 59 ? value : null;
}

type TimeTake = { rest: string; time?: string; token?: string; period?: string };

function takeTime(text: string, fallbackPeriod?: string): TimeTake {
  const match = text.match(new RegExp(clockSource));
  if (!match || match.index === undefined) return { rest: text };
  const hourRaw = cnNumber(match[2] ?? '');
  const minute = parseMinute(match[3]);
  const hour = hourRaw === null || minute === null ? null : adjustHour(match[1] ?? fallbackPeriod, hourRaw);
  if (hour === null || minute === null) return { rest: text };
  return { rest: cut(text, match.index, match[0].length), time: `${pad(hour)}:${pad(minute)}`, token: match[0].trim(), period: match[1] ?? fallbackPeriod };
}

// 结束时间：“下午三点到五点”里的“到五点”；结尾未写时段时沿用开始时间的时段。
function takeEndTime(text: string, inheritPeriod: string | undefined): TimeTake {
  const match = text.match(new RegExp(`(?:到|至|~|～|—|–|-)\\s*${clockSource}`));
  if (!match || match.index === undefined) return { rest: text };
  const hourRaw = cnNumber(match[2] ?? '');
  const minute = parseMinute(match[3]);
  const hour = hourRaw === null || minute === null ? null : adjustHour(match[1] ?? inheritPeriod, hourRaw);
  if (hour === null || minute === null) return { rest: text };
  return { rest: cut(text, match.index, match[0].length), time: `${pad(hour)}:${pad(minute)}` };
}

type DurationTake = { rest: string; minutes?: number; token?: string };

function numeric(text: string | undefined): number | null {
  if (text === undefined) return null;
  if (/^\d/.test(text)) return Number(text);
  return cnNumber(text);
}

function takeDuration(text: string): DurationTake {
  // 一个半小时 = 90 分钟这类写法优先。
  let match = text.match(/(\d+(?:\.\d+)?|[一二两三四五六七八九十]{1,3})个半\s*(?:小时|钟头)/);
  if (match && match.index !== undefined) {
    const value = numeric(match[1]);
    if (value !== null && value > 0) return { rest: cut(text, match.index, match[0].length), minutes: Math.round(value * 60 + 30), token: match[0].trim() };
  }
  match = text.match(/(\d+(?:\.\d+)?|[一二两三四五六七八九十]{1,3})\s*个?\s*(?:小时|钟头)\s*(半)?/);
  if (match && match.index !== undefined) {
    const value = numeric(match[1]);
    if (value !== null && value > 0) return { rest: cut(text, match.index, match[0].length), minutes: Math.round(value * 60) + (match[2] ? 30 : 0), token: match[0].trim() };
  }
  match = text.match(/半\s*(?:小时|钟头)/);
  if (match && match.index !== undefined) return { rest: cut(text, match.index, match[0].length), minutes: 30, token: match[0].trim() };
  match = text.match(/(\d+|[一二两三四五六七八九十]{1,3})\s*分钟/);
  if (match && match.index !== undefined) {
    const value = numeric(match[1]);
    if (value !== null && value > 0) return { rest: cut(text, match.index, match[0].length), minutes: value, token: match[0].trim() };
  }
  return { rest: text };
}

function cleanTitle(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^[\s，,。.、;；!！?？:：]+|[\s，,。.、;；!！?？:：]+$/g, '')
    .replace(/^(?:请|帮我|麻烦|记得|提醒一下|提醒我|提醒|安排|要|去)+/, '')
    .replace(/(?:的|了|吧)$/, '')
    .trim();
}

export function parseQuickEvent(input: string, todayIso: string): QuickParseResult | null {
  const raw = input.trim();
  if (!raw || !isValidIso(todayIso)) return null;
  const result: QuickParseResult = { matched: {} };
  let rest = raw;

  const datePart = takeDate(rest, todayIso);
  if (datePart.error) return { error: datePart.error, matched: { date: datePart.token } };
  rest = datePart.rest;
  if (datePart.date) {
    result.date = datePart.date;
    result.matched.date = datePart.token;
  }

  // “今晚八点”的时段词已被日期片段带走，用“晚上”兜底；“今晚/明晚”没写钟点默认 19:00。
  // 日期已经取出。只给明确带钟点单位的简写区间补起点，例如“8-10点”。
  rest = rest.replace(/(?<![\d:：])(\d{1,2})\s*-\s*(?=\d{1,2}\s*[点时])/, '$1点-');
  const timePart = takeTime(rest, datePart.evening ? '晚上' : undefined);
  rest = timePart.rest;
  if (timePart.time) {
    result.startTime = timePart.time;
    result.matched.time = timePart.token;
    const endPart = takeEndTime(rest, timePart.period);
    rest = endPart.rest;
    if (endPart.time) result.endTime = endPart.time;
  } else if (datePart.evening) {
    result.startTime = '19:00';
    result.matched.time = datePart.token;
  }

  const durationPart = takeDuration(rest);
  rest = durationPart.rest;
  const duration = durationPart.minutes !== undefined && durationPart.minutes >= 5 && durationPart.minutes <= 480 ? durationPart.minutes : undefined;
  if (duration !== undefined) result.matched.duration = durationPart.token;

  if (result.startTime && !result.endTime) {
    const end = Number(result.startTime.slice(0, 2)) * 60 + Number(result.startTime.slice(3, 5)) + (duration ?? DEFAULT_EVENT_DURATION_MINUTES);
    result.endTime = end >= 1440 ? '23:59' : `${pad(Math.floor(end / 60))}:${pad(end % 60)}`;
  }

  const title = cleanTitle(rest);
  if (title) result.title = title.slice(0, 60);
  if (!result.date && !result.startTime && !result.title) return null;
  return result;
}

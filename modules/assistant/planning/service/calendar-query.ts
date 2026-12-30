import { shiftDate } from '../../../calendar/domain.mjs';
import { readCalendarContext } from '../calendar-read-adapter';
import { calculateAvailability } from '../availability-calculator';
import { updatePlanningDialogue } from './planning-dialogue';
import type { PlanningServiceOptions, PlanningServiceResult } from './types';

/** Availability and calendar inspection never construct a Candidate or Proposal. */
export async function queryCalendar(input: string, options: PlanningServiceOptions): Promise<PlanningServiceResult> {
  try {
    const page = input.trim() === '继续查看' ? options.calendarPage : undefined;
    const changed = { handled: true, status: 'query', reply: '查询已失效或日程发生变化，请重新查询。' } as const;
    if (input.trim() === '继续查看' && !page) return changed;
    if (page) input = page.query;
    const now = options.now();
    const today = new Date(Date.parse(now) + 8 * 3600000).toISOString().slice(0, 10);
    const state = updatePlanningDialogue(input, null, [], now, false, 'inspect');
    const issue = Object.values(state.issues)[0];
    if (issue) return { handled: true, status: 'clarification', reply: issue };
    const day = new Date(`${today}T12:00:00+08:00`).getUTCDay() || 7;
    const weekNames = input.match(/(?:下下|上上|下个?|上个?|本|这个?)(?:周|星期|礼拜)(?![一二三四五六日天末])/g) ?? [];
    if (weekNames.length > 1 || weekNames.length && (state.timeframe || /^(下下|上)/.test(weekNames[0] ?? ""))) {
      return { handled: true, status: 'clarification', reply: '请确认要查的起止日期，每次最多查询连续 7 天。' };
    }
    const range = state.timeframe ?? (weekNames[0]?.startsWith('下')
      ? { startDate: shiftDate(today, 8 - day), endDate: shiftDate(today, 14 - day) }
      : weekNames.length
        ? { startDate: today, endDate: shiftDate(today, 7 - day) }
        : { startDate: today, endDate: today });
    const snapshot = await options.readContext({ requiredContext: ['calendar'], selectedTaskIds: [] });
    if (!snapshot.calendar) throw new Error('missing calendar');
    const calendar = readCalendarContext(snapshot.calendar, range);
    const coursesOnly = /课程|上课|课表/.test(input) && !/日程|空|有时间|找.*时间/.test(input);
    const context = coursesOnly
      ? { ...calendar, events: calendar.events.filter(event => event.kind === 'course') }
      : calendar;
    const availability = calculateAvailability(context, { now: options.now(), minDurationMinutes: state.durationMinutes ?? 1,
      dailyWindow: state.dailyWindow ?? { startTime: '00:00', endTime: '00:00' } });
    const free = /空|有时间|找.*时间/.test(input);
    const windows: { start: number; end: number }[] = [];
    const { startTime, endTime } = availability.dailyWindow;
    for (let date = range.startDate; date <= range.endDate; date = shiftDate(date, 1)) {
      const endDate = endTime === '00:00' ? shiftDate(date, 1) : date;
      windows.push({
        start: Date.parse(`${date}T${startTime}:00+08:00`),
        end: Date.parse(`${endDate}T${endTime}:00+08:00`),
      });
    }
    const entries = free ? availability.freeSlots : context.events.filter(event =>
      windows.some(window => Date.parse(event.startAt) < window.end && Date.parse(event.endAt) > window.start));
    const limit = options.responseDetail === 'concise' ? 4 : options.responseDetail === 'detailed' ? 28 : 14;
    if (page && (page.revision !== context.calendarRevision || page.date !== range.startDate
        || page.offset >= entries.length || free || range.startDate !== range.endDate)) return changed;
    if (range.startDate === range.endDate && !free && context.calendarRevision !== null && (page || entries.length > limit)) {
      const offset = page?.offset ?? 0;
      const end = Math.min(offset + limit, entries.length);
      const rows = entries.slice(offset, end).map(item =>
        `${item.date} ${item.startTime}–${item.endDate !== item.date ? item.endDate + ' ' : ''}${item.endTime}${'title' in item ? ' ' + item.title : ''}`);
      const more = end < entries.length;
      const nextPage = { query: input, date: range.startDate, revision: context.calendarRevision, offset: end };
      return {
        handled: true, status: 'query', ...(more && { nextPage }),
        reply: `${range.startDate}（北京时间）已展示 ${end} / ${entries.length} 条。\n${rows.join('\n')}`
          + (more ? '\n回复“继续查看”可显示下一页。' : '\n已全部展示。'),
      };
    }
    const lines = entries.slice(0, limit).map(item => `${item.date} ${item.startTime}–${item.endDate !== item.date ? `${item.endDate} ` : ''}${item.endTime}${'title' in item ? ` ${item.title}` : ''}`);
    return { handled: true, status: 'query', reply: lines.length
      ? `${range.startDate} 至 ${range.endDate} 的${free ? '空闲时段' : coursesOnly ? '课程' : '课程和日程'}（北京时间）：\n${lines.join('\n')}${entries.length > limit ? '\n还有更多时段，可以指定一天查看。' : ''}${free && !state.dailyWindow ? '\n未限定作息，以上按全天查询。' : ''}`
      : free ? '这个范围内没有符合条件的未来空闲时段，可以换一天或缩短所需时长。' : coursesOnly ? '这个范围内没有课程。' : '这个范围内没有课程或日程记录。' };
  } catch {
    return { handled: true, status: 'error', reply: '暂时无法读取可靠的日程。请先处理保存提示，再查询；当前排期讨论仍保留。' };
  }
}

import { shiftDate } from '../../../calendar/domain.mjs';
import { readCalendarContext } from '../calendar-read-adapter';
import { calculateAvailability } from '../availability-calculator';
import { updatePlanningDialogue } from './planning-dialogue';
import type { PlanningServiceOptions, PlanningServiceResult } from './types';

/** Availability and calendar inspection never construct a Candidate or Proposal. */
export async function queryCalendar(input: string, options: PlanningServiceOptions): Promise<PlanningServiceResult> {
  try {
    const now = options.now();
    const today = new Date(Date.parse(now) + 8 * 3600000).toISOString().slice(0, 10);
    const state = updatePlanningDialogue(input, null, [], now, false);
    const issue = Object.values(state.issues)[0];
    if (issue) return { handled: true, status: 'clarification', reply: issue };
    const day = new Date(`${today}T12:00:00+08:00`).getUTCDay() || 7;
    const range = state.timeframe ?? (/本周|这周/.test(input)
      ? { startDate: today, endDate: shiftDate(today, 7 - day) }
      : { startDate: today, endDate: today });
    const snapshot = await options.readContext({ requiredContext: ['calendar'], selectedTaskIds: [] });
    if (!snapshot.calendar) throw new Error('missing calendar');
    const context = readCalendarContext(snapshot.calendar, range);
    const availability = calculateAvailability(context, { now: options.now(), minDurationMinutes: state.durationMinutes ?? 1,
      dailyWindow: state.dailyWindow ?? { startTime: '00:00', endTime: '00:00' } });
    const free = /空|有时间|找.*时间/.test(input);
    const entries = free ? availability.freeSlots : context.events;
    const limit = options.responseDetail === 'concise' ? 4 : options.responseDetail === 'detailed' ? 28 : 14;
    const lines = entries.slice(0, limit).map(item => `${item.date} ${item.startTime}–${item.endDate !== item.date ? `${item.endDate} ` : ''}${item.endTime}${'title' in item ? ` ${item.title}` : ''}`);
    return { handled: true, status: 'query', reply: lines.length
      ? `${range.startDate} 至 ${range.endDate} 的${free ? '空闲时段' : '课程和日程'}（北京时间）：\n${lines.join('\n')}${entries.length > limit ? '\n还有更多时段，可以指定一天查看。' : ''}${free && !state.dailyWindow ? '\n未限定作息，以上按全天查询。' : ''}`
      : free ? '这个范围内没有符合条件的未来空闲时段，可以换一天或缩短所需时长。' : '这个范围内没有课程或日程记录。' };
  } catch {
    return { handled: true, status: 'error', reply: '暂时无法读取可靠的日程。请先处理保存提示，再查询；当前排期讨论仍保留。' };
  }
}

import { interval, validTime } from '../../calendar/domain.mjs';
import { findFreeSlots } from '../../calendar/index';
import type { Availability, AvailabilityOptions, CalendarContext } from './context-types';
import { freezeContext, readMetadata, readRange, readTimestamp, requireContext } from './context-validation';

/** Half-open intervals, matching calendar-domain overlap. No user routine is inferred. */
export function calculateAvailability(context: CalendarContext, options: AvailabilityOptions): Availability {
  const metadata = readMetadata(context);
  const { range, end: rangeEnd } = readRange(context.range);
  requireContext(context.timeZone === 'Asia/Shanghai' && Array.isArray(context.events), '日程上下文无效');
  const now = readTimestamp(options.now);
  requireContext(now >= readTimestamp(context.capturedAt), '计算时间不能早于快照读取时间');
  requireContext(Number.isInteger(options.minDurationMinutes) && options.minDurationMinutes >= 1 && options.minDurationMinutes <= 1440, '最短空闲时长必须为 1–1440 分钟');
  const window = options.dailyWindow;
  requireContext(window && validTime(window.startTime) && validTime(window.endTime)
    && (window.endTime === '00:00' || window.endTime > window.startTime), '每日查询窗口必须在同一天内，或结束于次日零点');
  // Validate even when blocksTime=false; corrupted data must never masquerade as free time.
  const occupied = context.events.map((event) => {
    const time = interval(event);
    requireContext(time.start === readTimestamp(event.startAt) && time.end === readTimestamp(event.endAt)
      && typeof event.completed === 'boolean' && event.blocksTime === !event.completed, '日程上下文时间或占用标记不一致');
    return { start: time.start, end: time.end, blocksTime: event.blocksTime };
  }).filter((event) => event.blocksTime);
  const freeSlots = findFreeSlots(range, rangeEnd, window, occupied, now, options.minDurationMinutes);
  return freezeContext({ ...metadata, range, calculatedAt: new Date(now).toISOString(),
    dailyWindow: { startTime: window.startTime, endTime: window.endTime }, minDurationMinutes: options.minDurationMinutes, freeSlots });
}

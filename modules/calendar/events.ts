import type { CalendarEvent, CalendarSnapshot, EventDraft } from './contracts';
import { interval, positionForDate, shiftDate, validDate, validateEventWrites } from './domain.mjs';
import { nearestSlot, resetCompletionOnReschedule } from './schedule-safety';

export function updateEventDraftStartDate(draft: EventDraft, nextDate: string): EventDraft {
  if (!draft.endDate) return { ...draft, date: nextDate };
  if (draft.endDate === draft.date) return { ...draft, date: nextDate, endDate: nextDate || undefined };
  if (
    draft.endTime === '00:00'
    && draft.startTime !== '00:00'
    && validDate(draft.date)
    && draft.endDate === shiftDate(draft.date, 1)
  ) {
    return { ...draft, date: nextDate, endDate: validDate(nextDate) ? shiftDate(nextDate, 1) : undefined };
  }
  return { ...draft, date: nextDate };
}

export function prepareEvent(snapshot: CalendarSnapshot, draft: EventDraft, options: {
  id: string; editing?: boolean; materialCollectionId?: string; now?: Date;
}) {
  if (!draft.title.trim() || !draft.date || !draft.startTime || !draft.endTime) throw new Error('请填写事项名称、日期和时间');
  interval(draft);
  const previous = snapshot.events.find(event => event.id === options.id);
  if (options.editing && !previous) throw new Error('日程已不存在，请重新打开');
  const event: CalendarEvent = resetCompletionOnReschedule(previous, {
    ...previous, ...draft, ...positionForDate(draft.date), id: options.id, row: nearestSlot(draft.startTime),
    title: draft.title.trim(), note: draft.note.trim(), endDate: draft.endDate || undefined,
    materialCollectionId: options.materialCollectionId || undefined,
  });
  const events = previous ? snapshot.events.map(item => item.id === event.id ? event : item) : [...snapshot.events, event];
  validateEventWrites(events, [...snapshot.events], [...snapshot.courses], [...snapshot.annotations], options.now);
  return { event, events };
}

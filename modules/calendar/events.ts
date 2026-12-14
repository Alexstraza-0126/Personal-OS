import type { CalendarEvent, CalendarSnapshot, EventDraft } from './contracts';
import { interval, positionForDate, validateEventWrites } from './domain.mjs';
import { nearestSlot, resetCompletionOnReschedule } from './schedule-safety';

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

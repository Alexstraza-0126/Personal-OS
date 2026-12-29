import type { EventDraft } from './contracts';
import type { QuickParseResult } from './quick-parse';
import { shiftDate, validDate } from './domain.mjs';

export function mergeQuickEvent(form: EventDraft, result: QuickParseResult): EventDraft {
  const draft = {
    ...form,
    title: result.title ?? form.title,
    date: result.date ?? form.date,
    startTime: result.startTime ?? form.startTime,
    endTime: result.endTime ?? form.endTime,
  };
  if (draft.date !== form.date && validDate(form.date) && validDate(form.endDate) && validDate(draft.date)) {
    const days = (Date.parse(form.endDate) - Date.parse(form.date)) / 86400000;
    draft.endDate = shiftDate(draft.date, days);
  }
  return draft;
}

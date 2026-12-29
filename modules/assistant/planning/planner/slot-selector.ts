import type { Availability } from '../context-types';
import { freezeContext, readTimestamp, requireContext } from '../context-validation';
import type { SlotSelection } from './types';

/** Recheck the planning clock even for cached availability; never join separate windows. */
export function selectEarliestSlot(freeSlots: Availability['freeSlots'], durationMinutes: number, dueAt: string | null, now: string): SlotSelection {
  requireContext(Number.isInteger(durationMinutes) && durationMinutes >= 1 && durationMinutes <= 1440, '目标时长无效');
  // Keep the existing minute precision and Proposal's strict future-start boundary.
  const earliestStart = (Math.floor(readTimestamp(now) / 60000) + 1) * 60000;
  const duration = durationMinutes * 60000;
  const deadline = dueAt === null ? Infinity : Math.floor(readTimestamp(dueAt) / 60000) * 60000;
  const original = freeSlots.map((slot) => ({
    start: Math.max(Math.ceil(readTimestamp(slot.startAt) / 60000) * 60000, earliestStart),
    end: Math.floor(readTimestamp(slot.endAt) / 60000) * 60000,
  }))
    .filter((slot) => slot.end > slot.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const windows = original.map((slot) => ({ start: slot.start, end: Math.min(slot.end, deadline) })).filter((slot) => slot.end > slot.start);
  const selected = windows.find((slot) => slot.end - slot.start >= duration);
  if (selected) return freezeContext({ status: 'selected', startAt: new Date(selected.start).toISOString(), endAt: new Date(selected.start + duration).toISOString() });
  return freezeContext({ status: 'no_solution',
    reason: !original.length ? 'no_free_window'
      : dueAt !== null && (!windows.length || original.some((slot) => slot.end - slot.start >= duration)) ? 'deadline_unreachable' : 'insufficient_contiguous_time',
    availableMinutes: windows.reduce((sum, slot) => sum + (slot.end - slot.start) / 60000, 0),
    longestWindowMinutes: windows.reduce((max, slot) => Math.max(max, (slot.end - slot.start) / 60000), 0),
  });
}

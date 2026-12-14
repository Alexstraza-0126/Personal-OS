export const slotTimes = [
  { label: '08:30', range: '08:30–10:05', section: '第 1–2 节' },
  { label: '10:20', range: '10:20–11:55', section: '第 3–4 节' },
  { label: '14:30', range: '14:30–16:05', section: '第 5–6 节' },
  { label: '16:20', range: '16:20–17:55', section: '第 7–8 节' },
  { label: '19:30', range: '19:30–21:05', section: '第 9–10 节' },
  { label: '21:10', range: '21:10–21:55', section: '第 11 节' },
];

export function slotRange(row: number, span = 1) {
  const start = Math.max(0, Math.min(slotTimes.length - 1, Number.isFinite(row) ? Math.trunc(row) - 1 : 0));
  const end = Math.min(slotTimes.length - 1, start + (Number.isFinite(span) ? Math.max(1, Math.trunc(span)) : 1) - 1);
  return `${slotTimes[start].range.slice(0, 5)}–${slotTimes[end].range.slice(-5)}`;
}

export function nearestSlot(time: string) {
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  return slotTimes.reduce((best, slot, index) => Math.abs(minutes(slot.label) - minutes(time)) < Math.abs(minutes(slotTimes[best].label) - minutes(time)) ? index : best, 0) + 1;
}

export function endMinutes(start: number, end?: string) {
  if (!end || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end)) return start + 60;
  const minutes = Number(end.slice(0, 2)) * 60 + Number(end.slice(3));
  return minutes === 0 && start > 0 ? 1440 : minutes;
}

type TimedEvent = { date?: string; endDate?: string; week: number; day: number; row: number; startTime?: string; endTime?: string; completed?: boolean };
export function resetCompletionOnReschedule<T extends TimedEvent>(previous: T | undefined, next: T): T {
  if (!previous) return next;
  const moved = previous.endDate !== next.endDate || (previous.date !== undefined && next.date !== undefined && previous.date !== next.date) || previous.week !== next.week || previous.day !== next.day ||
    (previous.startTime ?? slotRange(previous.row).slice(0, 5)) !== next.startTime ||
    (previous.endTime ?? slotRange(previous.row).slice(-5)) !== next.endTime;
  return moved ? { ...next, completed: false } : next;
}

export function remainingSeconds(deadline: number, now: number) {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

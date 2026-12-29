import { availableWindows, HEALTH_RULES, shiftDate, type FreeWindow } from './health';
import type { ScheduleBlock } from '../calendar/index';

export function trainingWindows(today: string, blocks: ScheduleBlock[], now: Date, excludeId?: string) {
  return Array.from({ length: 7 }, (_, day) =>
    availableWindows(shiftDate(today, day), blocks, now, HEALTH_RULES.training.minimum, excludeId),
  ).flat();
}

export function slotPrefill(slot: FreeWindow, preferred: number) {
  return {
    date: slot.date, startTime: slot.startTime,
    duration: Math.min(slot.minutes, HEALTH_RULES.training.maxMinutes, Math.max(HEALTH_RULES.training.minimum, preferred)),
  };
}

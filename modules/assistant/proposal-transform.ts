import { interval, shiftDate, validDate, validTime } from '../calendar/domain.mjs';

export type ShiftablePlanAction = {
  type: 'upsert' | 'holiday' | 'remove_holiday';
  kind?: 'event' | 'travel';
  id?: string;
  title?: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  endDate?: string;
  courseIds?: string[];
  note?: string;
  category?: string;
  isRest?: boolean;
  taskId?: string | null;
};

export type ProposalShiftDelta = {
  days?: number;
  minutes?: number;
};

export type ProposalShiftResult<
  T extends ShiftablePlanAction = ShiftablePlanAction,
> = {
  actions: T[];
  shiftedIndices: number[];
  skippedIndices: number[];
};

export type ProposalDayLoad = {
  date: string;
  minutes: number;
  count: number;
};

export type ProposalDraftOverlap = {
  leftIndex: number;
  rightIndex: number;
  leftTitle: string;
  rightTitle: string;
  date: string;
  overlapMinutes: number;
};

export type ProposalDraftSummary = {
  totalMinutes: number;
  perDay: ProposalDayLoad[];
  overlaps: ProposalDraftOverlap[];
};

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const MAX_SHIFT_DAYS = 365;
const MAX_SHIFT_MINUTES = 1440;

function validateDelta(delta: ProposalShiftDelta): {
  days: number;
  minutes: number;
} {
  if (!delta || typeof delta !== 'object' || Array.isArray(delta)) {
    throw new Error('平移参数无效');
  }
  const rawDays = delta.days;
  const rawMinutes = delta.minutes;
  if (
    rawDays !== undefined &&
    (typeof rawDays !== 'number' ||
      !Number.isInteger(rawDays) ||
      rawDays < -MAX_SHIFT_DAYS ||
      rawDays > MAX_SHIFT_DAYS)
  ) {
    throw new Error('天数平移必须为 -365 到 365 之间的整数');
  }
  if (
    rawMinutes !== undefined &&
    (typeof rawMinutes !== 'number' ||
      !Number.isInteger(rawMinutes) ||
      rawMinutes < -MAX_SHIFT_MINUTES ||
      rawMinutes > MAX_SHIFT_MINUTES)
  ) {
    throw new Error('分钟平移必须为 -1440 到 1440 之间的整数');
  }
  return {
    days: rawDays === undefined || rawDays === 0 ? 0 : rawDays,
    minutes: rawMinutes === undefined || rawMinutes === 0 ? 0 : rawMinutes,
  };
}

function normalizeSelection(
  selectedIndices: readonly number[] | ReadonlySet<number>,
  length: number,
): Set<number> {
  if (!Array.isArray(selectedIndices) && !(selectedIndices instanceof Set)) {
    throw new Error('所选草案索引无效');
  }
  const selected = new Set<number>();
  for (const index of selectedIndices) {
    if (
      typeof index === 'number' &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < length
    ) {
      selected.add(index);
    }
  }
  return selected;
}

function formatShanghaiDateTime(
  epochMs: number,
): { date: string; time: string } | null {
  if (!Number.isFinite(epochMs)) return null;
  const shifted = new Date(epochMs + SHANGHAI_OFFSET_MS);
  if (!Number.isFinite(shifted.getTime())) return null;
  const iso = shifted.toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:/.test(iso)) return null;
  const date = iso.slice(0, 10);
  const time = iso.slice(11, 16);
  if (!validDate(date) || !validTime(time)) return null;
  return { date, time };
}

function resolveUpsertInterval(action: ShiftablePlanAction) {
  if (!action || typeof action !== 'object' || action.type !== 'upsert') {
    return null;
  }
  if (
    !validDate(action.date) ||
    !validTime(action.startTime) ||
    !validTime(action.endTime)
  ) {
    return null;
  }
  const endDate =
    typeof action.endDate === 'string' && action.endDate.length > 0
      ? action.endDate
      : null;
  if (action.kind === 'travel') {
    if (!endDate || !validDate(endDate)) return null;
  } else if (action.endDate !== undefined && action.endDate !== '') {
    if (!endDate || !validDate(endDate)) return null;
  }
  try {
    return interval({
      date: action.date,
      endDate: endDate ?? undefined,
      startTime: action.startTime,
      endTime: action.endTime,
      kind: action.kind,
    });
  } catch {
    return null;
  }
}

/**
 * Pure, non-mutating batch time shift for draft proposal actions.
 * Shifts selected complete upsert entries across day/midnight boundaries while preserving exact duration,
 * shifts selected holiday dates only on explicit day deltas, and leaves unselected or invalid cards untouched.
 */
export function shiftProposalActions<T extends ShiftablePlanAction>(
  actions: readonly T[],
  selectedIndices: readonly number[] | ReadonlySet<number>,
  delta: ProposalShiftDelta,
): ProposalShiftResult<T> {
  if (!Array.isArray(actions)) {
    throw new Error('草案列表无效');
  }
  const { days, minutes } = validateDelta(delta);
  const selected = normalizeSelection(selectedIndices, actions.length);
  const totalShiftMs = days * DAY_MS + minutes * MINUTE_MS;
  const shiftedIndices: number[] = [];
  const skippedIndices: number[] = [];

  const nextActions = actions.map((action, index): T => {
    if (!selected.has(index)) return action;

    if (!action || typeof action !== 'object') {
      skippedIndices.push(index);
      return action;
    }

    if (action.type === 'upsert') {
      const time = resolveUpsertInterval(action);
      if (!time) {
        skippedIndices.push(index);
        return action;
      }
      if (totalShiftMs === 0) return action;

      const durationMs = time.end - time.start;
      const nextStartMs = time.start + totalShiftMs;
      const nextStart = formatShanghaiDateTime(nextStartMs);
      const nextEnd = formatShanghaiDateTime(nextStartMs + durationMs);
      if (!nextStart || !nextEnd) {
        skippedIndices.push(index);
        return action;
      }

      shiftedIndices.push(index);
      return {
        ...action,
        date: nextStart.date,
        endDate: nextEnd.date,
        startTime: nextStart.time,
        endTime: nextEnd.time,
      };
    }

    if (action.type === 'holiday') {
      if (!validDate(action.date)) {
        skippedIndices.push(index);
        return action;
      }
      const endDate =
        typeof action.endDate === 'string' && action.endDate.length > 0
          ? action.endDate
          : null;
      if (action.endDate !== undefined && action.endDate !== '') {
        if (!endDate || !validDate(endDate) || endDate < action.date) {
          skippedIndices.push(index);
          return action;
        }
      }
      if (days === 0) {
        if (minutes !== 0) skippedIndices.push(index);
        return action;
      }
      const nextDate = shiftDate(action.date, days);
      const nextEndDate = endDate ? shiftDate(endDate, days) : null;
      if (!validDate(nextDate) || (endDate && !validDate(nextEndDate))) {
        skippedIndices.push(index);
        return action;
      }

      shiftedIndices.push(index);
      return nextEndDate
        ? { ...action, date: nextDate, endDate: nextEndDate }
        : { ...action, date: nextDate };
    }

    if (totalShiftMs !== 0) skippedIndices.push(index);
    return action;
  });

  return {
    actions: nextActions,
    shiftedIndices,
    skippedIndices,
  };
}

/**
 * Computes total duration, per-day load distribution, and pairwise intra-proposal overlaps
 * across selected complete non-rest upsert actions before confirmation.
 */
export function summarizeProposalDraft(
  actions: readonly ShiftablePlanAction[],
  selectedIndices?: readonly number[] | ReadonlySet<number>,
): ProposalDraftSummary {
  if (!Array.isArray(actions)) {
    throw new Error('草案列表无效');
  }
  const selected =
    selectedIndices === undefined
      ? new Set(actions.map((_, index) => index))
      : normalizeSelection(selectedIndices, actions.length);

  type ValidEntry = {
    index: number;
    title: string;
    start: number;
    end: number;
    startDate: string;
  };

  const entries: ValidEntry[] = [];
  let totalMinutes = 0;
  const dayTotals = new Map<string, { minutes: number; count: number }>();

  for (let index = 0; index < actions.length; index += 1) {
    if (!selected.has(index)) continue;
    const action = actions[index];
    if (
      !action ||
      typeof action !== 'object' ||
      action.type !== 'upsert' ||
      action.isRest
    ) {
      continue;
    }
    const time = resolveUpsertInterval(action);
    if (!time) continue;

    const durationMinutes = Math.round((time.end - time.start) / MINUTE_MS);
    totalMinutes += durationMinutes;

    entries.push({
      index,
      title: action.title?.trim() || '未命名安排',
      start: time.start,
      end: time.end,
      startDate: time.date,
    });

    const firstDayStart = Date.parse(`${time.date}T00:00:00+08:00`);
    for (
      let dayStart = firstDayStart;
      dayStart < time.end;
      dayStart += DAY_MS
    ) {
      const segStart = Math.max(time.start, dayStart);
      const segEnd = Math.min(time.end, dayStart + DAY_MS);
      if (segEnd <= segStart) continue;
      const dayParts = formatShanghaiDateTime(dayStart);
      if (!dayParts) continue;
      const segMinutes = Math.round((segEnd - segStart) / MINUTE_MS);
      const existing = dayTotals.get(dayParts.date);
      if (existing) {
        existing.minutes += segMinutes;
        existing.count += 1;
      } else {
        dayTotals.set(dayParts.date, { minutes: segMinutes, count: 1 });
      }
    }
  }

  const perDay: ProposalDayLoad[] = [...dayTotals.entries()]
    .sort(([leftDate], [rightDate]) => leftDate.localeCompare(rightDate))
    .map(([date, stats]) => ({
      date,
      minutes: stats.minutes,
      count: stats.count,
    }));

  const overlaps: ProposalDraftOverlap[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const left = entries[i];
    for (let j = i + 1; j < entries.length; j += 1) {
      const right = entries[j];
      const overlapStart = Math.max(left.start, right.start);
      const overlapEnd = Math.min(left.end, right.end);
      if (overlapStart < overlapEnd) {
        const startParts = formatShanghaiDateTime(overlapStart);
        overlaps.push({
          leftIndex: left.index,
          rightIndex: right.index,
          leftTitle: left.title,
          rightTitle: right.title,
          date: startParts ? startParts.date : left.startDate,
          overlapMinutes: Math.round((overlapEnd - overlapStart) / MINUTE_MS),
        });
      }
    }
  }

  return { totalMinutes, perDay, overlaps };
}

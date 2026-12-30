import type { TrainingDay } from '../../shared/contracts/training-day';
import { nutritionForDay, nutritionRules, nutritionSuggestion } from '../nutrition/index';
import { shanghaiClock } from '../../shared/time/clock';
import type { ScheduleBlock } from '../calendar/index';

import type { Nutrients, BodyProfile } from '../nutrition/index';
export type { Nutrients, BodyProfile } from '../nutrition/index';
export type WorkoutStatus = 'planned' | 'completed' | 'partial' | 'skipped';
export type TrainingMode = 'full' | 'short' | 'minimum';
export type WorkoutSet = { reps: number; weight: number; rpe?: number };
export type WorkoutExercise = {
  id: string;
  name: string;
  order: number;
  targetSets: number;
  minReps: number;
  maxReps: number;
  targetWeight: number;
  targetRPE: number;
  targetRIR?: number;
  restSeconds: number;
  sets: WorkoutSet[];
  done: boolean;
};
// Retain legacy fields so old backups and schedule integrations remain readable.
export type WorkoutSession = {
  recordKind?: 'actual';
  createdAt?: string;
  updatedAt?: string;
  distanceKm?: number;
  // Preserve the original plan when its single session is recorded after the fact.
  plannedSession?: Omit<WorkoutSession, 'plannedSession'>;
  id: string;
  title: string;
  date: string;
  startTime: string;
  duration: number;
  exercises: string;
  completed: boolean;
  scheduleEventId?: string;
  status?: WorkoutStatus;
  actualDuration?: number;
  workoutType?: string;
  intensity?: 'low' | 'moderate' | 'high';
  mode?: TrainingMode;
  exerciseEntries?: WorkoutExercise[];
  fullPlan?: { duration: number; exercises: WorkoutExercise[] };
  completionPercent?: number;
  fatigue?: number;
  soreness?: number;
  difficulty?: number;
  notes?: string;
  rawLog?: string;
  startedAt?: string;
};
export type RecoveryLog = {
  date: string;
  sleep?: number;
  fatigue?: number;
  soreness?: number;
};
export type CoachPreferences = {
  goal: string;
  duration: number;
  weeklyFrequency: number;
  equipment: string;
  preferred: string;
  disliked: string;
  limitations: string;
  preferredTime: string;
  dynamicNutrition: boolean;
  shareHealth: boolean;
};
export type HealthData = {
  version: 1;
  preferences: CoachPreferences;
  recovery: RecoveryLog[];
  advice: { date: string; text: string; source: string }[];
};
export const HEALTH_RULES = {
  recovery: {
    shortSleep: 6,
    goodSleep: 7,
    highFatigue: 4,
    highSoreness: 4,
    consecutiveDays: 3,
    highMinutes: 180,
    poorPoints: 3,
    weights: { sleep: 2, fatigue: 2, soreness: 2, load: 1, streak: 1 },
  },
  progression: {
    increment: 2.5,
    maxIncrease: 0.05,
    reduction: 0.1,
    repeatedMisses: 2,
    easyRPE: 8,
  },
  nutrition: nutritionRules,
  training: {
    dayStart: '07:00',
    dayEnd: '22:00',
    buffer: 10,
    short: 30,
    minimum: 12,
    maxMinutes: 120,
    maxExercises: 10,
    maxSets: 8,
    maxReps: 50,
    maxWeight: 300,
  },
};
export const defaultHealth: HealthData = {
  version: 1,
  preferences: {
    goal: '建立规律',
    duration: 45,
    weeklyFrequency: 3,
    equipment: '徒手',
    preferred: '',
    disliked: '',
    limitations: '',
    preferredTime: '18:00',
    dynamicNutrition: true,
    shareHealth: false,
  },
  recovery: [],
  advice: [],
};
export const statusLabel: Record<WorkoutStatus, string> = {
  planned: '待训练',
  completed: '已完成',
  partial: '部分完成',
  skipped: '已跳过',
};
export const recoveryLabel = { good: '良好', normal: '一般', poor: '需恢复' };
export const toMinutes = (time: string) =>
  Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export const toTime = (minutes: number) =>
  `${Math.floor(minutes / 60)
    .toString()
    .padStart(2, '0')}:${(minutes % 60).toString().padStart(2, '0')}`;
export const shiftDate = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000)
    .toISOString()
    .slice(0, 10);
export const validDate = (date: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
  new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
export const workoutStatus = (workout: WorkoutSession): WorkoutStatus =>
  workout.status || (workout.completed ? 'completed' : 'planned');
export const exerciseKey = (name: string) =>
  name.trim().toLowerCase().replace(/\s/g, '');
export const exercise = (name: string, order = 0): WorkoutExercise => ({
  id: `exercise-${order}-${name}`,
  name,
  order,
  targetSets: 2,
  minReps: 8,
  maxReps: 10,
  targetWeight: 0,
  targetRPE: 7,
  restSeconds: 90,
  sets: [],
  done: false,
});
export function normalizeWorkout(workout: WorkoutSession): WorkoutSession {
  if (workout.status && Array.isArray(workout.exerciseEntries)) return workout;
  return {
    ...workout,
    status: workoutStatus(workout),
    mode: workout.mode || 'full',
    workoutType: workout.workoutType || '综合',
    intensity: workout.intensity || 'moderate',
    exerciseEntries:
      workout.exerciseEntries ||
      (workout.exercises || '')
        .split(/[、，,\n]/)
        .filter(Boolean)
        .map((name, order) => exercise(name.trim(), order)),
  };
}
export function normalizeHealth(input: unknown): HealthData {
  if (!input || typeof input !== 'object')
    return structuredClone(defaultHealth);
  const data = input as Partial<HealthData>;
  const preferences = { ...defaultHealth.preferences, ...data.preferences };
  preferences.duration = Math.round(
    Math.max(12, Math.min(120, Number(preferences.duration) || 45)),
  );
  preferences.weeklyFrequency = Math.round(
    Math.max(1, Math.min(7, Number(preferences.weeklyFrequency) || 3)),
  );
  for (const key of [
    'goal',
    'equipment',
    'preferred',
    'disliked',
    'limitations',
    'preferredTime',
  ] as const)
    preferences[key] =
      typeof preferences[key] === 'string'
        ? preferences[key].slice(0, 400)
        : defaultHealth.preferences[key];
  preferences.shareHealth = preferences.shareHealth === true;
  preferences.dynamicNutrition = preferences.dynamicNutrition === true;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(preferences.preferredTime))
    preferences.preferredTime = defaultHealth.preferences.preferredTime;
  const recovery = Array.isArray(data.recovery)
    ? data.recovery
        .filter((item) => item && validDate(item.date))
        .slice(-730)
        .map((item) => ({
          date: item.date,
          sleep:
            Number.isFinite(item.sleep) && item.sleep! >= 0 && item.sleep! <= 24
              ? item.sleep
              : undefined,
          fatigue:
            Number.isInteger(item.fatigue) &&
            item.fatigue! >= 1 &&
            item.fatigue! <= 5
              ? item.fatigue
              : undefined,
          soreness:
            Number.isInteger(item.soreness) &&
            item.soreness! >= 1 &&
            item.soreness! <= 5
              ? item.soreness
              : undefined,
        }))
    : [];
  return {
    version: 1,
    preferences,
    recovery,
    advice: Array.isArray(data.advice)
      ? data.advice
          .filter(
            (item) =>
              item && validDate(item.date) && typeof item.text === 'string',
          )
          .slice(-100)
          .map((item) => ({
            date: item.date,
            text: item.text.slice(0, 3000),
            source: item.source === 'AI' ? 'AI' : '本地',
          }))
      : [],
  };
}

// Only legacy completed flags are migrated. Once status exists, the calendar can
// explicitly reopen a completed workout without the migration undoing that action.
export function migrateLegacyWorkoutEvents<
  T extends { id: string; completed?: boolean },
>(events: T[], workouts: WorkoutSession[]): T[] {
  const completed = new Set(
    workouts
      .filter((item) => !item.status && item.completed)
      .map((item) => item.scheduleEventId),
  );
  return events.map((event) =>
    completed.has(event.id) && !event.completed
      ? { ...event, completed: true }
      : event,
  );
}

export function validateWorkout(workout: WorkoutSession): string {
  const rules = HEALTH_RULES.training;
  const within = (value: number, min: number, max: number, integer = false) =>
    Number.isFinite(value) &&
    value >= min &&
    value <= max &&
    (!integer || Number.isInteger(value));
  if (workout.distanceKm !== undefined && !within(workout.distanceKm, 0, 1000)) return '距离应为 0–1000 公里';
  if ((workout.notes?.length || 0) > 10000 || workout.exercises.length > 10000) return '训练内容或备注过长';
  if (
    !workout.title.trim() ||
    workout.title.length > 200 ||
    !validDate(workout.date) ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(workout.startTime) ||
    !within(workout.duration, 1, 360, true)
  )
    return '请填写训练名称、有效日期、时间和时长';
  const validEntries = (entries: WorkoutExercise[]) =>
    entries.length <= rules.maxExercises &&
    entries.every(
      (entry) =>
        entry.name.trim() &&
        entry.name.length <= 80 &&
        within(entry.targetSets, 1, rules.maxSets, true) &&
        within(entry.minReps, 1, rules.maxReps, true) &&
        within(entry.maxReps, entry.minReps, rules.maxReps, true) &&
        within(entry.targetWeight, 0, rules.maxWeight) &&
        within(entry.targetRPE, 1, 10) &&
        (entry.targetRIR === undefined || within(entry.targetRIR, 0, 10)) &&
        within(entry.restSeconds, 0, 600, true) &&
        entry.sets.length <= rules.maxSets &&
        entry.sets.every(
          (set) =>
            within(set.reps, 0, rules.maxReps, true) &&
            within(set.weight, 0, rules.maxWeight) &&
            (set.rpe === undefined || within(set.rpe, 1, 10)),
        ),
    );
  if (
    !validEntries(workout.exerciseEntries || []) ||
    (workout.fullPlan &&
      (!within(workout.fullPlan.duration, 1, 360, true) ||
        !validEntries(workout.fullPlan.exercises)))
  )
    return '请检查动作目标和每组数据范围';
  if (
    workout.actualDuration !== undefined &&
    !within(workout.actualDuration, 0, 360)
  )
    return '实际时长应为0–360分钟';
  if (
    [workout.fatigue, workout.soreness, workout.difficulty].some(
      (value) => value !== undefined && !within(value, 1, 5, true),
    )
  )
    return '反馈范围为1–5';
  return '';
}
export function recoveryState(
  date: string,
  logs: RecoveryLog[],
  workouts: WorkoutSession[],
) {
  const log = logs.find((item) => item.date === date);
  const recent = workouts
    .filter(
      (item) =>
        item.date >= shiftDate(date, -3) &&
        item.date <= date &&
        ['completed', 'partial'].includes(workoutStatus(item)),
    )
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime),
    );
  const rules = HEALTH_RULES.recovery;
  const reasons: string[] = [];
  let points = 0;
  const fatigue = log?.fatigue ?? recent.at(-1)?.fatigue;
  const soreness = log?.soreness ?? recent.at(-1)?.soreness;
  if (log?.sleep !== undefined && log.sleep < rules.shortSleep) {
    points += rules.weights.sleep;
    reasons.push('昨晚睡眠偏短');
  }
  if (fatigue !== undefined && fatigue >= rules.highFatigue) {
    points += rules.weights.fatigue;
    reasons.push('自评疲劳较高');
  }
  if (soreness !== undefined && soreness >= rules.highSoreness) {
    points += rules.weights.soreness;
    reasons.push('自评酸痛较高');
  }
  if (
    recent.reduce(
      (sum, item) => sum + (item.actualDuration ?? item.duration),
      0,
    ) >= rules.highMinutes
  ) {
    points += rules.weights.load;
    reasons.push('近期训练量较多');
  }
  if (
    Array.from({ length: rules.consecutiveDays }, (_, i) =>
      shiftDate(date, -i - 1),
    ).every((day) => recent.some((item) => item.date === day))
  ) {
    points += rules.weights.streak;
    reasons.push('已连续多日训练');
  }
  const hasInput =
    log?.sleep !== undefined || fatigue !== undefined || soreness !== undefined;
  const status: 'good' | 'normal' | 'poor' =
    points >= rules.poorPoints
      ? 'poor'
      : points === 0 &&
          hasInput &&
          (log?.sleep ?? 0) >= rules.goodSleep &&
          (fatigue ?? 3) <= 2 &&
          (soreness ?? 3) <= 2
        ? 'good'
        : 'normal';
  return {
    status,
    reasons: reasons.length
      ? reasons
      : [hasInput ? '按自评维持适度训练' : '恢复数据不足，先采用保守安排'],
    log,
    fatigue,
    soreness,
  };
}
export function progression(
  target: WorkoutExercise,
  history: WorkoutSession[],
) {
  const performances = [...history]
    .filter((item) => ['completed', 'partial'].includes(workoutStatus(item)))
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) || b.startTime.localeCompare(a.startTime),
    )
    .flatMap(
      (item) =>
        item.exerciseEntries?.filter(
          (entry) =>
            exerciseKey(entry.name) === exerciseKey(target.name) &&
            entry.sets.length,
        ) || [],
    );
  const recent = performances[0];
  if (!recent)
    return {
      weight: target.targetWeight,
      action: 'maintain' as const,
      reason: '暂无实际表现，先熟悉动作；重量按能力手动选择',
    };
  const weight = recent.sets[0].weight;
  const step = 0.5;
  const roundStep = (value: number) => Math.round(value * 2) / 2;
  const floorStep = (value: number) => Math.floor(value * 2) / 2;
  const prevStep = (value: number) => Math.ceil(value * 2 - 1) / 2;
  const misses = (entry: WorkoutExercise) =>
    entry.sets.length < entry.targetSets ||
    entry.sets
      .slice(0, entry.targetSets)
      .some((set) => set.reps < entry.minReps);
  if (
    performances.length >= HEALTH_RULES.progression.repeatedMisses &&
    performances.slice(0, HEALTH_RULES.progression.repeatedMisses).every(misses)
  )
    return {
      weight:
        weight > 0
          ? Math.max(
              Math.min(weight, step),
              Math.min(
                prevStep(weight),
                roundStep(weight * (1 - HEALTH_RULES.progression.reduction)),
              ),
            )
          : weight,
      action: 'reduce' as const,
      reason: '连续两次未达最低目标，建议减量或减重约10%，也可调整动作',
    };
  if (
    weight > 0 &&
    recent.sets.length >= recent.targetSets &&
    recent.sets
      .slice(0, recent.targetSets)
      .every(
        (set) =>
          set.reps >= recent.maxReps &&
          set.weight === weight &&
          set.rpe !== undefined &&
          set.rpe <= HEALTH_RULES.progression.easyRPE,
      )
  ) {
    const maxWeight =
      weight +
      Math.min(
        HEALTH_RULES.progression.increment,
        weight * HEALTH_RULES.progression.maxIncrease,
      );
    const nextWeight = floorStep(maxWeight);
    if (nextWeight > weight)
      return {
        weight: nextWeight,
        action: 'increase' as const,
        reason: '各组达到次数上限且主观用力可控，下次可小幅加重',
      };
    return {
      weight,
      action: 'maintain' as const,
      reason: `各组达到次数上限且主观用力可控，但按 ${step}kg 步进会超过单次 ${Math.round(HEALTH_RULES.progression.maxIncrease * 100)}% 加重上限，暂维持当前重量；如需微调请手动确认`,
    };
  }
  return {
    weight,
    action: 'maintain' as const,
    reason: '保持重量，先完成所有组的最低次数；不要求每次加重',
  };
}
export type FreeWindow = {
  date: string;
  startTime: string;
  endTime: string;
  minutes: number;
};
export function availableWindows(
  date: string,
  blocks: ScheduleBlock[],
  now = new Date(),
  minimum: number = HEALTH_RULES.training.minimum,
  excludeId?: string,
): FreeWindow[] {
  if (!validDate(date)) return [];
  const clock = shanghaiClock(now);
  if (date < clock.date) return [];
  let cursor = Math.max(
    toMinutes(HEALTH_RULES.training.dayStart),
    date === clock.date ? Math.ceil((toMinutes(clock.time) + 1) / 5) * 5 : 0,
  );
  const end = toMinutes(HEALTH_RULES.training.dayEnd);
  const occupied = blocks
    .filter(
      (item) => item.date === date && !item.completed && item.id !== excludeId,
    )
    .map((item) => ({
      start: Math.max(
        0,
        toMinutes(item.startTime) - HEALTH_RULES.training.buffer,
      ),
      end: toMinutes(item.endTime) + HEALTH_RULES.training.buffer,
    }))
    .filter((item) => Number.isFinite(item.start + item.end))
    .sort((a, b) => a.start - b.start);
  const windows: FreeWindow[] = [];
  for (const item of [...occupied, { start: end, end }]) {
    const stop = Math.min(end, item.start);
    if (stop - cursor >= minimum)
      windows.push({
        date,
        startTime: toTime(cursor),
        endTime: toTime(stop),
        minutes: stop - cursor,
      });
    cursor = Math.max(cursor, item.end);
  }
  return windows;
}
function nextTraining(workouts: WorkoutSession[], now: Date) {
  const clock = shanghaiClock(now);
  const minute = toMinutes(clock.time);
  return workouts.filter(item => workoutStatus(item) === 'planned' &&
      (item.date > clock.date || (item.date === clock.date && toMinutes(item.startTime) + item.duration > minute)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))[0];
}

export function trainingDaySummary(workouts: WorkoutSession[], preferences: Pick<CoachPreferences, 'dynamicNutrition'>, now = new Date()): TrainingDay {
  const trained = workouts.some(
    (item) =>
      workoutStatus(item) !== 'skipped' &&
      (workoutStatus(item) !== 'partial' ||
        (item.completionPercent || 0) >= 75) &&
      (workoutStatus(item) === 'planned'
        ? item.duration
        : (item.actualDuration ?? item.duration)) >=
        HEALTH_RULES.nutrition.minimumMinutes &&
      item.intensity === 'high',
  );
  const next = nextTraining(workouts, now);
  const gap = next
    ? Math.max(0, Math.ceil((Date.parse(`${next.date}T${next.startTime}:00+08:00`) - now.getTime()) / 60000))
    : undefined;
  return { qualifyingHighIntensity: trained, dynamicNutrition: preferences.dynamicNutrition,
    completed: workouts.filter(item => ['completed', 'partial'].includes(workoutStatus(item))).length,
    hasPlan: Boolean(next), minutesUntilPlan: gap };
}
export function adjustNutrition(base: Nutrients, workouts: WorkoutSession[], preferences: CoachPreferences, profile: Pick<BodyProfile, 'eligible' | 'age' | 'activity'>) {
  return nutritionSuggestion(base, profile, trainingDaySummary(workouts, preferences));
}
export function dailyHealth(
  date: string,
  base: Nutrients,
  meals: (Nutrients & { date: string; id?: string })[],
  workouts: WorkoutSession[],
  health: HealthData,
  profile: Pick<BodyProfile, 'eligible' | 'age' | 'activity'>,
  now = new Date(),
) {
  const today = workouts.filter((item) => item.date === date);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  const monday = shiftDate(date, 1 - weekday);
  const summary = nutritionForDay(date, base, meals, profile, trainingDaySummary(today, health.preferences, now));
  const next = nextTraining(today, now);
  return {
    date,
    base,
    ...summary,
    workouts: today,
    next,
    recovery: recoveryState(date, health.recovery, workouts),
    weekCount: workouts.filter(
      (item) =>
        item.date >= monday &&
        item.date <= date &&
        ['completed', 'partial'].includes(workoutStatus(item)),
    ).length,
    completed: today.filter((item) =>
      ['completed', 'partial'].includes(workoutStatus(item)),
    ).length,
    advice: health.advice.filter((item) => item.date === date).at(-1),
  };
}
export function modeExercises(entries: WorkoutExercise[], mode: TrainingMode) {
  return entries
    .slice(0, mode === 'minimum' ? 1 : mode === 'short' ? 2 : entries.length)
    .map((entry, order) => ({
      ...entry,
      order,
      targetSets:
        mode === 'minimum' ? Math.min(2, entry.targetSets) : entry.targetSets,
    }));
}
export function switchWorkoutMode(
  workout: WorkoutSession,
  mode: TrainingMode,
): WorkoutSession {
  if (workout.exerciseEntries?.some((entry) => entry.sets.length > 0))
    return workout;
  const fullPlan =
    workout.mode === 'full' || !workout.fullPlan
      ? { duration: workout.duration, exercises: workout.exerciseEntries || [] }
      : workout.fullPlan;
  return {
    ...workout,
    fullPlan,
    mode,
    duration:
      mode === 'full'
        ? fullPlan.duration
        : Math.min(
            fullPlan.duration,
            mode === 'short'
              ? HEALTH_RULES.training.short
              : HEALTH_RULES.training.minimum,
          ),
    exerciseEntries: modeExercises(fullPlan.exercises, mode),
  };
}

export function finishWorkout(
  workout: WorkoutSession,
  feedback: {
    percent: number;
    actualDuration: number;
    fatigue?: number;
    soreness?: number;
    difficulty?: number;
    notes?: string;
  },
): WorkoutSession {
  if (
    ![0, 50, 75, 100].includes(feedback.percent) ||
    !Number.isFinite(feedback.actualDuration) ||
    feedback.actualDuration < 0 ||
    feedback.actualDuration > 360
  )
    throw new Error('请检查完成度和实际时长');
  for (const value of [
    feedback.fatigue,
    feedback.soreness,
    feedback.difficulty,
  ])
    if (
      value !== undefined &&
      (!Number.isInteger(value) || value < 1 || value > 5)
    )
      throw new Error('反馈范围为1–5');
  return {
    ...workout,
    status:
      feedback.percent === 0
        ? 'skipped'
        : feedback.percent === 100
          ? 'completed'
          : 'partial',
    completed: feedback.percent === 100,
    completionPercent: feedback.percent,
    actualDuration: feedback.actualDuration,
    fatigue: feedback.fatigue,
    soreness: feedback.soreness,
    difficulty: feedback.difficulty,
    notes: feedback.notes,
  };
}
export function reconcileWorkouts(
  workouts: WorkoutSession[],
  events: ScheduleBlock[],
) {
  return workouts.map((raw) => {
    const workout = normalizeWorkout(raw);
    // Calendar edits/completion cannot rewrite confirmed observations.
    if (!workout.scheduleEventId) return workout;
    const event = events.find((item) => item.id === workout.scheduleEventId);
    if (!event) return { ...workout, scheduleEventId: undefined,
      ...(workout.plannedSession ? { plannedSession: { ...workout.plannedSession, scheduleEventId: undefined } } : {}) };
    if (workout.recordKind === 'actual' || ['completed', 'partial'].includes(workoutStatus(workout))) return workout;
    // A calendar checkbox is not evidence of performed exercise.
    const status = workoutStatus(workout);
    return {
      ...workout,
      date: event.date,
      startTime: event.startTime,
      duration: toMinutes(event.endTime) - toMinutes(event.startTime),
      title: event.title.replace(/^健身\s*·\s*/, ''),
      status,
      completed: status === 'completed',
    };
  });
}

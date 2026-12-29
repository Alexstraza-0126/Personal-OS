import type { MealRecord, Nutrients, NutritionGoals } from './contracts';

export type MealSlot = MealRecord['meal'];

export const MEAL_SLOTS: readonly MealSlot[] = ['早餐', '午餐', '晚餐', '加餐'] as const;

export type DailyNutritionBucket = {
  date: string;
  recorded: boolean;
  mealCount: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  withinCalorieBand: boolean | null;
  meetingProtein: boolean | null;
};

export type MacroEnergyShare = {
  proteinPct: number | null;
  carbsPct: number | null;
  fatPct: number | null;
  totalMacroCalories: number;
};

export type MealSlotSummary = {
  meal: MealSlot;
  mealCount: number;
  calories: number;
  calorieSharePct: number | null;
};

export type NutritionAdherence = {
  daysWithinCalorieBand: number;
  daysMeetingProtein: number;
  calorieBandEvaluated: boolean;
  proteinTargetEvaluated: boolean;
  calorieBandRatePct: number | null;
  proteinTargetRatePct: number | null;
};

export type NutritionTrendsResult = {
  startDate: string;
  endDate: string;
  windowDays: number;
  recordedDays: number;
  unrecordedDays: number;
  totalMeals: number;
  totals: Nutrients;
  avgCalories: number | null;
  avgProtein: number | null;
  avgCarbs: number | null;
  avgFat: number | null;
  macroEnergyShare: MacroEnergyShare;
  mealSlots: Record<MealSlot, MealSlotSummary>;
  adherence: NutritionAdherence;
  days: DailyNutritionBucket[];
};

const DAY_MS = 86_400_000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MEAL_SLOT_SET = new Set<string>(MEAL_SLOTS);
const EPSILON = 1e-9;

function parseStrictIsoDateUtc(date: string): number {
  if (typeof date !== 'string') {
    throw new Error('结束日期格式无效，需要 YYYY-MM-DD');
  }
  const match = ISO_DATE_PATTERN.exec(date);
  if (!match) {
    throw new Error('结束日期格式无效，需要 YYYY-MM-DD');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error('结束日期不是有效的日历日期');
  }
  return utcMs;
}

function formatUtcIsoDate(utcMs: number): string {
  const date = new Date(utcMs);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function finiteNonNegative(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function isMealSlot(value: unknown): value is MealSlot {
  return typeof value === 'string' && MEAL_SLOT_SET.has(value);
}

function deduplicateMealsKeepLatest(meals: readonly MealRecord[]): MealRecord[] {
  const latestById = new Map<string, MealRecord>();
  const unkeyed: MealRecord[] = [];
  for (const meal of meals) {
    if (!meal || typeof meal !== 'object') continue;
    if (typeof meal.id === 'string' && meal.id.length > 0) {
      latestById.set(meal.id, meal);
    } else {
      unkeyed.push(meal);
    }
  }
  return [...latestById.values(), ...unkeyed];
}

export function nutritionTrends(
  meals: readonly MealRecord[],
  goals: Pick<NutritionGoals, 'calories' | 'protein' | 'carbs' | 'fat'>,
  endDate: string,
  windowDays = 7,
): NutritionTrendsResult {
  const endUtcMs = parseStrictIsoDateUtc(endDate);
  if (
    typeof windowDays !== 'number' ||
    !Number.isInteger(windowDays) ||
    windowDays < 1 ||
    windowDays > 31
  ) {
    throw new Error('统计天数必须为 1 至 31 的整数');
  }
  if (!Array.isArray(meals)) {
    throw new Error('饮食记录列表无效');
  }

  const dates: string[] = [];
  const rawBuckets = new Map<
    string,
    { mealCount: number; calories: number; protein: number; carbs: number; fat: number }
  >();
  for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
    const date = formatUtcIsoDate(endUtcMs - offset * DAY_MS);
    dates.push(date);
    rawBuckets.set(date, { mealCount: 0, calories: 0, protein: 0, carbs: 0, fat: 0 });
  }

  const slotTotals: Record<MealSlot, { mealCount: number; calories: number }> = {
    早餐: { mealCount: 0, calories: 0 },
    午餐: { mealCount: 0, calories: 0 },
    晚餐: { mealCount: 0, calories: 0 },
    加餐: { mealCount: 0, calories: 0 },
  };

  let totalMeals = 0;
  let totalCalories = 0;
  let totalProtein = 0;
  let totalCarbs = 0;
  let totalFat = 0;
  let totalSlottedCalories = 0;

  for (const meal of deduplicateMealsKeepLatest(meals)) {
    const bucket = typeof meal.date === 'string' ? rawBuckets.get(meal.date) : undefined;
    if (!bucket) continue;

    const calories = finiteNonNegative(meal.calories);
    const protein = finiteNonNegative(meal.protein);
    const carbs = finiteNonNegative(meal.carbs);
    const fat = finiteNonNegative(meal.fat);

    bucket.mealCount += 1;
    bucket.calories += calories;
    bucket.protein += protein;
    bucket.carbs += carbs;
    bucket.fat += fat;

    totalMeals += 1;
    totalCalories += calories;
    totalProtein += protein;
    totalCarbs += carbs;
    totalFat += fat;

    if (isMealSlot(meal.meal)) {
      slotTotals[meal.meal].mealCount += 1;
      slotTotals[meal.meal].calories += calories;
      totalSlottedCalories += calories;
    }
  }

  const calorieGoal =
    goals && typeof goals.calories === 'number' && Number.isFinite(goals.calories) && goals.calories > 0
      ? goals.calories
      : null;
  const proteinGoal =
    goals && typeof goals.protein === 'number' && Number.isFinite(goals.protein) && goals.protein > 0
      ? goals.protein
      : null;

  let recordedDays = 0;
  let daysWithinCalorieBand = 0;
  let daysMeetingProtein = 0;

  const days: DailyNutritionBucket[] = dates.map((date) => {
    const raw = rawBuckets.get(date)!;
    const recorded = raw.mealCount > 0;
    let withinCalorieBand: boolean | null = null;
    let meetingProtein: boolean | null = null;

    if (recorded) {
      recordedDays += 1;
      if (calorieGoal !== null) {
        withinCalorieBand = Math.abs(raw.calories - calorieGoal) * 10 <= calorieGoal + EPSILON;
        if (withinCalorieBand) daysWithinCalorieBand += 1;
      }
      if (proteinGoal !== null) {
        meetingProtein = raw.protein * 5 + EPSILON >= proteinGoal * 4;
        if (meetingProtein) daysMeetingProtein += 1;
      }
    }

    return {
      date,
      recorded,
      mealCount: raw.mealCount,
      calories: round1(raw.calories),
      protein: round1(raw.protein),
      carbs: round1(raw.carbs),
      fat: round1(raw.fat),
      withinCalorieBand,
      meetingProtein,
    };
  });

  const unrecordedDays = windowDays - recordedDays;

  const proteinEnergy = totalProtein * 4;
  const carbsEnergy = totalCarbs * 4;
  const fatEnergy = totalFat * 9;
  const totalMacroEnergy = proteinEnergy + carbsEnergy + fatEnergy;

  const macroEnergyShare: MacroEnergyShare =
    totalMacroEnergy > 0
      ? {
          proteinPct: round1((proteinEnergy / totalMacroEnergy) * 100),
          carbsPct: round1((carbsEnergy / totalMacroEnergy) * 100),
          fatPct: round1((fatEnergy / totalMacroEnergy) * 100),
          totalMacroCalories: round1(totalMacroEnergy),
        }
      : {
          proteinPct: null,
          carbsPct: null,
          fatPct: null,
          totalMacroCalories: 0,
        };

  const mealSlots: Record<MealSlot, MealSlotSummary> = {
    早餐: {
      meal: '早餐',
      mealCount: slotTotals.早餐.mealCount,
      calories: round1(slotTotals.早餐.calories),
      calorieSharePct:
        totalSlottedCalories > 0 ? round1((slotTotals.早餐.calories / totalSlottedCalories) * 100) : null,
    },
    午餐: {
      meal: '午餐',
      mealCount: slotTotals.午餐.mealCount,
      calories: round1(slotTotals.午餐.calories),
      calorieSharePct:
        totalSlottedCalories > 0 ? round1((slotTotals.午餐.calories / totalSlottedCalories) * 100) : null,
    },
    晚餐: {
      meal: '晚餐',
      mealCount: slotTotals.晚餐.mealCount,
      calories: round1(slotTotals.晚餐.calories),
      calorieSharePct:
        totalSlottedCalories > 0 ? round1((slotTotals.晚餐.calories / totalSlottedCalories) * 100) : null,
    },
    加餐: {
      meal: '加餐',
      mealCount: slotTotals.加餐.mealCount,
      calories: round1(slotTotals.加餐.calories),
      calorieSharePct:
        totalSlottedCalories > 0 ? round1((slotTotals.加餐.calories / totalSlottedCalories) * 100) : null,
    },
  };

  return {
    startDate: dates[0]!,
    endDate: dates[dates.length - 1]!,
    windowDays,
    recordedDays,
    unrecordedDays,
    totalMeals,
    totals: {
      calories: round1(totalCalories),
      protein: round1(totalProtein),
      carbs: round1(totalCarbs),
      fat: round1(totalFat),
    },
    avgCalories: recordedDays > 0 ? Math.round(totalCalories / recordedDays) : null,
    avgProtein: recordedDays > 0 ? round1(totalProtein / recordedDays) : null,
    avgCarbs: recordedDays > 0 ? round1(totalCarbs / recordedDays) : null,
    avgFat: recordedDays > 0 ? round1(totalFat / recordedDays) : null,
    macroEnergyShare,
    mealSlots,
    adherence: {
      daysWithinCalorieBand,
      daysMeetingProtein,
      calorieBandEvaluated: calorieGoal !== null,
      proteinTargetEvaluated: proteinGoal !== null,
      calorieBandRatePct:
        calorieGoal !== null && recordedDays > 0
          ? round1((daysWithinCalorieBand / recordedDays) * 100)
          : null,
      proteinTargetRatePct:
        proteinGoal !== null && recordedDays > 0
          ? round1((daysMeetingProtein / recordedDays) * 100)
          : null,
    },
    days,
  };
}

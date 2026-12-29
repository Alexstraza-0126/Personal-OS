import type { TrainingDay } from '../../shared/contracts/training-day';
import type { Nutrients, BodyProfile } from './contracts';
export const nutritionRules = {
    extraCalories: 100,
    extraCarbs: 25,
    minimumMinutes: 45,
    activityAlreadyIncludesTraining: 1.55,
  };
const allowedSexes = new Set(['male', 'female']);
const allowedGoals = new Set(['maintain', 'lose', 'gain']);
const parseFiniteNumber = (value: unknown) => {
  if (typeof value !== 'string') return Number.NaN;
  const trimmed = value.trim();
  return trimmed === '' ? Number.NaN : Number(trimmed);
};
export function nutritionSuggestion(base: Nutrients, profile: Pick<BodyProfile, 'eligible' | 'age' | 'activity'>, training?: TrainingDay) {
  const age = parseFiniteNumber(profile.age);
  const eligible =
    profile.eligible && Number.isFinite(age) && age >= 18 && age <= 100;
  const activity = parseFiniteNumber(profile.activity);
  const validActivity = Number.isFinite(activity) && activity > 0;
  const enabled = Boolean(
    training?.qualifyingHighIntensity &&
    training?.dynamicNutrition &&
    eligible &&
    validActivity &&
    activity < nutritionRules.activityAlreadyIncludesTraining,
  );
  return {
    targets: {
      ...base,
      calories:
        base.calories + (enabled ? nutritionRules.extraCalories : 0),
      carbs: base.carbs + (enabled ? nutritionRules.extraCarbs : 0),
    },
    reason: enabled
      ? '较长高强度训练日：在基础目标上增加100 kcal / 25g碳水，不抵扣运动消耗'
      : !training?.dynamicNutrition
        ? '动态调整已关闭，采用基础目标'
        : !eligible
          ? '未确认成人适用范围，保留基础目标'
          : !validActivity
            ? '活动系数无效，保留基础目标'
            : activity >= nutritionRules.activityAlreadyIncludesTraining
              ? '基础活动系数已包含规律训练，不重复增加目标'
              : '今日保留基础营养目标；跳过或低完成度训练不加量',
    adjusted: enabled,
  };
}
export function nutritionForDay(date: string, base: Nutrients, meals: (Nutrients & {date: string; id?: string})[], profile: Pick<BodyProfile, 'eligible' | 'age' | 'activity'>, training?: TrainingDay) {
  const dayMeals = meals.filter((item, index) => item.date === date && (!item.id || meals.findIndex(other => other.id === item.id) === index));
  const consumption = dayMeals
    .reduce(
      (sum, meal) => ({
        calories: sum.calories + meal.calories,
        protein: sum.protein + meal.protein,
        carbs: sum.carbs + meal.carbs,
        fat: sum.fat + meal.fat,
      }),
      { calories: 0, protein: 0, carbs: 0, fat: 0 },
    );
  const suggestion = nutritionSuggestion(base, profile, training);
  const nutrition = { ...suggestion, targets: base, adjusted: false, suggestedTargets: suggestion.targets,
    reason: suggestion.adjusted ? `建议参考：${suggestion.reason}。尚未应用；每日目标保持不变` : suggestion.reason };
  const mealAdvice = training?.completed
    ? '训练后按正常餐次补充碳水与蛋白质，不必追赶“30分钟窗口”。'
    : training?.minutesUntilPlan !== undefined && training.minutesUntilPlan > 120
      ? '距离训练尚早，可以正常安排一餐，按胃口和耐受程度调整。'
      : training?.minutesUntilPlan !== undefined && training.minutesUntilPlan >= 30
        ? '训练前若饥饿，可少量补充易消化碳水，如香蕉或面包。'
        : training?.hasPlan
          ? '临近训练避免强行吃大餐；按饥饿、口渴和实际状态调整。'
          : '按正常餐次进食；缺少记录不等于实际没有吃饭。';
  return { nutrition, consumed: consumption, mealCount: dayMeals.length, mealAdvice };
}

export type MacroSplit = {
  proteinPct: number;
  carbsPct: number;
  fatPct: number;
};

export type MacroSplitPresetId = 'balanced' | 'high_protein' | 'low_carb';

export type MacroSplitPreset = MacroSplit & {
  id: MacroSplitPresetId;
  label: string;
};

export const MACRO_SPLIT_BOUNDS = {
  proteinPct: { min: 10, max: 45 },
  carbsPct: { min: 15, max: 70 },
  fatPct: { min: 15, max: 50 },
} as const;

export const MACRO_SPLIT_PRESETS: Readonly<Record<MacroSplitPresetId, Readonly<MacroSplitPreset>>> = {
  balanced: {
    id: 'balanced',
    label: '均衡',
    proteinPct: 20,
    carbsPct: 50,
    fatPct: 30,
  },
  high_protein: {
    id: 'high_protein',
    label: '高蛋白',
    proteinPct: 30,
    carbsPct: 45,
    fatPct: 25,
  },
  low_carb: {
    id: 'low_carb',
    label: '控碳',
    proteinPct: 25,
    carbsPct: 35,
    fatPct: 40,
  },
};

const DEFAULT_MACRO_SPLIT: MacroSplit = {
  proteinPct: MACRO_SPLIT_PRESETS.balanced.proteinPct,
  carbsPct: MACRO_SPLIT_PRESETS.balanced.carbsPct,
  fatPct: MACRO_SPLIT_PRESETS.balanced.fatPct,
};

export function validateMacroSplit(split: MacroSplit): MacroSplit {
  if (!split || typeof split !== 'object') {
    throw new Error('宏量营养素比例无效');
  }
  const { proteinPct, carbsPct, fatPct } = split;
  if (
    typeof proteinPct !== 'number' ||
    typeof carbsPct !== 'number' ||
    typeof fatPct !== 'number' ||
    !Number.isFinite(proteinPct) ||
    !Number.isFinite(carbsPct) ||
    !Number.isFinite(fatPct) ||
    !Number.isInteger(proteinPct) ||
    !Number.isInteger(carbsPct) ||
    !Number.isInteger(fatPct)
  ) {
    throw new Error('蛋白质、碳水和脂肪比例必须为整数百分比');
  }
  if (proteinPct < MACRO_SPLIT_BOUNDS.proteinPct.min || proteinPct > MACRO_SPLIT_BOUNDS.proteinPct.max) {
    throw new Error(`蛋白质比例需在 ${MACRO_SPLIT_BOUNDS.proteinPct.min}%–${MACRO_SPLIT_BOUNDS.proteinPct.max}% 之间`);
  }
  if (carbsPct < MACRO_SPLIT_BOUNDS.carbsPct.min || carbsPct > MACRO_SPLIT_BOUNDS.carbsPct.max) {
    throw new Error(`碳水比例需在 ${MACRO_SPLIT_BOUNDS.carbsPct.min}%–${MACRO_SPLIT_BOUNDS.carbsPct.max}% 之间`);
  }
  if (fatPct < MACRO_SPLIT_BOUNDS.fatPct.min || fatPct > MACRO_SPLIT_BOUNDS.fatPct.max) {
    throw new Error(`脂肪比例需在 ${MACRO_SPLIT_BOUNDS.fatPct.min}%–${MACRO_SPLIT_BOUNDS.fatPct.max}% 之间`);
  }
  const sum = proteinPct + carbsPct + fatPct;
  if (sum !== 100) {
    throw new Error(`三项宏量营养素比例之和必须等于 100%（当前为 ${sum}%）`);
  }
  return { proteinPct, carbsPct, fatPct };
}

export function estimateBodyTargets(bodyProfile: BodyProfile, macroSplit?: MacroSplit) {
  const age = parseFiniteNumber(bodyProfile.age), height = parseFiniteNumber(bodyProfile.height), weight = parseFiniteNumber(bodyProfile.weight), activity = parseFiniteNumber(bodyProfile.activity);
  if (
    !bodyProfile.eligible ||
    ![age, height, weight, activity].every(Number.isFinite) ||
    age < 18 || age > 100 ||
    height < 120 || height > 230 ||
    weight < 35 || weight > 250 ||
    activity < 1 || activity > 2.5 ||
    !allowedSexes.has(bodyProfile.sex) ||
    !allowedGoals.has(bodyProfile.goal)
  ) throw new Error('请填写有效的成人身体数据，并确认适用范围');
  const bmi = weight / (height / 100) ** 2;
  if (bodyProfile.goal === 'lose' && bmi < 18.5) throw new Error('当前体重偏低，不生成减脂目标，请咨询专业人员');
  const split = macroSplit === undefined ? DEFAULT_MACRO_SPLIT : validateMacroSplit(macroSplit);
  const resting = 10 * weight + 6.25 * height - 5 * age + (bodyProfile.sex === 'male' ? 5 : -161);
  const calories = Math.round(resting * activity * (bodyProfile.goal === 'lose' ? .9 : bodyProfile.goal === 'gain' ? 1.1 : 1));
  return {
    targets: {
      calories,
      protein: Math.round(calories * (split.proteinPct / 100) / 4),
      carbs: Math.round(calories * (split.carbsPct / 100) / 4),
      fat: Math.round(calories * (split.fatPct / 100) / 9),
    },
    basis: `静息消耗约 ${Math.round(resting)} kcal × 活动系数 ${activity}；目标调整 ${bodyProfile.goal === 'lose' ? '−10%' : bodyProfile.goal === 'gain' ? '+10%' : '0%'}。宏量营养素采用可调整的能量分配：蛋白质 ${split.proteinPct}%、碳水 ${split.carbsPct}%、脂肪 ${split.fatPct}%。`,
  };
}

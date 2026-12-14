import type { TrainingDay } from '../../shared/contracts/training-day';
import type { Nutrients, BodyProfile } from './contracts';
export const nutritionRules = {
    extraCalories: 100,
    extraCarbs: 25,
    minimumMinutes: 45,
    activityAlreadyIncludesTraining: 1.55,
  };
export function nutritionSuggestion(base: Nutrients, profile: Pick<BodyProfile, 'eligible' | 'age' | 'activity'>, training?: TrainingDay) {
  const eligible =
    profile.eligible && Number(profile.age) >= 18 && Number(profile.age) <= 100;
  const enabled =
    training?.qualifyingHighIntensity &&
    training?.dynamicNutrition &&
    eligible &&
    Number(profile.activity) <
      nutritionRules.activityAlreadyIncludesTraining;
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
          : Number(profile.activity) >=
              nutritionRules.activityAlreadyIncludesTraining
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

export function estimateBodyTargets(bodyProfile: BodyProfile) {
  const age = Number(bodyProfile.age), height = Number(bodyProfile.height), weight = Number(bodyProfile.weight), activity = Number(bodyProfile.activity);
  if (!bodyProfile.eligible || !Number.isFinite(age + height + weight + activity) || age < 18 || age > 100 || height < 120 || height > 230 || weight < 35 || weight > 250) throw new Error('请填写有效的成人身体数据，并确认适用范围');
  const bmi = weight / (height / 100) ** 2;
  if (bodyProfile.goal === 'lose' && bmi < 18.5) throw new Error('当前体重偏低，不生成减脂目标，请咨询专业人员');
  const resting = 10 * weight + 6.25 * height - 5 * age + (bodyProfile.sex === 'male' ? 5 : -161);
  const calories = Math.round(resting * activity * (bodyProfile.goal === 'lose' ? .9 : bodyProfile.goal === 'gain' ? 1.1 : 1));
  return { targets: { calories, protein: Math.round(calories * .2 / 4), carbs: Math.round(calories * .5 / 4), fat: Math.round(calories * .3 / 9) }, basis: `静息消耗约 ${Math.round(resting)} kcal × 活动系数 ${activity}；目标调整 ${bodyProfile.goal === 'lose' ? '−10%' : bodyProfile.goal === 'gain' ? '+10%' : '0%'}。宏量营养素采用可调整的能量分配：蛋白质 20%、碳水 50%、脂肪 30%。` };
}

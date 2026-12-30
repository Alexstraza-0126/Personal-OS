import type { MealRecord, NutritionGoals } from './contracts';

export function mealQuestion(meals: MealRecord[], goals: NutritionGoals, training = '', includeTraining = false) {
  const details = meals.map(meal =>
    `${meal.meal}${meal.foods}，${meal.calories}千卡，蛋白质${meal.protein}克，碳水${meal.carbs}克，脂肪${meal.fat}克`
  ).join('；');
  return `根据我今天已记录的饮食给出简洁、非医疗性质的下一餐建议：${details || '尚无记录'}。` +
    (includeTraining ? training : '') +
    `我的每日目标是${goals.calories}千卡、蛋白质${goals.protein}克、碳水${goals.carbs}克、脂肪${goals.fat}克。`;
}

import type { MealRecord } from './contracts';

export function correctMeal(meals: MealRecord[], initial: MealRecord, changes: Omit<MealRecord, 'id'>) {
  const index = meals.findIndex(item => item.id === initial.id);
  if (index < 0 || JSON.stringify(meals[index]) !== JSON.stringify(initial)) {
    throw new Error('原餐次已变化，请取消编辑后重新核对');
  }
  if (!changes.foods.trim() || !changes.date ||
      ![changes.calories, changes.protein, changes.carbs, changes.fat].every(value => Number.isFinite(value) && value >= 0)) {
    throw new Error('请核对日期、食物及营养数值');
  }
  const next = [...meals];
  next[index] = { ...initial, ...changes, id: initial.id, foods: changes.foods.trim() };
  return next;
}

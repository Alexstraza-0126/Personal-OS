import type { MealRecord } from './contracts';
import { MEAL_SLOTS } from './trends';

// Read-only legacy rows may omit the date or some of the four amounts.
export function copyableMeals(meals: MealRecord[]): MealRecord[] {
  return meals.filter(item =>
    typeof item?.id === 'string' && item.id.length > 0 &&
    typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) &&
    MEAL_SLOTS.includes(item.meal) && typeof item.foods === 'string' && item.foods.trim() &&
    [item.protein, item.carbs, item.fat, item.calories].every(amount => Number.isFinite(amount) && amount >= 0))
    .sort((a, b) => b.date.localeCompare(a.date));
}

type Draft = { [K in keyof Omit<MealRecord, 'id'>]: K extends 'meal' ? MealRecord['meal'] : string };

export function copyMeal(draft: Draft, source: MealRecord, confirmReplace: () => boolean): Draft {
  if ((draft.foods.trim() || draft.calories || draft.protein || draft.carbs || draft.fat || draft.meal !== '午餐') &&
      !confirmReplace()) return draft;
  return {
    date: draft.date, meal: source.meal, foods: source.foods,
    calories: String(source.calories), protein: String(source.protein),
    carbs: String(source.carbs), fat: String(source.fat),
  };
}

import type { MealRecord } from './contracts';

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

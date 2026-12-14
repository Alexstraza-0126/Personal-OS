export type Nutrients = {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
};
export type BodyProfile = {
  age: string;
  height: string;
  weight: string;
  sex: string;
  activity: string;
  goal: string;
  eligible: boolean;
};
export type MealRecord = { id: string; date: string; meal: '早餐' | '午餐' | '晚餐' | '加餐'; foods: string; protein: number; carbs: number; fat: number; calories: number };
export type NutritionGoals = { calories: number; protein: number; carbs: number; fat: number };
export type NutritionEstimate = { calories: number; protein: number; carbs: number; fat: number };


export type NutritionData = { meals: MealRecord[]; nutritionGoals: NutritionGoals; bodyProfile: BodyProfile };

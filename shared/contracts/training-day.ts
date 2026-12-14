export type TrainingDay = Readonly<{
  qualifyingHighIntensity: boolean;
  dynamicNutrition: boolean;
  completed: number;
  hasPlan: boolean;
  minutesUntilPlan?: number;
}>;

import type { NutritionEstimate, NutritionGoals } from './contracts';
export type * from './contracts';
export const defaultNutritionGoals: NutritionGoals = { calories: 2000, protein: 90, carbs: 250, fat: 65 };
const foodReference = [
  { names: ['红豆卷', '豆沙包'], basis: 1, defaultAmount: 1, countUnits: true, value: { calories: 220, protein: 5, carbs: 43, fat: 3 } },
  { names: ['香肠', '火腿肠'], basis: 1, defaultAmount: 1, countUnits: true, value: { calories: 120, protein: 5, carbs: 5, fat: 9 } },
  { names: ['浓缩咖啡', '黑咖啡', '美式咖啡'], basis: 1, defaultAmount: 1, countUnits: true, value: { calories: 5, protein: .3, carbs: .5, fat: 0 } },
  { names: ['米饭'], basis: 100, defaultAmount: 150, value: { calories: 116, protein: 2.6, carbs: 25.9, fat: .3 } },
  { names: ['面条', '汤面'], basis: 100, defaultAmount: 250, value: { calories: 110, protein: 3.3, carbs: 23.3, fat: .6 } },
  { names: ['馒头'], basis: 100, defaultAmount: 100, value: { calories: 223, protein: 7, carbs: 47, fat: 1.1 } },
  { names: ['面包'], basis: 100, defaultAmount: 80, value: { calories: 254, protein: 8.3, carbs: 49, fat: 3.5 } },
  { names: ['鸡蛋', '水煮蛋'], basis: 1, defaultAmount: 1, countUnits: true, value: { calories: 70, protein: 6.3, carbs: .4, fat: 5.3 } },
  { names: ['牛奶'], basis: 100, defaultAmount: 250, value: { calories: 61, protein: 3.2, carbs: 4.8, fat: 3.3 } },
  { names: ['酸奶'], basis: 100, defaultAmount: 200, value: { calories: 72, protein: 2.5, carbs: 9.3, fat: 2.7 } },
  { names: ['鸡胸肉', '鸡肉'], basis: 100, defaultAmount: 120, value: { calories: 133, protein: 24, carbs: 0, fat: 3.5 } },
  { names: ['鱼肉', '清蒸鱼'], basis: 100, defaultAmount: 150, value: { calories: 120, protein: 20, carbs: 0, fat: 4 } },
  { names: ['豆腐'], basis: 100, defaultAmount: 150, value: { calories: 84, protein: 6.6, carbs: 3.4, fat: 5.3 } },
  { names: ['番茄炒蛋', '西红柿炒蛋'], basis: 1, defaultAmount: 1, countUnits: true, value: { calories: 240, protein: 12, carbs: 10, fat: 16 } },
  { names: ['青菜', '蔬菜'], basis: 100, defaultAmount: 200, value: { calories: 35, protein: 2.4, carbs: 5.5, fat: .5 } },
  { names: ['苹果'], basis: 100, defaultAmount: 200, value: { calories: 53, protein: .4, carbs: 13.7, fat: .2 } },
  { names: ['香蕉'], basis: 100, defaultAmount: 120, value: { calories: 93, protein: 1.4, carbs: 22, fat: .2 } },
  { names: ['奶茶'], basis: 1, defaultAmount: 1, countUnits: true, value: { calories: 360, protein: 4, carbs: 58, fat: 12 } },
  { names: ['汉堡'], basis: 1, defaultAmount: 1, countUnits: true, value: { calories: 500, protein: 24, carbs: 45, fat: 25 } },
];

export function estimateFromFoodReference(text: string): NutritionEstimate | null {
  const normalized = text.toLowerCase().replace(/，/g, ',');
  const total = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  let matches = 0;
  foodReference.forEach((food) => {
    const name = food.names.find((candidate) => normalized.includes(candidate));
    if (!name) return;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const amountMatch = normalized.match(new RegExp(`${escaped}[^,、;；]{0,8}?(\\d+(?:\\.\\d+)?)\\s*(克|g|毫升|ml|个|杯|盒|碗|份)?`, 'i'));
    const amount = amountMatch ? Number(amountMatch[1]) : food.defaultAmount;
    const unit = amountMatch?.[2]?.toLowerCase();
    const massUnit = ['克', 'g', '毫升', 'ml'].includes(unit ?? '');
    const assumedUnitWeight = /鸡蛋/.test(name) ? 50 : /红豆卷|豆沙包/.test(name) ? 80 : /香肠|火腿肠/.test(name) ? 40 : /咖啡/.test(name) ? 30 : 250;
    const scale = food.countUnits ? (massUnit ? amount / assumedUnitWeight : amount) : (unit && !massUnit ? amount * food.defaultAmount / food.basis : amount / food.basis);
    total.calories += food.value.calories * scale;
    total.protein += food.value.protein * scale;
    total.carbs += food.value.carbs * scale;
    total.fat += food.value.fat * scale;
    matches += 1;
  });
  if (!matches) return null;
  return { calories: Math.round(total.calories), protein: Math.round(total.protein * 10) / 10, carbs: Math.round(total.carbs * 10) / 10, fat: Math.round(total.fat * 10) / 10 };
}

export function describeLocalEstimate(text: string) {
  const names = foodReference.flatMap(item => item.names).sort((a, b) => b.length - a.length);
  const parts = text.split(new RegExp('(' + names.join('|') + ')', 'g'));
  const defaults: string[] = [];
  const unknown: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const name = parts[i - 1];
    const food = foodReference.find(entry => entry.names.includes(name));
    const amount = food && parts[i].match(/^\s*(?:大?约|为|共)?\s*\d+(?:\.\d+)?\s*(?:克|g|毫升|ml|个|杯|盒|碗|份)?/i);
    if (food && !amount) defaults.push(`${name}默认 ${food.defaultAmount}${food.countUnits ? '份' : '克'}`);
    const rest = parts[i].slice(amount?.[0].length ?? 0);
    unknown.push(...rest.split(/[、,，;；\n]+/).map(value => value.trim()).filter(Boolean));
  }
  const status = parts.length === 1 ? '未识别任何食物，请手填' : unknown.length ? '仅部分识别' : '全部识别';
  return [status, ...unknown.map(value => `${value}未识别`), ...defaults].join(' · ');
}

export function parseNutritionEstimate(raw: string): NutritionEstimate {
  const json = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error('AI 没有返回可读取的营养数据');
  const input = JSON.parse(json);
  const parsed = Object.fromEntries(['calories', 'protein', 'carbs', 'fat'].map((key) => [key, input[key] === null || input[key] === '' || input[key] === undefined ? NaN : Number(input[key])])) as Partial<NutritionEstimate>;
  const values = [parsed.calories, parsed.protein, parsed.carbs, parsed.fat];
  if (!values.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)) throw new Error('AI 返回的营养数据不完整');
  return { calories: Math.min(5000, Math.round(parsed.calories!)), protein: Math.min(500, Math.round(parsed.protein! * 10) / 10), carbs: Math.min(1000, Math.round(parsed.carbs! * 10) / 10), fat: Math.min(500, Math.round(parsed.fat! * 10) / 10) };
}


export {
  MACRO_SPLIT_BOUNDS,
  MACRO_SPLIT_PRESETS,
  estimateBodyTargets,
  nutritionForDay,
  nutritionSuggestion,
  nutritionRules,
  validateMacroSplit,
} from './calculations';
export type { MacroSplit, MacroSplitPreset, MacroSplitPresetId } from './calculations';
export { MEAL_SLOTS, nutritionTrends } from './trends';
export type {
  DailyNutritionBucket,
  MacroEnergyShare,
  MealSlot,
  MealSlotSummary,
  NutritionAdherence,
  NutritionTrendsResult,
} from './trends';

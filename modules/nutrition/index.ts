import type { NutritionEstimate, NutritionGoals } from './contracts';
export type * from './contracts';
export const defaultNutritionGoals: NutritionGoals = { calories: 2000, protein: 90, carbs: 250, fat: 65 };
const foodReference = [
  { names: ['红豆卷', '豆沙包'], basis: 1, defaultAmount: 1, countUnits: true, unitWeight: 80, value: { calories: 220, protein: 5, carbs: 43, fat: 3 } },
  { names: ['香肠', '火腿肠'], basis: 1, defaultAmount: 1, countUnits: true, unitWeight: 40, value: { calories: 120, protein: 5, carbs: 5, fat: 9 } },
  { names: ['浓缩咖啡', '黑咖啡', '美式咖啡'], basis: 1, defaultAmount: 1, countUnits: true, unitWeight: 30, value: { calories: 5, protein: .3, carbs: .5, fat: 0 } },
  { names: ['米饭'], basis: 100, defaultAmount: 150, value: { calories: 116, protein: 2.6, carbs: 25.9, fat: .3 } },
  { names: ['面条', '汤面'], basis: 100, defaultAmount: 250, value: { calories: 110, protein: 3.3, carbs: 23.3, fat: .6 } },
  { names: ['馒头'], basis: 100, defaultAmount: 100, value: { calories: 223, protein: 7, carbs: 47, fat: 1.1 } },
  { names: ['面包'], basis: 100, defaultAmount: 80, value: { calories: 254, protein: 8.3, carbs: 49, fat: 3.5 } },
  { names: ['鸡蛋', '水煮蛋'], basis: 1, defaultAmount: 1, countUnits: true, unitWeight: 50, value: { calories: 70, protein: 6.3, carbs: .4, fat: 5.3 } },
  { names: ['牛奶'], basis: 100, defaultAmount: 250, value: { calories: 61, protein: 3.2, carbs: 4.8, fat: 3.3 } },
  { names: ['酸奶'], basis: 100, defaultAmount: 200, value: { calories: 72, protein: 2.5, carbs: 9.3, fat: 2.7 } },
  { names: ['鸡胸肉', '鸡肉'], basis: 100, defaultAmount: 120, value: { calories: 133, protein: 24, carbs: 0, fat: 3.5 } },
  { names: ['鱼肉', '清蒸鱼'], basis: 100, defaultAmount: 150, value: { calories: 120, protein: 20, carbs: 0, fat: 4 } },
  { names: ['豆腐'], basis: 100, defaultAmount: 150, value: { calories: 84, protein: 6.6, carbs: 3.4, fat: 5.3 } },
  { names: ['番茄炒蛋', '西红柿炒蛋'], basis: 1, defaultAmount: 1, countUnits: true, unitWeight: 250, value: { calories: 240, protein: 12, carbs: 10, fat: 16 } },
  { names: ['青菜', '蔬菜'], basis: 100, defaultAmount: 200, value: { calories: 35, protein: 2.4, carbs: 5.5, fat: .5 } },
  { names: ['苹果'], basis: 100, defaultAmount: 200, value: { calories: 53, protein: .4, carbs: 13.7, fat: .2 } },
  { names: ['香蕉'], basis: 100, defaultAmount: 120, value: { calories: 93, protein: 1.4, carbs: 22, fat: .2 } },
  { names: ['奶茶'], basis: 1, defaultAmount: 1, countUnits: true, unitWeight: 250, value: { calories: 360, protein: 4, carbs: 58, fat: 12 } },
  { names: ['汉堡'], basis: 1, defaultAmount: 1, countUnits: true, unitWeight: 250, value: { calories: 500, protein: 24, carbs: 45, fat: 25 } },
];

const foodsByName = new Map(foodReference.flatMap(food => food.names.map(name => [name, food] as const)));
const foodNames = Array.from(foodsByName.keys()).sort((a, b) => b.length - a.length);

const chineseCounts: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

function portionStart(text: string) {
  // Consume only known connectors, never an arbitrary gap before a number.
  const prefix = text.match(/^\s*(?:[：:]\s*)?(?:[（(]\s*)?/)![0];
  const label = text.slice(prefix.length).match(/^(?:(?:净含量|净重|熟重|生重|重量|总重|共计?|合计)\s*)?(?:(?:大?约|大概)\s*)?(?:重|为)?\s*(?:[：:]\s*)?/)![0];
  return prefix.length + label.length;
}

function readPortion(text: string) {
  const multiplier = text.match(/^\s*[×✕＊✖x*]/i)?.[0].length ?? 0;
  const start = multiplier + portionStart(text.slice(multiplier));
  const tail = text.slice(start);
  const count = tail.match(/^(\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)\s*([个枚杯盒碗份])/);
  // An explicit total supersedes the count, even without 共 or with brackets.
  // Do not treat a second bare number as a weight.
  if (count) {
    const after = start + count[0].length;
    const weightStart = after + portionStart(text.slice(after));
    const weight = text.slice(weightStart).match(/^(\d+(?:\.\d+)?)\s*(克|g|毫升|ml)/i);
    if (weight) return { amount: Number(weight[1]), unit: weight[2], length: weightStart + weight[0].length };
    const amount = chineseCounts[count[1]] ?? Number(count[1]);
    if (Number.isFinite(amount)) return { amount, unit: count[2], length: after };
  }
  const value = tail.match(/^(\d+(?:\.\d+)?)\s*(克|g|毫升|ml)?/i);
  return value && { amount: Number(value[1]), unit: value[2], length: start + value[0].length };
}

function scanFood(text: string) {
  const total = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  const defaults: string[] = [], unknown: string[] = [];
  const collect = (value: string) => unknown.push(...value.split(/[、,，;；\n+＋]+/).map(part => part.trim()).filter(part => /[^\s()（）]/.test(part)));
  let cursor = 0;
  const hits = Array.from(text.matchAll(new RegExp(foodNames.join('|'), 'g')));
  for (let index = 0; index < hits.length; index++) {
    const hit = hits[index];
    collect(text.slice(cursor, hit.index));
    const name = hit[0];
    const food = foodsByName.get(name)!;
    let end = hit.index + name.length;
    const alias = hits[index + 1];
    const segment = text.slice(end, alias?.index);
    let portion = readPortion(segment);
    end += portion?.length ?? 0;
    if (portion && /[（(]/.test(segment.slice(0, portion.length))) {
      end += text.slice(end).match(/^\s*[）)]/)?.[0].length ?? 0;
    }
    // Both 鸡蛋（水煮蛋）1个 and 鸡蛋1个（水煮蛋）describe a single portion.
    // An amount inside the parentheses belongs to a separate food.
    if (alias && foodsByName.get(alias[0]) === food && /^\s*[（(]\s*$/.test(text.slice(end, alias.index))) {
      const aliasEnd = alias.index + alias[0].length;
      const closing = text.slice(aliasEnd).match(/^\s*[）)]/);
      if (closing) {
        end = aliasEnd + closing[0].length;
        index++;
        if (!portion) {
          portion = readPortion(text.slice(end, hits[index + 1]?.index));
          end += portion?.length ?? 0;
        }
      }
    }
    const amount = portion?.amount ?? food.defaultAmount;
    const unit = portion?.unit?.toLowerCase();
    const massUnit = ['克', 'g', '毫升', 'ml'].includes(unit ?? '');
    const scale = food.countUnits ? (massUnit ? amount / food.unitWeight : amount) : (unit && !massUnit ? amount * food.defaultAmount / food.basis : amount / food.basis);
    total.calories += food.value.calories * scale;
    total.protein += food.value.protein * scale;
    total.carbs += food.value.carbs * scale;
    total.fat += food.value.fat * scale;
    if (!portion) defaults.push(`${name}默认 ${food.defaultAmount}${food.countUnits ? '份' : '克'}`);
    cursor = end;
  }
  collect(text.slice(cursor));
  const estimate = !hits.length ? null : { calories: Math.round(total.calories), protein: Math.round(total.protein * 10) / 10, carbs: Math.round(total.carbs * 10) / 10, fat: Math.round(total.fat * 10) / 10 };
  return { estimate, defaults, unknown };
}

export function estimateFromFoodReference(text: string): NutritionEstimate | null {
  return scanFood(text).estimate;
}

export function describeLocalEstimate(text: string) {
  const { estimate, unknown, defaults } = scanFood(text);
  const status = !estimate ? '未识别任何食物，请手填' : unknown.length ? '仅部分识别' : '全部识别';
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

const nutrientKeys = ['calories', 'protein', 'carbs', 'fat'];
const isRecord = item => Boolean(item && typeof item === 'object' && !Array.isArray(item));
const validAmounts = item => isRecord(item) && nutrientKeys.every(key => Number.isFinite(item[key]) && item[key] >= 0);
const validGoals = item => isRecord(item) && nutrientKeys.every(key => Number.isFinite(item[key]) && item[key] > 0);

function assertNutritionWrite(patch, previous) {
  if ('nutritionGoals' in patch && !validGoals(patch.nutritionGoals)) throw new Error('营养目标无效');
  if ('bodyProfile' in patch) {
    const body = patch.bodyProfile;
    if (!body || typeof body.eligible !== 'boolean' ||
        !['age','height','weight','activity','sex','goal'].every(key => typeof body[key] === 'string')) throw new Error('身体资料格式无效');
  }
  if (!patch.meals) return;
  const old = new Map((previous.meals ?? []).map(meal => [meal.id, JSON.stringify(meal)]));
  const ids = new Set();
  for (const meal of patch.meals) {
    if (!meal || typeof meal.id !== 'string' || !meal.id || ids.has(meal.id)) throw new Error('饮食记录编号无效');
    ids.add(meal.id);
    if (old.get(meal.id) === JSON.stringify(meal)) continue;
    if (!validAmounts(meal) || !/^\d{4}-\d{2}-\d{2}$/.test(meal.date) || typeof meal.foods !== 'string' ||
        !meal.foods.trim() || !['早餐','午餐','晚餐','加餐'].includes(meal.meal)) throw new Error('请核对餐次、日期和营养数据');
  }
}
module.exports = { assertNutritionWrite };

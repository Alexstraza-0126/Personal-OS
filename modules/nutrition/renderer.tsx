import './styles.css';
import { correctMeal } from './correct-meal';
import { useRef, useState, type SubmitEvent } from 'react';
import { Calculator, Flame, LoaderCircle, Plus, Target, Trash2, Utensils } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { estimateBodyTargets, estimateFromFoodReference, parseNutritionEstimate, type NutritionGoals, type NutritionEstimate, type MealRecord, type NutritionData } from './index';
type Profile = { age: string; height: string; weight: string; sex: string; goal: string; activity: string; eligible: boolean };
type Params = {
  todayIso: string; initialDate: string; meals: MealRecord[]; commit: (patch: Partial<NutritionData>) => Promise<void>;
  nutritionGoals: NutritionGoals;
  bodyProfile: Profile; trainingContext?: string;
  healthSummary: { nutrition: { targets: NutritionGoals; reason: string }; consumed: NutritionGoals; mealAdvice: string };
  model: string; request?: (prompt: string) => Promise<string>; showNotice: (message: string) => void;
  openAiWithPrompt: (prompt: string) => void; createRecordId: (prefix: 'meal') => string;
};
export function useNutritionDialog(params: Params) {
  const { todayIso, initialDate, meals, healthSummary, request, model, showNotice, createRecordId } = params;
  const [edits, setEdits] = useState<Partial<NutritionData>>({});
  const [saveMessage, setSaveMessage] = useState('');
  const queue = useRef(Promise.resolve());
  const editingMeals = useRef(false);
  const bodyProfile = edits.bodyProfile ?? params.bodyProfile;
  const nutritionGoals = edits.nutritionGoals ?? params.nutritionGoals;
  function saveField<K extends 'bodyProfile' | 'nutritionGoals'>(key: K, value: NutritionData[K]) {
    setEdits(last => ({ ...last, [key]: value }));
    queue.current = queue.current.then(async () => {
      try {
        await params.commit({ [key]: value });
        setEdits(last => {
          if (last[key] !== value) return last;
          const next = { ...last };
          delete next[key];
          return next;
        });
        setSaveMessage('');
      } catch (error) { setSaveMessage(error instanceof Error ? error.message : '保存失败，草稿已保留'); }
    });
  }
  const setBodyProfile = (value: Profile) => saveField('bodyProfile', value);
  const setNutritionGoals = (value: NutritionGoals) => saveField('nutritionGoals', value);
  async function saveMeals(next: MealRecord[]) {
    if (editingMeals.current) return false;
    editingMeals.current = true;
    try { await params.commit({ meals: next }); setSaveMessage(''); return true; }
    catch (error) { setSaveMessage(error instanceof Error ? error.message : '保存失败，请重试'); return false; }
    finally { editingMeals.current = false; }
  }
  const aiReady = Boolean(request);
  const todayMeals = meals.filter(meal => meal.date === todayIso);
  const [mealForm, setMealForm] = useState({ date: initialDate, meal: '午餐' as MealRecord['meal'], foods: '', protein: '', carbs: '', fat: '', calories: '' });
  const [nutritionBusy, setNutritionBusy] = useState(false);
  const [nutritionEstimateNote, setNutritionEstimateNote] = useState('');
  const [nutritionEstimate, setNutritionEstimate] = useState<NutritionGoals | null>(null);
  const [nutritionBasis, setNutritionBasis] = useState('');
  const calculateNutritionTarget = () => {
    try {
      const result = estimateBodyTargets(bodyProfile);
      setNutritionEstimate(result.targets);
      setNutritionBasis(result.basis);
    } catch (error) { showNotice(error instanceof Error ? error.message : '无法生成目标'); }
  };
  const dailyNutritionGoals = healthSummary.nutrition.targets;
  const nutritionTotal = healthSummary.consumed;
  const nutritionAdvice = nutritionTotal.calories === 0
    ? '今天还没有饮食记录。先记下第一餐，建议会随记录更新。'
    : nutritionTotal.protein < dailyNutritionGoals.protein * .55 ? '蛋白质进度偏低，下一餐可以优先考虑鸡蛋、奶、豆制品、鱼肉或瘦肉。'
      : nutritionTotal.calories > dailyNutritionGoals.calories ? '今日热量已超过设定目标，之后优先选择清淡、富含蔬菜且少油的食物。'
        : nutritionTotal.fat > dailyNutritionGoals.fat ? '脂肪摄入已接近或超过目标，下一餐可以减少油炸食品和高脂酱料。'
          : '目前三大营养素整体平稳，下一餐继续兼顾蔬菜、优质蛋白和主食即可。';

  const addMeal = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mealForm.date || !mealForm.foods.trim()) return;
    const protein = Math.max(0, Number(mealForm.protein) || 0);
    const carbs = Math.max(0, Number(mealForm.carbs) || 0);
    const fat = Math.max(0, Number(mealForm.fat) || 0);
    const calculated = Math.round(protein * 4 + carbs * 4 + fat * 9);
    const calories = Math.max(0, Number(mealForm.calories) || calculated);
    if (!await saveMeals([...meals, { id: createRecordId('meal'), date: mealForm.date, meal: mealForm.meal, foods: mealForm.foods.trim(), protein, carbs, fat, calories }])) return;
    setMealForm((form) => ({ ...form, foods: '', protein: '', carbs: '', fat: '', calories: '' }));
    setNutritionEstimateNote('');
    showNotice('这一餐已记录');
  };

  const estimateMealNutrition = async () => {
    const foods = mealForm.foods.trim();
    if (!foods || nutritionBusy) { if (!foods) showNotice('请先填写吃了什么和大致份量'); return; }
    setNutritionBusy(true);
    setNutritionEstimateNote('');
    try {
      let estimate: NutritionEstimate | null = null;
      let source = '';
      let aiFailure = '';
      if (aiReady) {
        try {
          const prompt = `请估算下面这一餐的总营养。结合常见中国食堂或家常做法，若没写重量则采用常见一人份。只输出 JSON，不要解释，格式必须是 {"calories":数字,"protein":数字,"carbs":数字,"fat":数字}。单位分别为 kcal 和 g。食物：${foods}`;
          estimate = parseNutritionEstimate(await request!(prompt));
          source = `由 ${model} 估算`;
        } catch (error) {
          aiFailure = error instanceof Error ? error.message : 'AI 连接失败';
          estimate = estimateFromFoodReference(foods);
          if (estimate) source = `${aiFailure}；已用本地食物库粗估（可能未覆盖全部食物）`;
        }
      } else {
        estimate = estimateFromFoodReference(foods);
        if (estimate) source = '由本地常见食物库估算';
      }
      if (!estimate) throw new Error(aiFailure || '本地食物库暂未识别；可配置有效 AI，或手动填写包装营养表');
      setMealForm((form) => ({ ...form, calories: String(estimate.calories), protein: String(estimate.protein), carbs: String(estimate.carbs), fat: String(estimate.fat) }));
      setNutritionEstimateNote(`${source} · 默认份量仅粗估，需核对包装或重量；咖啡按无糖无奶，红豆卷按普通单个、香肠按小条。保存前可手动调整`);
      showNotice('营养数据已自动填入');
    } catch (error) {
      setNutritionEstimateNote(error instanceof Error ? error.message : '营养估算失败');
      showNotice(error instanceof Error ? error.message : '营养估算失败');
    } finally {
      setNutritionBusy(false);
    }
  };

  return { ...params, bodyProfile, nutritionGoals, setNutritionGoals, setBodyProfile, saveMeals, saveMessage, retry: () => { if (edits.bodyProfile) setBodyProfile(edits.bodyProfile); if (edits.nutritionGoals) setNutritionGoals(edits.nutritionGoals); }, todayMeals, dailyNutritionGoals, nutritionTotal, nutritionAdvice, nutritionEstimate, nutritionBasis, setNutritionEstimate, calculateNutritionTarget, mealForm, setMealForm, nutritionBusy, nutritionEstimateNote, setNutritionEstimateNote, addMeal, estimateMealNutrition, aiReady };
}
export function NutritionDialog({ todayMeals, dailyNutritionGoals, nutritionTotal, nutritionAdvice, nutritionEstimate, nutritionBasis, setNutritionEstimate, calculateNutritionTarget, mealForm, setMealForm, nutritionBusy, nutritionEstimateNote, setNutritionEstimateNote, addMeal, estimateMealNutrition, aiReady, meals, saveMeals, saveMessage, retry, bodyProfile, setBodyProfile, nutritionGoals, setNutritionGoals, openAiWithPrompt, healthSummary, trainingContext = "", model, showNotice }: ReturnType<typeof useNutritionDialog>) {
  return (<DialogContent className="qishi-dialog meal-dialog">
          {saveMessage && <p role="alert">{saveMessage} <Button variant="outline" onClick={retry}>重试目标或身体资料</Button></p>}
          <details className="body-target-panel"><summary>根据身体数据计算每日目标</summary><div className="macro-inputs">{([['年龄（岁）', 'age'], ['身高（cm）', 'height'], ['体重（kg）', 'weight']] as const).map(([label, key]) => <label key={key}>{label}<Input type="number" value={bodyProfile[key]} onChange={(event) => { setBodyProfile({ ...bodyProfile, [key]: event.target.value }); setNutritionEstimate(null); }} /></label>)}</div><div className="macro-inputs"><label>公式生理性别<select value={bodyProfile.sex} onChange={(e) => { setBodyProfile({ ...bodyProfile, sex: e.target.value }); setNutritionEstimate(null); }}><option value="male">男性</option><option value="female">女性</option></select></label><label>活动水平<select value={bodyProfile.activity} onChange={(e) => { setBodyProfile({ ...bodyProfile, activity: e.target.value }); setNutritionEstimate(null); }}><option value="1.2">久坐为主 ×1.2</option><option value="1.375">轻量活动 ×1.375</option><option value="1.55">中等活动 ×1.55</option><option value="1.725">高活动量 ×1.725</option></select></label><label>目标<select value={bodyProfile.goal} onChange={(e) => { setBodyProfile({ ...bodyProfile, goal: e.target.value }); setNutritionEstimate(null); }}><option value="maintain">维持体重</option><option value="lose">温和减脂</option><option value="gain">温和增重</option></select></label></div><label className="body-consent"><input type="checkbox" checked={bodyProfile.eligible} onChange={(e) => { setBodyProfile({ ...bodyProfile, eligible: e.target.checked }); setNutritionEstimate(null); }} />我已满 18 岁，非孕期或哺乳期，且没有需要特殊饮食管理的疾病。</label><p>使用本地 Mifflin–St Jeor 公式估算，不上传身体数据。结果不是测量值或医疗建议，活动系数与营养比例可导致估算误差。</p><Button variant="outline" onClick={calculateNutritionTarget}><Calculator />计算目标预览</Button>{nutritionEstimate && <div className="target-preview"><strong>{nutritionEstimate.calories} kcal / 天</strong><p>蛋白质 {nutritionEstimate.protein}g · 碳水 {nutritionEstimate.carbs}g · 脂肪 {nutritionEstimate.fat}g</p><small>{nutritionBasis}</small><Button onClick={() => { setNutritionGoals(nutritionEstimate); }}>应用此目标</Button></div>}<small>依据：<a href="https://pubmed.ncbi.nlm.nih.gov/2305711/" target="_blank" rel="noreferrer">Mifflin–St Jeor 原始研究</a>。默认比例为应用的可调起点，不是个体化处方。</small></details>
          <DialogHeader><div className="detail-icon meal"><Utensils /></div><DialogTitle>饮食与营养</DialogTitle><DialogDescription>写下食物和大致份量，汐刻会优先调用已配置的 AI，并在离线时使用本地常见食物库估算。</DialogDescription></DialogHeader>
          <section className="nutrition-overview"><div><span><Flame />今日热量</span><strong>{Math.round(nutritionTotal.calories)}<small> / {dailyNutritionGoals.calories} kcal</small></strong><i><b style={{ width: `${Math.min(100, nutritionTotal.calories / dailyNutritionGoals.calories * 100)}%` }} /></i></div><div className="macro-row">{([['蛋白质', 'protein'], ['碳水', 'carbs'], ['脂肪', 'fat']] as const).map(([label, key]) => <span key={key}><small>{label}</small><b>{Math.round(nutritionTotal[key])} / {dailyNutritionGoals[key]}g</b><i><em style={{ width: `${Math.min(100, nutritionTotal[key] / dailyNutritionGoals[key] * 100)}%` }} /></i></span>)}</div></section>
          <div className="nutrition-advice"><Target /><p><strong>今日建议</strong><span>{nutritionAdvice}</span></p><button onClick={() => openAiWithPrompt(`根据我今天已记录的饮食给出简洁、非医疗性质的下一餐建议：${todayMeals.map((meal) => `${meal.meal}${meal.foods}，${meal.calories}千卡，蛋白质${meal.protein}克，碳水${meal.carbs}克，脂肪${meal.fat}克`).join('；') || '尚无记录'}。${trainingContext}我的每日目标是${dailyNutritionGoals.calories}千卡、蛋白质${dailyNutritionGoals.protein}克、碳水${dailyNutritionGoals.carbs}克、脂肪${dailyNutritionGoals.fat}克。`)}>问 AI</button></div>
          <form className="meal-form" onSubmit={addMeal}><div className="form-row"><label>日期<Input type="date" value={mealForm.date} onChange={(e) => setMealForm({ ...mealForm, date: e.target.value })} /></label><label>餐次<Select value={mealForm.meal} onValueChange={(value) => setMealForm({ ...mealForm, meal: value as MealRecord['meal'] })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{['早餐', '午餐', '晚餐', '加餐'].map((meal) => <SelectItem key={meal} value={meal}>{meal}</SelectItem>)}</SelectContent></Select></label></div><label>吃了什么<Input value={mealForm.foods} onChange={(e) => { setMealForm({ ...mealForm, foods: e.target.value }); setNutritionEstimateNote(''); }} placeholder="尽量写份量，例如：米饭150g、鸡蛋2个、牛奶250ml" /></label><div className="nutrition-auto"><Button type="button" variant="outline" onClick={() => void estimateMealNutrition()} disabled={nutritionBusy || !mealForm.foods.trim()}>{nutritionBusy ? <LoaderCircle className="spin" /> : <Calculator />}{nutritionBusy ? '正在估算' : aiReady ? 'AI 自动计算' : '本地食物库计算'}</Button><span>{nutritionEstimateNote || (aiReady ? `使用 ${model}，失败时自动切换本地食物库` : '当前使用离线食物库；配置 DeepSeek 后可识别更多菜品')}</span></div><div className="macro-inputs"><label>蛋白质 g<Input type="number" min="0" step="0.1" value={mealForm.protein} onChange={(e) => setMealForm({ ...mealForm, protein: e.target.value })} /></label><label>碳水 g<Input type="number" min="0" step="0.1" value={mealForm.carbs} onChange={(e) => setMealForm({ ...mealForm, carbs: e.target.value })} /></label><label>脂肪 g<Input type="number" min="0" step="0.1" value={mealForm.fat} onChange={(e) => setMealForm({ ...mealForm, fat: e.target.value })} /></label><label>热量 kcal<Input type="number" min="0" step="1" value={mealForm.calories} onChange={(e) => setMealForm({ ...mealForm, calories: e.target.value })} placeholder="自动" /></label></div><Button type="submit"><Plus />记录这一餐</Button></form>
          <p className="health-nutrition-note">{healthSummary.nutrition.reason}。{healthSummary.mealAdvice}</p><details className="nutrition-goals"><summary>调整每日营养目标</summary><div className="macro-inputs"><label>热量<Input type="number" min="1" value={nutritionGoals.calories} onChange={(e) => setNutritionGoals({ ...nutritionGoals, calories: Number(e.target.value) || 1 })} /></label><label>蛋白质<Input type="number" min="1" value={nutritionGoals.protein} onChange={(e) => setNutritionGoals({ ...nutritionGoals, protein: Number(e.target.value) || 1 })} /></label><label>碳水<Input type="number" min="1" value={nutritionGoals.carbs} onChange={(e) => setNutritionGoals({ ...nutritionGoals, carbs: Number(e.target.value) || 1 })} /></label><label>脂肪<Input type="number" min="1" value={nutritionGoals.fat} onChange={(e) => setNutritionGoals({ ...nutritionGoals, fat: Number(e.target.value) || 1 })} /></label></div></details>
          <p>饮食明细 · {mealForm.date}</p><div className="meal-list">{meals.some(meal => meal.date === mealForm.date) ? meals.filter(meal => meal.date === mealForm.date).slice().reverse().map(meal =>
            <MealRow key={meal.id} meal={meal} meals={meals} save={saveMeals} />) : <div className="mini-empty"><Utensils /><p>当天暂无饮食记录</p><small>可使用上方表单补记这一餐。</small></div>}</div>
          <p className="nutrition-note">AI 与本地食物库给出的是近似值，烹饪方式和份量会造成差异；仅用于日常记录，不替代医生或营养师建议。</p>
        </DialogContent>);
}

function MealRow({ meal, meals, save }: {
  meal: MealRecord; meals: MealRecord[]; save: (next: MealRecord[]) => Promise<boolean>;
}) {
  const [initial, setInitial] = useState<MealRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!initial) return <div>
    <span><b>{meal.meal}</b><small>{meal.date}</small></span>
    <p><strong>{meal.foods}</strong><small>{meal.calories} kcal · 蛋白质 {meal.protein}g · 碳水 {meal.carbs}g · 脂肪 {meal.fat}g</small></p>
    <span>
      <Button variant="ghost" onClick={() => { setInitial(meal); setError(''); }}>更正</Button>
      <Button variant="ghost" aria-label={`删除${meal.foods}`} onClick={() => void save(meals.filter(item => item.id !== meal.id))}><Trash2 /></Button>
    </span>
  </div>;
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!initial || busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const next = correctMeal(meals, initial, {
        date: String(data.get('date')), meal: data.get('meal') as MealRecord['meal'], foods: String(data.get('foods')),
        calories: Number(data.get('calories')), protein: Number(data.get('protein')),
        carbs: Number(data.get('carbs')), fat: Number(data.get('fat')),
      });
      if (await save(next)) setInitial(null);
      else setError('餐次未保存，请核对后重试');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法更正'); }
    finally { setBusy(false); }
  }
  return <form className="meal-form" onSubmit={submit}>
    <fieldset disabled={busy}>
      <label>日期<Input type="date" required name="date" defaultValue={initial.date} /></label>
      <label>餐次<select name="meal" defaultValue={initial.meal}>
        {['早餐','午餐','晚餐','加餐'].map(name => <option key={name}>{name}</option>)}
      </select></label>
      <label>食物<Input required name="foods" defaultValue={initial.foods} /></label>
      <div className="macro-inputs">{([['热量 kcal', 'calories'], ['蛋白质 g', 'protein'], ['碳水 g', 'carbs'], ['脂肪 g', 'fat']] as const)
        .map(([label, key]) => <label key={key}>{label}<Input type="number" name={key} min="0" step="any" required defaultValue={initial[key]} /></label>)}</div>
      {error && <p role="alert">{error}</p>}
      <Button type="submit">保存更正</Button>
      <Button type="button" variant="ghost" onClick={() => setInitial(null)}>取消</Button>
    </fieldset>
  </form>;
}

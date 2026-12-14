import { useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { HealthPanel } from '../../modules/fitness/renderer';
import { defaultHealth, prepareTraining, deleteWorkoutRecord, saveWorkoutRecord, trainingDaySummary, type WorkoutSession } from '../../modules/fitness';
import { NutritionDialog, useNutritionDialog } from '../../modules/nutrition/renderer';
import { nutritionForDay, defaultNutritionGoals, type NutritionData } from '../../modules/nutrition';
import type { CalendarEvent } from '../../modules/calendar';

const date = '2026-12-02';
const now = new Date(date + 'T08:00:00+08:00');
const profile = { age: '26', weight: '64', height: '174', eligible: true, sex: 'female', goal: 'maintain', activity: '1.375' };
const plan: WorkoutSession = { id: 'planned', title: '合成训练计划', date, startTime: '18:00', duration: 45, completed: false,
  exercises: '深蹲', status: 'planned', intensity: 'high' };
const actual: WorkoutSession = { ...plan, id: 'actual', title: '已记录的训练', status: 'completed', completed: true, actualDuration: 30, recordKind: 'actual' };
const meal = { id: 'meal', date, meal: '早餐' as const, foods: '鸡蛋与米饭', protein: 12, carbs: 35, fat: 8, calories: 260 };
function useFailure() {
  const [failure, setFailure] = useState('');
  const check = () => { if (failure) { setFailure(''); throw new Error(failure); } };
  const controls = <div className="preview-controls">
    {['保存失败', '版本冲突', '事务回滚'].map(reason => <button key={reason} onClick={() => setFailure(reason)}>{reason}</button>)}
    <output>{failure}</output>
  </div>;
  return { check, controls };
}
export function FitnessPreview() {
  const [workouts, setWorkouts] = useState([plan, actual]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [health, setHealth] = useState(defaultHealth);
  const [calendar, setCalendar] = useState(true);
  const [notice, setNotice] = useState('');
  const { check, controls } = useFailure();
  return <main className="agenda-preview"><h1>Fitness 独立预览</h1>{controls}
    <button onClick={() => setCalendar(!calendar)}>{calendar ? '断开日历' : '连接日历'}</button>
    <button onClick={() => { setEvents([]); setWorkouts([]); }}>空数据</button><output>{notice}</output>
    <HealthPanel input={{ now, workouts, health, blocks: events.map(e => ({ ...e, startTime: e.startTime!, date: e.date!, endTime: e.endTime! })), base: defaultNutritionGoals, profile, meals: [] }}
      onSave={async (raw, place) => {
        try {
          if (place && !calendar) throw new Error('日历暂不可用');
          const result = prepareTraining(raw, place, workouts, events, health, events.map(e => ({ ...e, date: e.date!, startTime: e.startTime!, endTime: e.endTime! })), () => ({ day: 3, week: 1 }), () => crypto.randomUUID(), now);
          check(); setWorkouts(result.workouts); setHealth(result.health); if (result.events) setEvents(result.events);
          setNotice(place ? '训练及日程已保存' : '训练已保存'); return true;
        } catch (error) { setNotice(String(error)); return false; }
      }}
      onRecordSave={async record => { check(); setWorkouts(saveWorkoutRecord(workouts, record, now)); }}
      onRecordDelete={async id => { check(); setWorkouts(deleteWorkoutRecord(workouts, id)); }}
      onHealth={async next => { check(); setHealth(next); }} onMeal={() => setNotice('已请求打开饮食记录')} />
  </main>;
}
export function NutritionPreview() {
  const [data, setData] = useState<NutritionData>({ bodyProfile: profile, meals: [meal], nutritionGoals: defaultNutritionGoals });
  const [fitness, setFitness] = useState(true);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const { check, controls } = useFailure();
  const day = fitness ? trainingDaySummary([plan, actual], defaultHealth.preferences, now) : undefined;
  const dialog = useNutritionDialog({ ...data, todayIso: date, initialDate: date, model: '', showNotice: setNotice, openAiWithPrompt: setNotice,
    healthSummary: nutritionForDay(date, data.nutritionGoals, data.meals, data.bodyProfile, day),
    commit: async patch => { check(); setData(old => ({ ...old, ...patch })); }, createRecordId: () => crypto.randomUUID() });
  return <main className="agenda-preview"><h1>Nutrition 独立预览</h1>{controls}
    <button onClick={() => setFitness(!fitness)}>{fitness ? '断开训练摘要' : '连接训练摘要'}</button>
    <button onClick={() => setData({ ...data, meals: [] })}>空数据</button>
    <button onClick={() => setOpen(true)}>打开饮食与营养</button><output>{notice}</output>
    <Dialog open={open} onOpenChange={setOpen}>{open && <NutritionDialog {...dialog} />}</Dialog>
  </main>;
}

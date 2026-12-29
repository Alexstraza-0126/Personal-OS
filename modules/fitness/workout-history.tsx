import { setLabel } from './set-label';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { dailyHealth, type WorkoutSession } from './health';
import { historyPeriod } from './history-filter';
import type { CoachInput } from './training-coach';

import { uncertainActions } from './repeat-training';

type Repeat = (item: WorkoutSession, selected?: string[]) => void;

function RepeatAction({ item, onRepeat }: { item: WorkoutSession; onRepeat: Repeat }) {
  const [selection, setSelection] = useState<string[] | null>(null);
  const candidates = uncertainActions(item);
  if (!candidates || !selection) return (
    <Button variant="outline" onClick={() => candidates ? setSelection([]) : onRepeat(item)}>复用为新计划</Button>
  );
  return <fieldset>
    <legend>旧记录可能含重量或备注，请只勾选动作</legend>
    {candidates.map(action => <label key={action.id}>
      <input type="checkbox" checked={selection.includes(action.id)} onChange={event => setSelection(
        event.target.checked ? [...selection, action.id] : selection.filter(id => id !== action.id)
      )} /> {action.name}
    </label>)}
    <Button disabled={!selection.length} onClick={() => { onRepeat(item, selection); setSelection(null); }}>复用所选动作</Button>
    <Button variant="ghost" onClick={() => setSelection(null)}>取消复用</Button>
  </fieldset>;
}

export function WorkoutHistory({ input, today, onRepeat, onEdit, onDelete, onMeal }: { onRepeat: Repeat; input: CoachInput; today: string; onEdit: (item: WorkoutSession) => void; onDelete: (id: string) => Promise<void>; onMeal: (date?: string) => void }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [type, setType] = useState('');
  const [confirmId, setConfirmId] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const { records, types, activeType, count, minutes, recent } = historyPeriod(input.workouts, today, from, to, type);
  if (type !== activeType) setType(activeType);
  const filtered = Boolean(from || to || activeType);
  const selectedDate = records[0]?.date || from || to || today;
  const summary = dailyHealth(selectedDate, input.base, input.meals, input.workouts, input.health, input.profile, input.now);
  return <>
    <h2>训练历史</h2>
    <p>近 7 天 · {recent.count} 次 · {recent.minutes} 分钟（仅统计实际训练）</p>
    <div className="health-inline">
      <label htmlFor="history-date">筛选训练日期<Input id="history-date" type="date" value={from === to ? from : ''} onChange={e => {
        setFrom(e.target.value);
        setTo(e.target.value);
      }} /></label>
      <Button variant="ghost" onClick={() => { setFrom(''); setTo(''); }}>全部日期</Button>
      <label htmlFor="history-from">起始日期<Input id="history-from" type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} /></label>
      <label htmlFor="history-to">截止日期<Input id="history-to" type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} /></label>
      <label>训练类型<select value={activeType} onChange={e => setType(e.target.value)}>
        <option value="">全部类型</option>
        {types.map(name => <option key={name}>{name}</option>)}
      </select></label>
      <Button variant="ghost" onClick={() => { setFrom(''); setTo(''); setType(''); }}>清除筛选</Button>
    </div>
    {from && to && from > to && <p role="alert">起始日期不能晚于截止日期</p>}
    <output>{filtered ? '筛选结果' : '全部实绩'} · {count} 次 · {minutes} 分钟</output>
    <section className="health-section" aria-label="训练日饮食"><h3>{selectedDate} · 训练与饮食</h3>
      <p>实际训练 {summary.completed} 次 · 饮食 {summary.mealCount ? `${summary.mealCount} 条` : '暂无记录'}</p>
      {summary.mealCount > 0 && <p>记录摄入（可能含估算）：{Math.round(summary.consumed.calories)} kcal · 蛋白质 {Math.round(summary.consumed.protein)}g · 碳水 {Math.round(summary.consumed.carbs)}g · 脂肪 {Math.round(summary.consumed.fat)}g</p>}
      <small>同日多次训练共享这份饮食汇总；没有饮食记录不代表没有进食。</small><Button variant="outline" onClick={() => onMeal(selectedDate)}>查看 / 补记当日饮食</Button>
    </section>
    {message && <p role="alert">{message}</p>}
    {!records.length && filtered && <p>没有匹配的实绩，请调整或清除筛选。</p>}
    {!records.length && !filtered && <p>暂无实际训练记录。点击「记录锻炼」即可补录，已安排的计划在「训练执行」查看。</p>}
    {records.map(item => <section className="health-section" key={item.id} aria-label={`训练记录：${item.title}`}>
      <div className="health-heading"><h3>{item.title}</h3><div className="health-actions"><RepeatAction key={JSON.stringify(uncertainActions(item)?.map(action => action.id))} item={item} onRepeat={onRepeat} /><Button variant="outline" onClick={() => onEdit(item)}>编辑记录</Button><Button variant="ghost" onClick={() => { setConfirmId(item.id); setMessage(''); }}>删除记录</Button></div></div>
      <p>{item.date} {item.startTime} · {item.workoutType || '未分类'} · {item.actualDuration ?? item.duration} 分钟{item.distanceKm !== undefined ? ` · ${item.distanceKm} 公里` : ''}{item.fatigue ? ` · 主观疲劳 ${item.fatigue}/5` : ''}</p>
      <p>{item.exercises}</p>{item.exerciseEntries?.filter(entry => entry.sets.length).map(entry => <div className="history-sets" key={entry.id}>
        <strong>{entry.name}</strong>
        {entry.sets.map((set, index) => <span key={index}>第 {index + 1} 组 · {setLabel(set)}</span>)}
      </div>)}
      {item.notes && <p>感受：{item.notes}</p>}
      {item.plannedSession && <small>原计划：{item.plannedSession.date} {item.plannedSession.startTime} · {item.plannedSession.title} · {item.plannedSession.duration} 分钟<br /></small>}
      <small>录入时间：{item.createdAt ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' }).format(new Date(item.createdAt)) : '旧记录未保存录入时间'}</small>
      {confirmId === item.id && <fieldset className="record-delete-confirm" aria-label="确认删除锻炼"><p>确认删除「{item.title}」的实际记录？{item.plannedSession ? '原计划将保留。' : ''}已有日历安排和饮食记录保持原样。</p><Button variant="destructive" disabled={busy} onClick={async () => { setBusy(true); try { await onDelete(item.id); setConfirmId(''); } catch (error) { setMessage(error instanceof Error ? error.message : '删除失败，请重试'); } finally { setBusy(false); } }}>确认删除</Button><Button variant="ghost" disabled={busy} onClick={() => setConfirmId('')}>取消删除</Button></fieldset>}
    </section>)}
  </>;
}

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { shanghaiClock } from '../../shared/time/clock';
import { exercise, type WorkoutSession } from './health';
import { isActualWorkout } from './workout-records';

export function WorkoutRecordEditor({ initial, workouts, onSave, onCancel }: {
  initial?: WorkoutSession; workouts: WorkoutSession[];
  onSave: (record: WorkoutSession) => Promise<void>; onCancel: () => void;
}) {
  const clock = shanghaiClock();
  const [draft, setDraft] = useState<WorkoutSession>(() => initial ? { ...initial, actualDuration: initial.actualDuration ?? initial.duration } : {
    id: `workout-${crypto.randomUUID()}`, title: '', date: clock.date, startTime: clock.time.slice(0, 5), duration: 30,
    actualDuration: 30, workoutType: '力量训练', exercises: '', completed: true, status: 'completed', exerciseEntries: [],
  });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const patch = (value: Partial<WorkoutSession>) => setDraft(previous => ({ ...previous, ...value }));
  const existing = workouts.some(item => item.id === draft.id && isActualWorkout(item));
  return <form className="health-section workout-record-editor" aria-label="记录实际锻炼" onSubmit={async event => {
    event.preventDefault(); if (busy) return; setBusy(true); setMessage('');
    try { await onSave({ ...draft, title: draft.title.trim() || draft.workoutType || '锻炼', recordKind: 'actual', status: draft.status === 'partial' ? 'partial' : 'completed', completed: draft.status !== 'partial' }); onCancel(); }
    catch (error) { setMessage(error instanceof Error ? error.message : '保存失败，填写内容已保留，请重试'); }
    finally { setBusy(false); }
  }}>
    <h2>{existing ? '编辑锻炼记录' : '记录锻炼'}</h2>
    <p>训练结束后也能补录。只需日期、类型、时长和简短内容，细节按需填写。</p>
    <fieldset disabled={busy}>
      {!existing && <label>关联已有计划（可选）<select aria-label="关联已有计划（可选）" value={workouts.some(item => item.id === draft.id) ? draft.id : ''} onChange={event => {
        const plan = workouts.find(item => item.id === event.target.value);
        patch({ id: plan?.id || `workout-${crypto.randomUUID()}`, scheduleEventId: plan?.scheduleEventId, plannedSession: undefined,
          ...(plan ? { title: plan.title, workoutType: plan.workoutType || '力量训练', exercises: plan.exercises, duration: plan.duration } : {}) });
      }}><option value="">自发锻炼 · 不关联计划</option>{workouts.filter(item => !isActualWorkout(item)).map(item => <option key={item.id} value={item.id}>{item.date} · {item.title}</option>)}</select></label>}
      {(draft.plannedSession || draft.scheduleEventId) && <small>关联仅用于对照计划；保存不会改动日历时间或完成状态。</small>}
      <div className="health-form-grid">
        <label htmlFor="record-date">训练日期<Input id="record-date" required type="date" max={clock.date} value={draft.date} onChange={e => patch({ date: e.target.value })} /></label>
        <label htmlFor="record-time">开始时间<Input id="record-time" required type="time" value={draft.startTime} onChange={e => patch({ startTime: e.target.value })} /></label>
        <label>训练类型<select aria-label="训练类型" value={draft.workoutType || '其他运动'} onChange={e => patch({ workoutType: e.target.value })}>
          {!['力量训练', '有氧', '拉伸', '其他运动'].includes(draft.workoutType || '') && <option>{draft.workoutType || '其他运动'}</option>}
          {['力量训练', '有氧', '拉伸', '其他运动'].map(type => <option key={type}>{type}</option>)}
        </select></label>
        <label htmlFor="record-duration">实际时长（分钟）<Input id="record-duration" required type="number" min={1} max={360} value={draft.actualDuration ?? ''} onChange={e => patch({ actualDuration: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
      </div>
      <label htmlFor="record-title">名称（可选）<Input id="record-title" maxLength={200} value={draft.title} onChange={e => patch({ title: e.target.value })} placeholder="例如：晚间腿部训练" /></label>
      <label htmlFor="record-content">训练内容</label><Textarea id="record-content" required maxLength={10000} value={draft.exercises} onChange={e => patch({ exercises: e.target.value })} placeholder="简单记下做了什么即可" />
      <details open={Boolean(initial?.exerciseEntries?.some(item => item.sets.length) || initial?.distanceKm || initial?.notes || initial?.fatigue)}>
        <summary>动作、距离和训练感受（可选）</summary>
        <div className="health-form-grid">
          <label htmlFor="record-distance">距离（公里）<Input id="record-distance" type="number" min={0} max={1000} step="0.01" value={draft.distanceKm ?? ''} onChange={e => patch({ distanceKm: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
          <label>主观疲劳<select aria-label="主观疲劳" value={draft.fatigue ?? ''} onChange={e => patch({ fatigue: e.target.value ? Number(e.target.value) : undefined })}><option value="">未填写</option>{[1,2,3,4,5].map(n => <option key={n} value={n}>{n} / 5 · {n === 1 ? '轻松' : n === 5 ? '很疲劳' : '中间'}</option>)}</select></label>
        </div>
        {draft.exerciseEntries?.map((entry, index) => <div className="record-exercise" key={entry.id}>
          <div className="health-heading"><strong>{entry.name}</strong><Button type="button" variant="ghost" onClick={() => patch({ exerciseEntries: draft.exerciseEntries!.filter((_, i) => i !== index) })}>移除动作</Button></div>
          {entry.sets.map((set, setIndex) => <div className="record-set" key={setIndex}><span>第 {setIndex + 1} 组</span>
            {(['reps', 'weight'] as const).map(key => <label key={key}>{key === 'reps' ? '次数' : '重量 kg'}<Input type="number" required min={0} max={key === 'reps' ? 50 : 300} step={key === 'reps' ? 1 : 0.1} value={set[key]} onChange={e => patch({ exerciseEntries: draft.exerciseEntries!.map((value, i) => i !== index ? value : { ...value, sets: value.sets.map((current, j) => j !== setIndex ? current : { ...current, [key]: Number(e.target.value) }) }) })} /></label>)}
            <Button type="button" variant="ghost" aria-label={`删除${entry.name}第${setIndex + 1}组`} onClick={() => patch({ exerciseEntries: draft.exerciseEntries!.map((value, i) => i !== index ? value : { ...value, sets: value.sets.filter((_, j) => j !== setIndex) }) })}>删除组</Button>
          </div>)}
          <Button type="button" variant="outline" disabled={entry.sets.length >= 8} onClick={() => patch({ exerciseEntries: draft.exerciseEntries!.map((value, i) => i !== index ? value : { ...value, sets: [...value.sets, { reps: 0, weight: 0 }] }) })}>添加实际组</Button>
        </div>)}
        <div className="health-inline"><Input aria-label="记录动作名称" maxLength={80} value={name} onChange={e => setName(e.target.value)} placeholder="动作名称" /><Button type="button" variant="outline" disabled={!name.trim() || (draft.exerciseEntries?.length || 0) >= 10} onClick={() => { patch({ exerciseEntries: [...(draft.exerciseEntries || []), { ...exercise(name.trim(), draft.exerciseEntries?.length || 0), id: crypto.randomUUID() }] }); setName(''); }}>添加动作明细</Button></div>
        <label htmlFor="record-notes">训练备注</label><Textarea id="record-notes" maxLength={10000} value={draft.notes || ''} onChange={e => patch({ notes: e.target.value })} />
      </details>
      {message && <p role="alert">{message}</p>}
      <div className="health-actions"><Button type="submit">{busy ? '保存中…' : '保存锻炼记录'}</Button><Button type="button" variant="ghost" onClick={onCancel}>取消</Button></div>
    </fieldset>
  </form>;
}

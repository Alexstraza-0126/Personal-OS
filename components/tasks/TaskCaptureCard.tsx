import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { deadlineLabel, type TaskCapture, type TaskCourse } from '@/lib/agent/service/task-capture';
import type { StudyTask } from '@/desktop/task-domain.mjs';
import { useId } from 'react';
import {
  BEIJING_DATETIME_LOCAL_MAX,
  BEIJING_DATETIME_LOCAL_MIN,
  formatBeijingDatetimeLocal,
  parseBeijingDatetimeLocal,
} from './task-capture-datetime';

export function TaskCaptureCard({ value, courses, busy, error, onChange, onSave, onChoose, onCancel }: {
  value: TaskCapture; courses: TaskCourse[]; busy: boolean; error: string;
  onChange: (value: TaskCapture) => void; onSave: (separate: boolean) => Promise<void>;
  onChoose: (task: StudyTask) => void; onCancel: () => void;
}) {
  const { draft } = value;
  const formId = useId();
  return <section className="task-capture-card" aria-label="任务登记确认">
    <h3>{value.editing ? '修改任务截止日期' : '登记待办'}</h3>
    <p>核对任务名称和截止日期后保存。</p>
    <fieldset disabled={busy}>
      <label htmlFor={`${formId}-title`}>任务名称<Input id={`${formId}-title`} aria-label="登记任务名称" maxLength={500} value={draft.title} onChange={event => onChange({ ...value, draft: { ...draft, title: event.target.value } })} /></label>
      <label htmlFor={`${formId}-deadline`}>截止日期（可选，北京时间）<Input id={`${formId}-deadline`} aria-label="登记任务截止日期" type="datetime-local" min={BEIJING_DATETIME_LOCAL_MIN} max={BEIJING_DATETIME_LOCAL_MAX} value={formatBeijingDatetimeLocal(draft.dueAt)} onChange={event => { const dueAt = parseBeijingDatetimeLocal(event.target.value); if (dueAt !== undefined) onChange({ ...value, draft: { ...draft, dueAt } }); }} /></label>
      <label htmlFor={`${formId}-course`}>关联课程<select id={`${formId}-course`} aria-label="登记任务课程" value={draft.courseKey} onChange={event => onChange({ ...value, draft: { ...draft, courseKey: event.target.value, source: draft.source === '课程作业' ? draft.source : courses.find(course => course.key === event.target.value)?.name || '个人任务' } })}><option value="">暂不关联课程</option>{courses.map(course => <option key={course.key} value={course.key}>{course.name}</option>)}</select></label>
      <label htmlFor={`${formId}-note`}>说明（可选）<Input id={`${formId}-note`} aria-label="登记任务说明" maxLength={10000} value={draft.note} onChange={event => onChange({ ...value, draft: { ...draft, note: event.target.value } })} /></label>
      {value.similar.length > 0 && <div><p>发现相似任务，请选择使用已有任务，或明确另建一项。</p>{value.similar.map(task => <Button key={task.id} variant="outline" onClick={() => onChoose(task)}>使用已有：{task.title} · {deadlineLabel(task.dueAt)}</Button>)}</div>}
      {error && <p role="alert">{error}</p>}
      <div className="task-capture-actions"><Button disabled={!draft.title.trim()} onClick={() => void onSave(value.similar.length > 0)}>{busy ? '正在保存…' : value.editing ? '确认修改任务' : value.similar.length ? '确认另建一项任务' : '确认登记任务'}</Button><Button variant="ghost" onClick={onCancel}>取消登记</Button></div>
    </fieldset>
  </section>;
}

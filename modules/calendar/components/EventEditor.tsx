/* oxlint-disable jsx-a11y/label-has-associated-control -- Input and Textarea render native controls inside their labels. */
'use client';

import type { ReactNode, SubmitEvent } from 'react';
import { Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { EventDraft } from '../contracts';
import { updateEventDraftStartDate } from '../events';

export function EventEditor({ eventForm, setEventForm, editing, librarySelect, quickText, setQuickText,
  quickHint, applyQuickParse, onSubmit, onCancel }: {
  eventForm: EventDraft;
  setEventForm: (draft: EventDraft) => void;
  editing: boolean;
  librarySelect?: ReactNode;
  quickText: string;
  setQuickText: (value: string) => void;
  quickHint: string;
  applyQuickParse: () => void;
  onSubmit: (event: SubmitEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  return (<form onSubmit={onSubmit}>
            {librarySelect}
            <DialogHeader><DialogTitle>{editing ? '编辑安排' : '安排一段时间'}</DialogTitle><DialogDescription>时间精确到分钟，可以安排学习、运动、用餐、休息或任何个人事项。</DialogDescription></DialogHeader>
            <div className="quick-parse-row"><label>一句话安排<Input value={quickText} onChange={(e) => setQuickText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); applyQuickParse(); } }} placeholder="例如：明天下午三点开会，两小时" /></label><Button type="button" variant="outline" onClick={applyQuickParse}><Sparkles />智能解析</Button></div>
            {quickHint && <small className="quick-parse-hint">{quickHint}</small>}
            <div className="form-stack"><label>做什么<Input value={eventForm.title} onChange={(e) => setEventForm({ ...eventForm, title: e.target.value })} placeholder="例如：复习半导体器件" /></label><label>日期<Input type="date" value={eventForm.date} onChange={(e) => setEventForm(updateEventDraftStartDate(eventForm, e.target.value))} /></label><div className="form-row"><label>开始时间<Input type="time" value={eventForm.startTime} onChange={(e) => setEventForm({ ...eventForm, startTime: e.target.value })} /></label><label>结束日期<Input type="date" value={eventForm.endDate || eventForm.date} onChange={(e) => setEventForm({ ...eventForm, endDate: e.target.value })} /></label><label>结束时间<Input type="time" value={eventForm.endTime} onChange={(e) => setEventForm({ ...eventForm, endTime: e.target.value })} /></label></div><label>备注<Textarea value={eventForm.note} onChange={(e) => setEventForm({ ...eventForm, note: e.target.value })} placeholder="地点、目标、准备事项等（可选）" /></label></div>
            <DialogFooter><Button type="button" variant="outline" onClick={onCancel}>取消</Button><Button type="submit">{editing ? '保存修改' : '加入日程'}</Button></DialogFooter>
          </form>);
}

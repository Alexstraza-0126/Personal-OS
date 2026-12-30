import { useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { Cake, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { ImportantDate, MilestoneDraft, ToolsCommand, ToolsModel } from './contracts';
import { canSwitchMilestone } from './milestone-switch';
import { errorCode } from './client';
import { filterMilestones, type MilestoneStatus } from './milestone-filter';
import { calendarDays, countdownLabel, occurrence } from './important-dates';

const blank: MilestoneDraft = { title: '', date: '', note: '', annual: false };

type Props = {
  model: ToolsModel;
  today: string;
  initialId?: string;
  intro?: ReactNode;
  onClose: () => void;
  onNotice?: (message: string) => void;
  onDirty?: (dirty: boolean) => void;
};

export function MilestoneManager({ model, today, initialId, intro, onClose, onNotice, onDirty }: Props) {
  const { milestones } = model.values;
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState<MilestoneStatus>('all');
  const visible = filterMilestones(milestones, today, keyword, status);
  const [editing, setEditing] = useState(() => milestones.find(item => item.id === initialId));
  const [draft, setDraft] = useState<MilestoneDraft>(() => editing ?? blank);
  const [basis, setBasis] = useState(model.snapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const annualId = useId();
  const busyRef = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const dirty = draft.title !== (editing?.title ?? '') || draft.date !== (editing?.date ?? '') ||
    draft.note !== (editing?.note ?? '') || draft.annual !== (editing?.annual ?? false);

  useEffect(() => { onDirty?.(dirty || busy); return () => onDirty?.(false); }, [busy, dirty, onDirty]);

  function select(item?: ImportantDate) {
    if (!item || item.id !== editing?.id) {
      if (!canSwitchMilestone(dirty, message => window.confirm(message))) return;
      setEditing(item);
      setDraft(item ?? blank);
      setBasis(model.snapshot);
      setError('');
    }
    if (item) titleRef.current?.focus();
  }

  async function commit(command: ToolsCommand, message: string, editBasis = model.snapshot) {
    if (busyRef.current || !model.ready) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await model.send(command, editBasis ?? undefined);
      if (command.type === 'saveMilestone' || (command.type === 'deleteMilestone' && editing?.id === command.id)) {
        setEditing(undefined);
        setDraft(blank);
        setBasis(next);
      }
      if (onNotice && message) onNotice(message);
    } catch (cause) {
      if (errorCode(cause) === 'VERSION_CONFLICT') {
        const current = await model.refresh().catch(() => null);
        if (current) setBasis(current);
      }
      setError(cause instanceof Error ? cause.message : '保存失败，请重试');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    void commit({ type: 'saveMilestone', id: editing?.id, draft }, editing ? '重要日已更新' : '重要日已添加',
      editing ? basis : model.snapshot);
  }

  return (
    <DialogContent className="qishi-dialog wide-dialog milestone-dialog">
      <DialogHeader>
        <div className="detail-icon custom"><Cake /></div>
        <DialogTitle>重要日子与倒计时</DialogTitle>
        <DialogDescription>记录考试、生日、重要日或项目截止日期；年度重要日会自动计算下一次。</DialogDescription>
      </DialogHeader>
      <div className="milestone-scroll">
        {intro}
        <form className="milestone-form" onSubmit={submit}>
          <Input ref={titleRef} aria-label="重要日名称" maxLength={200} required value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} placeholder="名称，例如：期末考试" />
          <Input aria-label="重要日日期" required type="date" value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} />
          <Input aria-label="重要日说明" maxLength={10000} value={draft.note} onChange={event => setDraft({ ...draft, note: event.target.value })} placeholder="备注（可选）" />
          <label htmlFor={annualId} className="annual-check"><Switch id={annualId} size="sm" checked={draft.annual} onCheckedChange={annual => setDraft({ ...draft, annual })} />每年重复</label>
          <Button type="submit" disabled={busy || !model.ready}><Plus />{editing ? '保存重要日' : '添加'}</Button>
          {editing && <Button type="button" variant="ghost" disabled={busy} onClick={() => select()}>取消编辑</Button>}
        </form>
        {error && <p role="alert">{error}</p>}
        <div className="form-row triple milestone-filters">
          <Input aria-label="搜索重要日" placeholder="搜索名称或备注" type="search" value={keyword} onChange={e => setKeyword(e.target.value)} />
          <select aria-label="发生状态" value={status} onChange={e => setStatus(e.target.value as MilestoneStatus)}>
            <option value="all">全部日期</option><option value="upcoming">即将到来（含今天）</option><option value="past">已过去</option>
          </select>
          <Button variant="ghost" onClick={() => { setKeyword(''); setStatus('all'); }}>清除筛选</Button>
        </div>
        <div className="milestone-list">
          {visible.length ? visible.map(item => {
            const date = occurrence(item, today);
            return (
              <div key={item.id}>
                <span><b>{date ? countdownLabel(calendarDays(date, today)) : '日期无效'}</b><small>{date}</small></span>
                <p><strong>{item.title}</strong><small>{item.note || (item.annual ? '每年重复' : '一次性日期')}</small></p>
                <button type="button" aria-label={`编辑${item.title}`} disabled={busy} onClick={() => select(item)}><Pencil /></button>
                <button type="button" aria-label={`删除${item.title}`} disabled={busy || !model.ready}
                  onClick={() => void commit({ type: 'deleteMilestone', id: item.id }, '')}><Trash2 /></button>
              </div>
            );
          }) : milestones.length ? <p role="status">没有匹配的重要日，请更改或清除筛选。</p> : <div className="mini-empty"><Cake /><p>还没有重要日子</p><small>添加后，近期重要日会显示在首页。</small></div>}
        </div>
      </div>
      <DialogFooter><Button variant="outline" disabled={busy} onClick={onClose}>完成</Button></DialogFooter>
    </DialogContent>
  );
}
